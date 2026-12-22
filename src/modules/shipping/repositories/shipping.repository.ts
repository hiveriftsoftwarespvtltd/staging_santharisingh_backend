import { Injectable } from '@nestjs/common';
import {
  CourierShipmentStatus,
  CourierShippingMode,
  FulfillmentStatus,
  OrderStatus,
  PickupScheduleStatus,
  Prisma,
  ReturnRequestStatus,
  ShippingRegion,
  ShipmentStatus,
} from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';

@Injectable()
export class ShippingRepository {
  constructor(private readonly prisma: PrismaService) {}

  async getAdminSettingsDoc() {
    let settings = await this.prisma.adminSettings.findUnique({ where: { id: 'default' } });
    if (!settings) {
      settings = await this.prisma.adminSettings.create({
        data: {
          id: 'default',
          storeName: 'Santhari Ayurveda',
          supportEmail: 'info@santharisingh.com',
          freeShippingThreshold: 0,
          panIndiaShippingFee: 0,
          internationalShippingFee: 1490,
          codEnabled: false,
          codFee: 0,
          seoDefaults: {},
          warehouses: [],
          pickupRequests: [],
        },
      });
    }
    return settings;
  }

  async getShippingSettings() {
    const doc = await this.getAdminSettingsDoc();
    const envDelhiveryEnabled = process.env.DELHIVERY_ENABLED === 'true';
    const baseDefaults = {
      delhiveryEnabled: envDelhiveryEnabled,
      manualBookingEnabled: process.env.DELHIVERY_MANUAL_BOOKING !== 'false',
      autoBookingEnabled: process.env.DELHIVERY_AUTO_BOOKING === 'true',
      bulkBookingEnabled: process.env.DELHIVERY_BULK_BOOKING !== 'false',
      requirePaymentVerified: true,
      requirePackingCompleted: process.env.DELHIVERY_REQUIRE_PACKING_COMPLETED !== 'false',
      autoPickupEnabled: process.env.DELHIVERY_AUTO_PICKUP === 'true',
      trackingSyncEnabled: process.env.DELHIVERY_TRACKING_SYNC_ENABLED !== 'false',
      trackingSyncIntervalMins: Number(process.env.DELHIVERY_TRACKING_SYNC_INTERVAL_MINUTES || 15),
      customerNotifications: true,
      ndrManagementEnabled: process.env.DELHIVERY_NDR_ENABLED === 'true',
      reversePickupEnabled: process.env.DELHIVERY_REVERSE_PICKUP_ENABLED === 'true',
      returnQcEnabled: process.env.DELHIVERY_RETURN_QC_ENABLED === 'true',
      returnWindowDays: 7,
      exchangeAllowed: true,
      refundPolicyNote:
        'Prepaid refunds follow verified return receipt and quality check or pre-dispatch cancellation verification.',
      defaultShippingMode: CourierShippingMode.SURFACE,
      volumetricDivisor: 5000,
      defaultPackageWeightGrams: 250,
      defaultLengthCm: 12,
      defaultWidthCm: 8,
      defaultHeightCm: 8,
      flatShippingFee: 0,
      freeShippingThreshold: 0,
      weightBasedRatePer500g: 0,
      defaultPickupWarehouseId: doc.warehouses?.[0]?.id || null,
      defaultReturnWarehouseId: doc.warehouses?.[0]?.id || null,
      lastHealthCheckAt: null,
      lastHealthStatus: null,
      lastSuccessfulApiAt: null,
      lastTrackingSyncAt: null,
      lastWebhookReceivedAt: null,
    };

    const saved = doc.shippingSettings as any;
    if (!saved) return baseDefaults;

    // If admin has not explicitly saved shipping settings via Dashboard yet, allow .env flags (e.g. DELHIVERY_ENABLED=true) to hydrate defaults cleanly
    if (!saved.updatedFromAdmin) {
      return {
        ...baseDefaults,
        ...saved,
        delhiveryEnabled: saved.delhiveryEnabled || envDelhiveryEnabled,
        ndrManagementEnabled: saved.ndrManagementEnabled || process.env.DELHIVERY_NDR_ENABLED === 'true',
        reversePickupEnabled:
          saved.reversePickupEnabled || process.env.DELHIVERY_REVERSE_PICKUP_ENABLED === 'true',
        returnQcEnabled: saved.returnQcEnabled || process.env.DELHIVERY_RETURN_QC_ENABLED === 'true',
        autoBookingEnabled: saved.autoBookingEnabled || process.env.DELHIVERY_AUTO_BOOKING === 'true',
        autoPickupEnabled: saved.autoPickupEnabled || process.env.DELHIVERY_AUTO_PICKUP === 'true',
      };
    }

    return { ...baseDefaults, ...saved };
  }

  async updateShippingSettings(patch: Record<string, any>) {
    const current = await this.getShippingSettings();
    const isAdminExplicitPatch =
      'delhiveryEnabled' in patch ||
      'manualBookingEnabled' in patch ||
      'autoBookingEnabled' in patch ||
      'bulkBookingEnabled' in patch ||
      'flatShippingFee' in patch ||
      'freeShippingThreshold' in patch ||
      'ndrManagementEnabled' in patch ||
      'reversePickupEnabled' in patch;

    const merged = {
      ...current,
      ...patch,
      ...(isAdminExplicitPatch ? { updatedFromAdmin: true } : {}),
    };
    const doc = await this.prisma.adminSettings.update({
      where: { id: 'default' },
      data: {
        shippingSettings: merged as any,
        ...(patch.flatShippingFee !== undefined
          ? { panIndiaShippingFee: Number(patch.flatShippingFee) }
          : {}),
        ...(patch.freeShippingThreshold !== undefined
          ? { freeShippingThreshold: Number(patch.freeShippingThreshold) }
          : {}),
      },
    });
    return doc.shippingSettings;
  }

  async listWarehouses() {
    const doc = await this.getAdminSettingsDoc();
    const list = Array.isArray(doc.warehouses) ? doc.warehouses : [];
    const envRegistered = (process.env.DELHIVERY_PICKUP_LOCATION || '').trim();
    const envName = (process.env.DELHIVERY_PICKUP_CONTACT_NAME || '').trim();
    const envPhone = (process.env.DELHIVERY_PICKUP_PHONE || '').trim();
    const envEmail = (process.env.DELHIVERY_PICKUP_EMAIL || '').trim();

    return list.map((wh: any, idx: number) => {
      if (idx !== 0 && !wh.isDefaultPickup) return wh;
      return {
        ...wh,
        registeredName: wh.registeredName || envRegistered || null,
        contactName: wh.contactName || envName || null,
        contactPhone: wh.contactPhone || envPhone || null,
        contactEmail: wh.contactEmail || envEmail || null,
        returnPhone: wh.returnPhone || wh.contactPhone || envPhone || null,
      };
    });
  }

  async saveWarehouses(warehouses: any[]) {
    const doc = await this.prisma.adminSettings.update({
      where: { id: 'default' },
      data: { warehouses },
    });
    return doc.warehouses;
  }

  async listPickups() {
    const doc = await this.getAdminSettingsDoc();
    return Array.isArray(doc.pickupRequests) ? [...doc.pickupRequests].reverse() : [];
  }

  async savePickups(pickupRequests: any[]) {
    const doc = await this.prisma.adminSettings.update({
      where: { id: 'default' },
      data: { pickupRequests },
    });
    return doc.pickupRequests;
  }

  async getAllOrdersWithShipping(take = 400) {
    return this.prisma.order.findMany({
      include: { payments: true },
      orderBy: { createdAt: 'desc' },
      take,
    });
  }

  async getOrderWithDetails(orderId: string) {
    const isObjectId = /^[a-f0-9]{24}$/i.test(orderId);
    return this.prisma.order.findFirst({
      where: isObjectId ? { OR: [{ id: orderId }, { orderNumber: orderId }] } : { orderNumber: orderId },
      include: { payments: true },
    });
  }

  mapLegacyShipmentStatus(status: CourierShipmentStatus): ShipmentStatus {
    switch (status) {
      case CourierShipmentStatus.DELIVERED:
        return ShipmentStatus.DELIVERED;
      case CourierShipmentStatus.IN_TRANSIT:
      case CourierShipmentStatus.OUT_FOR_DELIVERY:
      case CourierShipmentStatus.NDR:
        return ShipmentStatus.IN_TRANSIT;
      case CourierShipmentStatus.PICKED_UP:
      case CourierShipmentStatus.MANIFESTED:
      case CourierShipmentStatus.PICKUP_REQUESTED:
        return ShipmentStatus.DISPATCHED;
      case CourierShipmentStatus.RTO_INITIATED:
      case CourierShipmentStatus.RTO_IN_TRANSIT:
      case CourierShipmentStatus.RTO_DELIVERED:
        return ShipmentStatus.RETURNED;
      default:
        return ShipmentStatus.PENDING;
    }
  }

  deriveFulfillmentStatus(order: any, shipments: any[]): FulfillmentStatus {
    if (!shipments || shipments.length === 0) {
      return order.packingCompleted ? FulfillmentStatus.PACKED : FulfillmentStatus.UNFULFILLED;
    }
    const forwardShipments = shipments.filter(
      (s) => s.shipmentType === 'FORWARD' && s.status !== CourierShipmentStatus.CANCELLED,
    );
    if (forwardShipments.length === 0) {
      return order.packingCompleted ? FulfillmentStatus.PACKED : FulfillmentStatus.UNFULFILLED;
    }
    if (forwardShipments.some((s) => s.status === CourierShipmentStatus.RTO_DELIVERED)) {
      return FulfillmentStatus.RETURNED;
    }
    if (forwardShipments.every((s) => s.status === CourierShipmentStatus.DELIVERED)) {
      return FulfillmentStatus.DELIVERED;
    }
    if (
      forwardShipments.some((s) =>
        [
          CourierShipmentStatus.MANIFESTED,
          CourierShipmentStatus.PICKUP_REQUESTED,
          CourierShipmentStatus.PICKED_UP,
          CourierShipmentStatus.IN_TRANSIT,
          CourierShipmentStatus.OUT_FOR_DELIVERY,
        ].includes(s.status),
      )
    ) {
      return FulfillmentStatus.SHIPPED;
    }
    return order.packingCompleted ? FulfillmentStatus.PACKED : FulfillmentStatus.UNFULFILLED;
  }

  async saveOrderShipments(orderId: string, shipments: any[], extraOrderPatch: Record<string, any> = {}) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) return null;

    const latestForward = [...shipments]
      .reverse()
      .find((s) => s.shipmentType === 'FORWARD' && s.status !== CourierShipmentStatus.CANCELLED);

    const legacySummary = latestForward
      ? {
          carrier: 'Delhivery B2C Express',
          trackingNumber: latestForward.awbNumber || order.shipment?.trackingNumber || null,
          trackingUrl:
            latestForward.trackingUrl ||
            (latestForward.awbNumber
              ? `https://www.delhivery.com/track-v2/package/${latestForward.awbNumber}`
              : null),
          shiprocketOrderId: latestForward.shipmentReference,
          shiprocketShipmentId: latestForward.awbNumber || null,
          region: ShippingRegion.PAN_INDIA,
          estimatedDeliveryDays: '3–5 business days',
          status: this.mapLegacyShipmentStatus(latestForward.status),
          shippedAt: latestForward.pickedUpAt || latestForward.manifestedAt || order.shipment?.shippedAt || null,
          deliveredAt: latestForward.deliveredAt || order.shipment?.deliveredAt || null,
        }
      : order.shipment;

    const nextFulfillment = this.deriveFulfillmentStatus(order, shipments);
    const shouldPromoteOrderToShipped =
      latestForward &&
      [
        CourierShipmentStatus.MANIFESTED,
        CourierShipmentStatus.PICKUP_REQUESTED,
        CourierShipmentStatus.PICKED_UP,
        CourierShipmentStatus.IN_TRANSIT,
        CourierShipmentStatus.OUT_FOR_DELIVERY,
      ].includes(latestForward.status) &&
      (order.status === OrderStatus.PAID || order.status === OrderStatus.PROCESSING);

    const shouldPromoteOrderToDelivered =
      latestForward?.status === CourierShipmentStatus.DELIVERED &&
      order.status !== OrderStatus.REFUNDED &&
      order.status !== OrderStatus.CANCELLED;

    return this.prisma.order.update({
      where: { id: orderId },
      data: {
        shipments: shipments as any,
        shipment: legacySummary as any,
        fulfillmentStatus: nextFulfillment,
        ...(shouldPromoteOrderToShipped ? { status: OrderStatus.SHIPPED } : {}),
        ...(shouldPromoteOrderToDelivered ? { status: OrderStatus.DELIVERED } : {}),
        ...extraOrderPatch,
      },
      include: { payments: true },
    });
  }

  async saveOrderReturns(orderId: string, returnRequests: any[]) {
    return this.prisma.order.update({
      where: { id: orderId },
      data: { returnRequests: returnRequests as any },
      include: { payments: true },
    });
  }

  async findShipmentGlobally(idOrRefOrAwb: string) {
    const clean = String(idOrRefOrAwb || '').trim();
    const orders = await this.getAllOrdersWithShipping(500);
    for (const order of orders) {
      const idx = (order.shipments || []).findIndex(
        (s: any) =>
          s.id === clean || s.shipmentReference === clean || (s.awbNumber && s.awbNumber === clean),
      );
      if (idx !== -1) {
        return {
          order,
          shipmentIndex: idx,
          shipment: order.shipments[idx],
        };
      }
    }
    return null;
  }

  async isAwbInUse(awb: string, excludeShipmentId?: string): Promise<boolean> {
    const orders = await this.getAllOrdersWithShipping(500);
    return orders.some((o) =>
      (o.shipments || []).some(
        (s: any) => s.awbNumber === awb && s.id !== excludeShipmentId,
      ),
    );
  }

  async getCachedPincode(pincode: string) {
    const row = await this.prisma.auditLog.findFirst({
      where: { entityType: 'PINCODE_CACHE', entityId: pincode },
      orderBy: { createdAt: 'desc' },
    });
    if (!row || !row.details) return null;
    const d = row.details as any;
    if (!d.expiresAt || new Date(d.expiresAt) <= new Date()) return null;
    return d;
  }

  async setCachedPincode(pincode: string, data: Record<string, any>) {
    await this.prisma.auditLog.create({
      data: {
        actorEmail: 'system@delhivery',
        action: 'PINCODE_CHECK',
        entityType: 'PINCODE_CACHE',
        entityId: pincode,
        details: data as Prisma.InputJsonValue,
      },
    });
  }

  async createApiLog(entry: {
    operation: string;
    method: string;
    endpoint: string;
    environment: string;
    requestSummary?: any;
    responseStatus?: number;
    responseSummary?: any;
    success: boolean;
    durationMs: number;
    errorMessage?: string;
  }) {
    await this.prisma.auditLog.create({
      data: {
        actorEmail: 'system@delhivery',
        action: entry.success ? 'API_OK' : 'API_FAIL',
        entityType: 'DELHIVERY_API_LOG',
        entityId: entry.operation,
        details: entry as Prisma.InputJsonValue,
      },
    });
  }

  async listApiLogs(limit = 100) {
    const rows = await this.prisma.auditLog.findMany({
      where: { entityType: 'DELHIVERY_API_LOG' },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map((r) => ({ id: r.id, createdAt: r.createdAt, ...((r.details as any) || {}) }));
  }

  async findWebhookEvent(eventKey: string) {
    return this.prisma.auditLog.findFirst({
      where: { entityType: 'DELHIVERY_WEBHOOK', entityId: eventKey },
    });
  }

  async recordWebhookEvent(params: {
    eventKey: string;
    awbNumber?: string | null;
    status: 'PENDING' | 'PROCESSED' | 'IGNORED' | 'FAILED' | 'DEAD_LETTER';
    payload: any;
    errorMessage?: string | null;
    attempts?: number;
  }) {
    return this.prisma.auditLog.create({
      data: {
        actorEmail: 'webhook@delhivery',
        action: params.status,
        entityType: 'DELHIVERY_WEBHOOK',
        entityId: params.eventKey,
        details: {
          awbNumber: params.awbNumber || null,
          status: params.status,
          payload: params.payload,
          errorMessage: params.errorMessage || null,
          attempts: params.attempts ?? 1,
        } as Prisma.InputJsonValue,
      },
    });
  }

  async listWebhookLogs(limit = 100) {
    const rows = await this.prisma.auditLog.findMany({
      where: { entityType: 'DELHIVERY_WEBHOOK' },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map((r) => ({
      id: r.id,
      eventKey: r.entityId,
      status: r.action,
      createdAt: r.createdAt,
      ...((r.details as any) || {}),
    }));
  }

  async enqueueJob(params: {
    jobType: 'AUTO_BOOK_SHIPMENT' | 'TRACKING_SYNC_BATCH' | 'PROCESS_WEBHOOK_EVENT' | 'NDR_UPL_SYNC';
    dedupeKey?: string;
    payload: Record<string, any>;
    maxAttempts?: number;
  }) {
    if (params.dedupeKey) {
      const existing = await this.prisma.auditLog.findFirst({
        where: {
          entityType: 'SHIPPING_JOB',
          entityId: params.dedupeKey,
          action: { in: ['PENDING', 'RUNNING', 'FAILED'] },
        },
      });
      if (existing) return existing;
    }

    return this.prisma.auditLog.create({
      data: {
        actorEmail: 'scheduler@delhivery',
        action: 'PENDING',
        entityType: 'SHIPPING_JOB',
        entityId: params.dedupeKey || crypto.randomUUID(),
        details: {
          jobType: params.jobType,
          payload: params.payload,
          attempts: 0,
          maxAttempts: params.maxAttempts ?? 4,
          nextRunAt: new Date().toISOString(),
          lastError: null,
          result: null,
        } as Prisma.InputJsonValue,
      },
    });
  }

  async listJobs(limit = 100) {
    const rows = await this.prisma.auditLog.findMany({
      where: { entityType: 'SHIPPING_JOB' },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map((r) => ({
      id: r.id,
      dedupeKey: r.entityId,
      status: r.action,
      createdAt: r.createdAt,
      ...((r.details as any) || {}),
    }));
  }

  async updateJobState(
    jobId: string,
    status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'DEAD_LETTER',
    patch: Record<string, any>,
  ) {
    const row = await this.prisma.auditLog.findUnique({ where: { id: jobId } });
    if (!row) return null;
    const prev = (row.details as any) || {};
    return this.prisma.auditLog.update({
      where: { id: jobId },
      data: {
        action: status,
        details: { ...prev, ...patch } as Prisma.InputJsonValue,
      },
    });
  }

  async claimNextDueJobs(limit = 5) {
    const rows = await this.prisma.auditLog.findMany({
      where: {
        entityType: 'SHIPPING_JOB',
        action: { in: ['PENDING', 'FAILED'] },
      },
      orderBy: { createdAt: 'asc' },
      take: limit * 3,
    });

    const now = Date.now();
    const due = rows
      .filter((r) => {
        const d = (r.details as any) || {};
        return !d.nextRunAt || new Date(d.nextRunAt).getTime() <= now;
      })
      .slice(0, limit);

    const claimed: any[] = [];
    for (const job of due) {
      const d = (job.details as any) || {};
      await this.updateJobState(job.id, 'RUNNING', {
        attempts: (d.attempts || 0) + 1,
        lockedAt: new Date().toISOString(),
      });
      claimed.push(job);
    }
    return claimed;
  }
}
