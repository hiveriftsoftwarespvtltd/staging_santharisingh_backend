import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { CourierShipmentStatus, NdrState } from '@prisma/client';
import * as crypto from 'crypto';
import { MailerService } from '../../../common/services/mailer.service';
import { DelhiveryClient } from '../providers/delhivery/delhivery.client';
import { NormalizedTrackingPayload } from '../providers/courier.interface';
import { ShippingRepository } from '../repositories/shipping.repository';

const TERMINAL_STATUSES = new Set<CourierShipmentStatus>([
  CourierShipmentStatus.DELIVERED,
  CourierShipmentStatus.RTO_DELIVERED,
  CourierShipmentStatus.CANCELLED,
]);

@Injectable()
export class TrackingService {
  private readonly logger = new Logger(TrackingService.name);

  constructor(
    private readonly repo: ShippingRepository,
    private readonly delhivery: DelhiveryClient,
    private readonly mailer: MailerService,
  ) {}

  async syncSingleShipment(shipmentId: string) {
    const found = await this.repo.findShipmentGlobally(shipmentId);
    if (!found) throw new NotFoundException('Shipment not found.');
    const { order, shipment, shipmentIndex } = found;

    if (!shipment.awbNumber) {
      return { synced: false, reason: 'NO_AWB_ASSIGNED', shipment };
    }

    const trackingList = await this.delhivery.fetchTracking([shipment.awbNumber]);
    const payload = trackingList[0];
    if (!payload) {
      return { synced: false, reason: 'NO_TRACKING_DATA_FROM_PROVIDER', shipment };
    }

    const updated = await this.applyTrackingPayloadToOrderShipment(order, shipmentIndex, payload, 'MANUAL_SYNC');
    return { synced: true, shipment: updated };
  }

  async syncActiveShipmentsBatch(maxCount = 50) {
    const settings = await this.repo.getShippingSettings();
    if (!settings?.delhiveryEnabled || !this.delhivery.hasApiToken) {
      return { synced: 0, skipped: true, reason: 'DELHIVERY_DISABLED_OR_NO_TOKEN' };
    }

    const orders = await this.repo.getAllOrdersWithShipping(500);
    const activeTargets: Array<{ order: any; shipmentIndex: number; awbNumber: string }> = [];

    for (const order of orders) {
      (order.shipments || []).forEach((s: any, idx: number) => {
        if (s.awbNumber && !TERMINAL_STATUSES.has(s.status)) {
          activeTargets.push({ order, shipmentIndex: idx, awbNumber: s.awbNumber });
        }
      });
    }

    if (activeTargets.length === 0) {
      await this.repo.updateShippingSettings({ lastTrackingSyncAt: new Date() });
      return { synced: 0, totalActive: 0 };
    }

    const selected = activeTargets.slice(0, maxCount);
    const awbs = Array.from(new Set(selected.map((t) => t.awbNumber)));
    const payloads = await this.delhivery.fetchTracking(awbs);
    const payloadMap = new Map(payloads.map((p) => [p.awbNumber, p]));

    let syncedCount = 0;
    for (const target of selected) {
      const p = payloadMap.get(target.awbNumber);
      if (!p) continue;
      const freshOrder = await this.repo.getOrderWithDetails(target.order.id);
      if (!freshOrder) continue;
      await this.applyTrackingPayloadToOrderShipment(freshOrder, target.shipmentIndex, p, 'SCHEDULER_SYNC');
      syncedCount++;
    }

    await this.repo.updateShippingSettings({ lastTrackingSyncAt: new Date() });
    return { synced: syncedCount, totalActive: activeTargets.length };
  }

  async applyTrackingPayloadToOrderShipment(
    order: any,
    shipmentIndex: number,
    payload: NormalizedTrackingPayload,
    source: string,
  ) {
    const shipments = [...(order.shipments || [])];
    const current = shipments[shipmentIndex];
    if (!current) return null;

    // Out-of-order guard: never allow stale event to revert DELIVERED or CANCELLED
    const isCurrentTerminal =
      current.status === CourierShipmentStatus.DELIVERED ||
      current.status === CourierShipmentStatus.CANCELLED ||
      current.status === CourierShipmentStatus.RTO_DELIVERED;

    const existingEvents: any[] = Array.isArray(current.trackingEvents)
      ? [...current.trackingEvents]
      : [];
    const existingHashes = new Set(existingEvents.map((e) => e.eventHash));

    for (const ev of payload.events || []) {
      const hash = crypto
        .createHash('sha256')
        .update(
          `${current.awbNumber}:${ev.rawStatus}:${ev.eventTime.toISOString()}:${ev.location || ''}`,
        )
        .digest('hex');

      if (!existingHashes.has(hash)) {
        existingHashes.add(hash);
        existingEvents.push({
          id: `trk-${crypto.randomUUID().slice(0, 8)}`,
          eventHash: hash,
          source,
          rawStatus: ev.rawStatus,
          rawStatusCode: ev.rawStatusCode,
          mappedStatus: ev.mappedStatus,
          location: ev.location,
          instructions: ev.instructions,
          eventTime: ev.eventTime,
          rawPayload: ev.rawPayload,
          createdAt: new Date(),
        });
      }
    }

    existingEvents.sort((a, b) => new Date(b.eventTime).getTime() - new Date(a.eventTime).getTime());

    const nextStatus = isCurrentTerminal ? current.status : payload.currentStatus;

    // Create NDR case automatically if NDR detected and no active open NDR exists
    const ndrCases: any[] = Array.isArray(current.ndrCases) ? [...current.ndrCases] : [];
    if (
      payload.isNdr &&
      !isCurrentTerminal &&
      !ndrCases.some((n) => n.status === NdrState.PENDING || n.status === NdrState.ACTION_SUBMITTED)
    ) {
      ndrCases.push({
        id: `ndr-${crypto.randomUUID().slice(0, 8)}`,
        awbNumber: current.awbNumber,
        failureReason: payload.instructions || payload.rawStatus || 'Delivery attempt unsuccessful',
        rawNdrCode: payload.rawStatusCode || null,
        attemptCount: Math.max(1, payload.dispatchCount || 1),
        latestAttemptAt: existingEvents[0]?.eventTime || new Date(),
        actionDeadlineAt: null,
        status: NdrState.PENDING,
        latestUplId: null,
        customerConfirmed: false,
        customerNote: null,
        adminRemarks: null,
        actions: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    } else if (nextStatus === CourierShipmentStatus.DELIVERED && ndrCases.length > 0) {
      for (const n of ndrCases) {
        if (n.status === NdrState.PENDING || n.status === NdrState.ACTION_SUBMITTED || n.status === NdrState.RESCHEDULED) {
          n.status = NdrState.RESOLVED;
          n.updatedAt = new Date();
        }
      }
    }

    // Create RTO record automatically if RTO initiated/in-transit/delivered and no RTO record yet
    let rtoRecord = current.rtoRecord || null;
    if (
      payload.isRto ||
      [
        CourierShipmentStatus.RTO_INITIATED,
        CourierShipmentStatus.RTO_IN_TRANSIT,
        CourierShipmentStatus.RTO_DELIVERED,
      ].includes(nextStatus)
    ) {
      if (!rtoRecord) {
        rtoRecord = {
          id: `rto-${crypto.randomUUID().slice(0, 8)}`,
          awbNumber: current.awbNumber,
          rtoReason: payload.instructions || payload.rawStatus || 'Returned to Origin by Courier',
          status:
            nextStatus === CourierShipmentStatus.RTO_DELIVERED
              ? 'RTO_DELIVERED'
              : nextStatus === CourierShipmentStatus.RTO_IN_TRANSIT
                ? 'RTO_IN_TRANSIT'
                : 'RTO_INITIATED',
          initiatedAt: new Date(),
          receivedAtWarehouse: null,
          receivedBy: null,
          packageCondition: null,
          qcPassed: null,
          qcNotes: null,
          restockQty: 0,
          damagedQty: 0,
          missingQty: 0,
          inventoryRestoredAt: null,
          rtoShippingCost: 0,
          refundStatus: 'NONE',
          refundedAt: null,
          updatedAt: new Date(),
        };
      } else {
        rtoRecord = {
          ...rtoRecord,
          status:
            nextStatus === CourierShipmentStatus.RTO_DELIVERED
              ? 'RTO_DELIVERED'
              : nextStatus === CourierShipmentStatus.RTO_IN_TRANSIT
                ? 'RTO_IN_TRANSIT'
                : rtoRecord.status,
          updatedAt: new Date(),
        };
      }
    }

    const updatedShipment = {
      ...current,
      status: nextStatus,
      rawProviderStatus: payload.rawStatus || current.rawProviderStatus,
      rawProviderStatusCode: payload.rawStatusCode || current.rawProviderStatusCode,
      pickedUpAt: payload.pickupDate || current.pickedUpAt,
      deliveredAt: payload.deliveredDate || (nextStatus === CourierShipmentStatus.DELIVERED ? new Date() : current.deliveredAt),
      lastTrackingSyncAt: new Date(),
      trackingEvents: existingEvents,
      ndrCases,
      rtoRecord,
      updatedAt: new Date(),
    };

    shipments[shipmentIndex] = updatedShipment;
    await this.repo.saveOrderShipments(order.id, shipments);

    if (
      current.status !== nextStatus &&
      (nextStatus === CourierShipmentStatus.OUT_FOR_DELIVERY ||
        nextStatus === CourierShipmentStatus.DELIVERED)
    ) {
      const settings = await this.repo.getShippingSettings();
      if (settings?.customerNotifications && order.customerEmail) {
        void this.mailer.sendMailSafe({
          to: order.customerEmail,
          subject:
            nextStatus === CourierShipmentStatus.DELIVERED
              ? `Order ${order.orderNumber} Delivered — Santhari Ayurveda`
              : `Order ${order.orderNumber} Out for Delivery`,
          html: `<p>Hi ${order.customerName},</p><p>Update for your order <strong>${order.orderNumber}</strong> (AWB: ${current.awbNumber}): <strong>${nextStatus.replace(/_/g, ' ')}</strong>.</p>`,
        });
      }
    }

    return updatedShipment;
  }

  /**
   * Builds a safe customer-facing tracking timeline (never exposes raw tokens, admin notes, or provider errors).
   */
  buildCustomerTrackingView(order: any) {
    const forward = [...(order.shipments || [])]
      .reverse()
      .find((s: any) => s.shipmentType === 'FORWARD' && s.status !== CourierShipmentStatus.CANCELLED);

    const status = forward?.status || null;
    const isCancelled = order.status === 'CANCELLED' || status === CourierShipmentStatus.CANCELLED;
    const isRto =
      status === CourierShipmentStatus.RTO_INITIATED ||
      status === CourierShipmentStatus.RTO_IN_TRANSIT ||
      status === CourierShipmentStatus.RTO_DELIVERED;
    const isNdr = status === CourierShipmentStatus.NDR;

    const steps = [
      { key: 'CONFIRMED', label: 'Order Confirmed', completed: true },
      {
        key: 'PROCESSING',
        label: 'Processing',
        completed: order.status !== 'PENDING' && order.status !== 'AWAITING_PAYMENT',
      },
      { key: 'PACKED', label: 'Packed', completed: Boolean(order.packingCompleted || forward) },
      {
        key: 'SHIPPED',
        label: 'Shipped',
        completed: Boolean(
          forward &&
            [
              CourierShipmentStatus.MANIFESTED,
              CourierShipmentStatus.PICKUP_REQUESTED,
              CourierShipmentStatus.PICKED_UP,
              CourierShipmentStatus.IN_TRANSIT,
              CourierShipmentStatus.OUT_FOR_DELIVERY,
              CourierShipmentStatus.DELIVERED,
            ].includes(forward.status),
        ),
      },
      {
        key: 'IN_TRANSIT',
        label: 'In Transit',
        completed: Boolean(
          forward &&
            [
              CourierShipmentStatus.IN_TRANSIT,
              CourierShipmentStatus.OUT_FOR_DELIVERY,
              CourierShipmentStatus.DELIVERED,
            ].includes(forward.status),
        ),
      },
      {
        key: 'OUT_FOR_DELIVERY',
        label: 'Out for Delivery',
        completed: Boolean(
          forward &&
            [
              CourierShipmentStatus.OUT_FOR_DELIVERY,
              CourierShipmentStatus.DELIVERED,
            ].includes(forward.status),
        ),
      },
      {
        key: 'DELIVERED',
        label: 'Delivered',
        completed: forward?.status === CourierShipmentStatus.DELIVERED || order.status === 'DELIVERED',
      },
    ];

    let advisoryMessage: string | null = null;
    if (isCancelled) advisoryMessage = 'This order or shipment has been cancelled.';
    else if (isRto) advisoryMessage = 'Your package is returning to our warehouse. Our care team will assist with your resolution.';
    else if (isNdr) advisoryMessage = 'A delivery attempt could not be completed. Delivery is being rescheduled.';

    const safeEvents = (forward?.trackingEvents || []).map((ev: any) => ({
      status: String(ev.mappedStatus || '').replace(/_/g, ' '),
      location: ev.location || 'Transit Hub',
      message: ev.instructions || ev.rawStatus,
      timestamp: ev.eventTime,
    }));

    return {
      orderNumber: order.orderNumber,
      orderStatus: order.status,
      courier: forward ? 'Delhivery B2C Express' : order.shipment?.carrier || 'Delhivery B2C Express',
      awbNumber: forward?.awbNumber || order.shipment?.trackingNumber || null,
      trackingUrl:
        forward?.trackingUrl ||
        (forward?.awbNumber
          ? `https://www.delhivery.com/track-v2/package/${forward.awbNumber}`
          : null),
      currentShipmentStatus: status || order.shipment?.status || 'PREPARING',
      advisoryMessage,
      steps,
      shipmentsCount: (order.shipments || []).length,
      shipments: (order.shipments || []).map((s: any) => ({
        id: s.id,
        shipmentReference: s.shipmentReference,
        shipmentType: s.shipmentType,
        awbNumber: s.awbNumber,
        status: s.status,
        trackingUrl: s.trackingUrl,
        items: s.itemAllocations,
      })),
      events: safeEvents,
      returnRequests: (order.returnRequests || []).map((r: any) => ({
        id: r.id,
        returnNumber: r.returnNumber,
        resolutionType: r.resolutionType,
        status: r.status,
        reason: r.reason,
        refundStatus: r.refundStatus,
        createdAt: r.createdAt,
      })),
    };
  }
}
