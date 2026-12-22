import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  BookingState,
  CourierShipmentStatus,
  CourierShippingMode,
  OrderStatus,
  PaymentStatus,
  PickupScheduleStatus,
  ShippingRegion,
  ShipmentType,
} from '@prisma/client';
import * as crypto from 'crypto';
import { AuditService } from '../../../common/services/audit.service';
import { MailerService } from '../../../common/services/mailer.service';
import { AuthUserPayload } from '../../../common/decorators/current-user.decorator';
import { DelhiveryClient } from '../providers/delhivery/delhivery.client';
import {
  DelhiveryBookingRejectedError,
  DelhiveryBookingTimeoutError,
} from '../providers/delhivery/delhivery.errors';
import { ShippingRepository } from '../repositories/shipping.repository';
import { RatesService } from './rates.service';
import { ServiceabilityService } from './serviceability.service';
import { WarehousesService } from './warehouses.service';

@Injectable()
export class ShipmentsService {
  private readonly activeBookingLocks = new Set<string>();

  constructor(
    private readonly repo: ShippingRepository,
    private readonly delhivery: DelhiveryClient,
    private readonly warehouses: WarehousesService,
    private readonly serviceability: ServiceabilityService,
    private readonly rates: RatesService,
    private readonly audit: AuditService,
    private readonly mailer: MailerService,
  ) {}

  async markOrderPacked(orderId: string, actor: AuthUserPayload) {
    const order = await this.repo.getOrderWithDetails(orderId);
    if (!order) throw new NotFoundException('Order not found.');
    if (order.status === OrderStatus.CANCELLED || order.status === OrderStatus.REFUNDED) {
      throw new BadRequestException('Cannot pack a cancelled or refunded order.');
    }

    const updated = await this.repo.saveOrderShipments(order.id, order.shipments || [], {
      packingCompleted: true,
      packedAt: new Date(),
    });

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'MARK_ORDER_PACKED',
      entityType: 'Order',
      entityId: order.id,
      details: { orderNumber: order.orderNumber },
    });

    return updated;
  }

  private getRemainingAllocatableItems(order: any, requested?: Array<{ orderItemId?: string; variantId?: string; quantity: number }>) {
    const shippedByItem = new Map<string, number>();
    for (const s of order.shipments || []) {
      if (s.shipmentType !== 'FORWARD' || s.status === CourierShipmentStatus.CANCELLED) continue;
      for (const alloc of s.itemAllocations || []) {
        shippedByItem.set(alloc.orderItemId, (shippedByItem.get(alloc.orderItemId) || 0) + alloc.quantity);
      }
    }

    const availableList = (order.items || []).map((item: any) => ({
      ...item,
      remainingQty: Math.max(0, Number(item.quantity) - (shippedByItem.get(item.id) || 0)),
    }));

    if (!requested || requested.length === 0) {
      return availableList.filter((i: any) => i.remainingQty > 0).map((i: any) => ({
        orderItem: i,
        quantity: i.remainingQty,
      }));
    }

    return requested.map((req) => {
      const target = availableList.find(
        (i: any) => (req.orderItemId && i.id === req.orderItemId) || (req.variantId && i.variantId === req.variantId),
      );
      if (!target) {
        throw new BadRequestException('Requested order item does not exist on this order.');
      }
      if (req.quantity <= 0 || req.quantity > target.remainingQty) {
        throw new BadRequestException(
          `Requested quantity (${req.quantity}) exceeds remaining fulfillable quantity (${target.remainingQty}) for ${target.variantTitle}.`,
        );
      }
      return { orderItem: target, quantity: req.quantity };
    });
  }

  async bookForwardShipment(
    dto: {
      orderId: string;
      warehouseId?: string;
      shippingMode?: CourierShippingMode;
      weightGrams?: number;
      lengthCm?: number;
      widthCm?: number;
      heightCm?: number;
      items?: Array<{ orderItemId?: string; variantId?: string; quantity: number }>;
      confirmPackingCompleted?: boolean;
      notes?: string;
    },
    actor: AuthUserPayload | { email: string; adminId?: string },
  ) {
    const order = await this.repo.getOrderWithDetails(dto.orderId);
    if (!order) throw new NotFoundException('Order not found.');

    if (this.activeBookingLocks.has(order.id)) {
      throw new ConflictException('A shipment booking is already in progress for this order.');
    }

    this.activeBookingLocks.add(order.id);
    try {
      const settings = await this.repo.getShippingSettings();
      if (!settings?.delhiveryEnabled) {
        throw new BadRequestException(
          'Delhivery integration is currently disabled in Shipping Settings. Enable it after verifying your live credentials and warehouse.',
        );
      }

      if (order.region === ShippingRegion.INTERNATIONAL) {
        throw new BadRequestException('International shipments are permanently disabled (Pan-India domestic only).');
      }

      if (order.status === OrderStatus.CANCELLED || order.status === OrderStatus.REFUNDED) {
        throw new BadRequestException(`Cannot book shipment for ${order.status} order.`);
      }

      const hasCapturedPayment = (order.payments || []).some(
        (p: any) => p.status === PaymentStatus.CAPTURED,
      );
      if (
        (settings.requirePaymentVerified ?? true) &&
        (!hasCapturedPayment ||
          order.status === OrderStatus.PENDING ||
          order.status === OrderStatus.AWAITING_PAYMENT)
      ) {
        throw new BadRequestException(
          'Payment must be verified (CAPTURED) before booking a forward shipment.',
        );
      }

      const existingUnknown = (order.shipments || []).find(
        (s: any) =>
          s.shipmentType === 'FORWARD' &&
          (s.bookingState === BookingState.IN_PROGRESS || s.bookingState === BookingState.UNKNOWN),
      );
      if (existingUnknown) {
        throw new ConflictException(
          `Shipment ${existingUnknown.shipmentReference} has status ${existingUnknown.status}. Reconcile with Delhivery first before attempting another booking.`,
        );
      }

      if ((settings.requirePackingCompleted ?? true) && !order.packingCompleted && !dto.confirmPackingCompleted) {
        throw new BadRequestException(
          'Order packing must be marked completed before forward shipment booking.',
        );
      }

      const allocations = this.getRemainingAllocatableItems(order, dto.items);
      if (allocations.length === 0) {
        throw new BadRequestException('All items on this order are already shipped or allocated.');
      }

      const warehouseList = await this.repo.listWarehouses();
      const pickupWh: any = dto.warehouseId
        ? warehouseList.find((w: any) => w.id === dto.warehouseId)
        : await this.warehouses.getDefaultPickupWarehouse();
      this.warehouses.assertWarehouseReadyForBooking(pickupWh);

      const returnWh: any = (await this.warehouses.getDefaultReturnWarehouse()) || pickupWh;

      const addr = (order.shippingAddress || {}) as Record<string, any>;
      await this.serviceability.assertDomesticPrepaidAddress({
        country: addr.country || 'India',
        postalCode: addr.postalCode,
        strictLiveCheck: true,
      });

      const weightGrams = Math.round(dto.weightGrams || settings.defaultPackageWeightGrams || 250);
      const lengthCm = Number(dto.lengthCm || settings.defaultLengthCm || 12);
      const widthCm = Number(dto.widthCm || settings.defaultWidthCm || 8);
      const heightCm = Number(dto.heightCm || settings.defaultHeightCm || 8);
      if (weightGrams <= 0 || lengthCm <= 0 || widthCm <= 0 || heightCm <= 0) {
        throw new BadRequestException('Package weight (grams) and L/W/H dimensions (cm) must be positive.');
      }

      const volumetricGrams = this.rates.calculateVolumetricWeightGrams(
        lengthCm,
        widthCm,
        heightCm,
        settings.volumetricDivisor || 5000,
      );
      const shippingMode = dto.shippingMode || settings.defaultShippingMode || CourierShippingMode.SURFACE;

      const estimate = await this.rates.estimateCourierCost({
        originPincode: pickupWh.pincode || '110053',
        destinationPincode: String(addr.postalCode),
        actualWeightGrams: weightGrams,
        lengthCm,
        widthCm,
        heightCm,
        shippingMode,
      });

      const shipmentId = `shp-${crypto.randomUUID().slice(0, 8)}`;
      const seqNum = (order.shipments?.length || 0) + 1;
      const shipmentReference = `${order.orderNumber}-S${seqNum}`;
      const packageReference = `${shipmentReference}-P1`;

      const allocRows = allocations.map((a: any) => ({
        id: `alloc-${crypto.randomUUID().slice(0, 8)}`,
        orderItemId: a.orderItem.id,
        productId: a.orderItem.productId,
        variantId: a.orderItem.variantId,
        sku: a.orderItem.sku,
        title: `${a.orderItem.productName} — ${a.orderItem.variantTitle}`,
        quantity: a.quantity,
        unitPrice: Number(a.orderItem.unitPrice),
      }));

      const totalAllocatedValue = Number(
        allocRows.reduce((s, r) => s + r.unitPrice * r.quantity, 0).toFixed(2),
      );

      // Step 1: Atomic DB transition to BOOKING_IN_PROGRESS before external call
      const draftShipment: any = {
        id: shipmentId,
        shipmentReference,
        packageReference,
        courierProvider: 'DELHIVERY',
        awbNumber: null,
        paymentMode: 'Prepaid',
        codAmount: 0,
        shipmentType: ShipmentType.FORWARD,
        shippingMode,
        pickupWarehouseId: pickupWh.id,
        returnWarehouseId: returnWh.id,
        pickupWarehouseCode: pickupWh.registeredName || pickupWh.warehouseCode,
        returnWarehouseCode: returnWh.registeredName || returnWh.warehouseCode,
        shippingAddressSnapshot: addr,
        productDetailsSnapshot: allocRows,
        actualWeightGrams: weightGrams,
        lengthCm,
        widthCm,
        heightCm,
        volumetricWeightGrams: volumetricGrams,
        volumetricDivisor: settings.volumetricDivisor || 5000,
        customerShippingCharged: seqNum === 1 ? Number(order.shippingAmount || 0) : 0,
        estimatedShippingCost: estimate.estimatedCost || 0,
        actualShippingCost: null,
        status: CourierShipmentStatus.BOOKING_IN_PROGRESS,
        rawProviderStatus: 'BOOKING_IN_PROGRESS',
        rawProviderStatusCode: null,
        trackingUrl: null,
        labelUrl: null,
        labelData: null,
        bookingState: BookingState.IN_PROGRESS,
        pickupRequestId: null,
        pickupStatus: PickupScheduleStatus.PENDING,
        packingCompleted: true,
        reconcileRequired: false,
        failureReason: null,
        providerRawResponse: null,
        lastTrackingSyncAt: null,
        manifestedAt: null,
        pickedUpAt: null,
        deliveredAt: null,
        cancelledAt: null,
        createdBy: actor.email,
        updatedBy: actor.email,
        createdAt: new Date(),
        updatedAt: new Date(),
        packages: [
          {
            id: `pkg-${crypto.randomUUID().slice(0, 8)}`,
            packageReference,
            awbNumber: null,
            actualWeightGrams: weightGrams,
            lengthCm,
            widthCm,
            heightCm,
            volumetricWeightGrams: volumetricGrams,
            quantity: allocRows.reduce((s, r) => s + r.quantity, 0),
            description: allocRows.map((r) => `${r.title} x${r.quantity}`).join(', '),
            createdAt: new Date(),
          },
        ],
        itemAllocations: allocRows,
        trackingEvents: [],
        ndrCases: [],
        rtoRecord: null,
        shippingCosts: [
          this.rates.buildCostRecord({
            costType: 'FORWARD',
            customerChargedAmount: seqNum === 1 ? Number(order.shippingAmount || 0) : 0,
            estimatedCost: estimate.estimatedCost || 0,
            notes: dto.notes || estimate.note,
          }),
        ],
      };

      const nextListInitial = [...(order.shipments || []), draftShipment];
      await this.repo.saveOrderShipments(order.id, nextListInitial, {
        packingCompleted: true,
        packedAt: order.packedAt || new Date(),
      });

      // Step 2: Invoke Delhivery CMU create API
      try {
        const booking = await this.delhivery.bookForwardShipment({
          shipmentReference,
          orderNumber: order.orderNumber,
          orderDateIso: new Date(order.createdAt).toISOString(),
          totalAmount: Math.max(1, totalAllocatedValue - (seqNum === 1 ? Number(order.discountAmount || 0) : 0)),
          shippingMode: shippingMode === CourierShippingMode.EXPRESS ? 'Express' : 'Surface',
          customerName: order.customerName,
          customerPhone: order.customerPhone,
          customerAddressLine1: String(addr.line1 || ''),
          customerAddressLine2: String(addr.line2 || ''),
          customerCity: String(addr.city || ''),
          customerState: String(addr.state || ''),
          customerPincode: String(addr.postalCode || ''),
          productsDescription: allocRows.map((r) => `${r.title} (${r.quantity})`).join(', ').slice(0, 200),
          itemsCount: allocRows.reduce((s, r) => s + r.quantity, 0),
          weightGrams,
          lengthCm,
          widthCm,
          heightCm,
          pickupWarehouseName: String(pickupWh.registeredName || pickupWh.warehouseCode),
          returnAddress: returnWh.returnAddress || returnWh.address,
          returnCity: returnWh.returnCity || returnWh.city,
          returnState: returnWh.returnState || returnWh.state,
          returnPincode: returnWh.returnPincode || returnWh.pincode,
          returnPhone: String(returnWh.returnPhone || returnWh.contactPhone || pickupWh.contactPhone || ''),
        });

        const awb = booking.awbNumber!;
        if (await this.repo.isAwbInUse(awb, shipmentId)) {
          throw new ConflictException(`AWB ${awb} is already linked to another shipment.`);
        }

        const manifestedAt = new Date();
        const completedShipment = {
          ...draftShipment,
          awbNumber: awb,
          status: CourierShipmentStatus.MANIFESTED,
          bookingState: BookingState.BOOKED,
          rawProviderStatus: 'Manifested',
          trackingUrl: `https://www.delhivery.com/track-v2/package/${awb}`,
          providerRawResponse: booking.rawResponse,
          manifestedAt,
          updatedAt: manifestedAt,
          packages: draftShipment.packages.map((p: any) => ({ ...p, awbNumber: awb })),
          trackingEvents: [
            {
              id: `trk-${crypto.randomUUID().slice(0, 8)}`,
              eventHash: crypto
                .createHash('sha256')
                .update(`${shipmentReference}:MANIFESTED:${awb}`)
                .digest('hex'),
              source: 'BOOKING',
              rawStatus: 'Manifested',
              rawStatusCode: 'UD',
              mappedStatus: CourierShipmentStatus.MANIFESTED,
              location: pickupWh.city,
              instructions: 'Shipment manifested with Delhivery B2C Express.',
              eventTime: manifestedAt,
            },
          ],
        };

        const latestOrder = await this.repo.getOrderWithDetails(order.id);
        const list = (latestOrder?.shipments || []).map((s: any) =>
          s.id === shipmentId ? completedShipment : s,
        );
        await this.repo.saveOrderShipments(order.id, list);

        await this.audit.log({
          adminId: actor.adminId,
          actorEmail: actor.email,
          action: 'DELHIVERY_BOOK_SHIPMENT',
          entityType: 'Shipment',
          entityId: shipmentId,
          details: { orderId: order.id, orderNumber: order.orderNumber, awbNumber: awb },
        });

        if (settings.customerNotifications && order.customerEmail) {
          void this.mailer.sendMailSafe({
            to: order.customerEmail,
            subject: `Shipment Manifested for Order ${order.orderNumber} — Santhari Ayurveda`,
            html: `<p>Hi ${order.customerName},</p><p>Your order <strong>${order.orderNumber}</strong> has been manifested with <strong>Delhivery B2C Express</strong>.</p><p>AWB Number: <strong>${awb}</strong><br/>Track at: https://www.delhivery.com/track-v2/package/${awb}</p>`,
          });
        }

        return completedShipment;
      } catch (err: any) {
        const isTimeout = err instanceof DelhiveryBookingTimeoutError;
        const latestOrder = await this.repo.getOrderWithDetails(order.id);
        const failedShipment = {
          ...draftShipment,
          status: isTimeout ? CourierShipmentStatus.BOOKING_UNKNOWN : CourierShipmentStatus.BOOKING_FAILED,
          bookingState: isTimeout ? BookingState.UNKNOWN : BookingState.FAILED,
          reconcileRequired: isTimeout,
          failureReason: err?.message || 'Delhivery booking failed',
          providerRawResponse:
            err instanceof DelhiveryBookingRejectedError ? err.providerResponse : null,
          updatedAt: new Date(),
        };

        const list = (latestOrder?.shipments || []).map((s: any) =>
          s.id === shipmentId ? failedShipment : s,
        );
        await this.repo.saveOrderShipments(order.id, list);

        await this.audit.log({
          adminId: actor.adminId,
          actorEmail: actor.email,
          action: isTimeout ? 'DELHIVERY_BOOK_UNKNOWN' : 'DELHIVERY_BOOK_FAILED',
          entityType: 'Shipment',
          entityId: shipmentId,
          details: { orderId: order.id, reason: err?.message },
        });

        throw err;
      }
    } finally {
      this.activeBookingLocks.delete(order.id);
    }
  }

  async reconcileUnknownShipment(shipmentId: string, actor: AuthUserPayload) {
    const found = await this.repo.findShipmentGlobally(shipmentId);
    if (!found) throw new NotFoundException('Shipment not found.');
    const { order, shipment, shipmentIndex } = found;

    const remote = await this.delhivery.reconcileByReference(shipment.shipmentReference);
    if (!remote) {
      const updatedShipments = [...(order.shipments || [])];
      updatedShipments[shipmentIndex] = {
        ...shipment,
        status: CourierShipmentStatus.BOOKING_FAILED,
        bookingState: BookingState.FAILED,
        reconcileRequired: false,
        failureReason: 'Reconciliation confirmed no AWB was created on Delhivery. Safe to rebook.',
        updatedBy: actor.email,
        updatedAt: new Date(),
      };
      await this.repo.saveOrderShipments(order.id, updatedShipments);
      return updatedShipments[shipmentIndex];
    }

    const updatedShipments = [...(order.shipments || [])];
    updatedShipments[shipmentIndex] = {
      ...shipment,
      awbNumber: remote.awbNumber,
      status: remote.currentStatus,
      rawProviderStatus: remote.rawStatus,
      rawProviderStatusCode: remote.rawStatusCode,
      trackingUrl: `https://www.delhivery.com/track-v2/package/${remote.awbNumber}`,
      bookingState: BookingState.BOOKED,
      reconcileRequired: false,
      manifestedAt: shipment.manifestedAt || new Date(),
      lastTrackingSyncAt: new Date(),
      failureReason: null,
      updatedBy: actor.email,
      updatedAt: new Date(),
    };
    await this.repo.saveOrderShipments(order.id, updatedShipments);

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'RECONCILE_SHIPMENT',
      entityType: 'Shipment',
      entityId: shipmentId,
      details: { awbNumber: remote.awbNumber, status: remote.currentStatus },
    });

    return updatedShipments[shipmentIndex];
  }

  async bookBulkShipments(
    dto: {
      orderIds: string[];
      warehouseId?: string;
      shippingMode?: CourierShippingMode;
      confirmPackingCompleted?: boolean;
    },
    actor: AuthUserPayload,
  ) {
    const uniqueOrderIds = Array.from(new Set((dto.orderIds || []).filter(Boolean)));
    if (uniqueOrderIds.length === 0) {
      throw new BadRequestException('Select at least one eligible order for bulk booking.');
    }

    const succeeded: any[] = [];
    const failed: Array<{ orderId: string; reason: string }> = [];

    for (const orderId of uniqueOrderIds) {
      try {
        const res = await this.bookForwardShipment(
          {
            orderId,
            warehouseId: dto.warehouseId,
            shippingMode: dto.shippingMode,
            confirmPackingCompleted: dto.confirmPackingCompleted,
          },
          actor,
        );
        succeeded.push({ orderId, shipmentId: res.id, awbNumber: res.awbNumber });
      } catch (err: any) {
        failed.push({ orderId, reason: err?.message || 'Booking failed' });
      }
    }

    return {
      totalRequested: uniqueOrderIds.length,
      succeededCount: succeeded.length,
      failedCount: failed.length,
      succeeded,
      failed,
    };
  }

  async editShipment(
    shipmentId: string,
    dto: {
      customerName?: string;
      addressLine1?: string;
      customerPhone?: string;
      weightGrams?: number;
      lengthCm?: number;
      widthCm?: number;
      heightCm?: number;
      productDetails?: string;
    },
    actor: AuthUserPayload,
  ) {
    const found = await this.repo.findShipmentGlobally(shipmentId);
    if (!found) throw new NotFoundException('Shipment not found.');
    const { order, shipment, shipmentIndex } = found;

    const editableStatuses: CourierShipmentStatus[] = [
      CourierShipmentStatus.PENDING,
      CourierShipmentStatus.READY_TO_SHIP,
      CourierShipmentStatus.MANIFESTED,
      CourierShipmentStatus.PICKUP_REQUESTED,
    ];
    if (!editableStatuses.includes(shipment.status)) {
      throw new BadRequestException(
        `Shipment cannot be edited once status reaches ${shipment.status}.`,
      );
    }

    if (shipment.awbNumber && this.delhivery.hasApiToken) {
      const res = await this.delhivery.editShipment({
        waybill: shipment.awbNumber,
        name: dto.customerName,
        add: dto.addressLine1,
        phone: dto.customerPhone,
        gm: dto.weightGrams,
        shipment_length: dto.lengthCm,
        shipment_width: dto.widthCm,
        shipment_height: dto.heightCm,
        product_details: dto.productDetails,
      });
      if (!res.success) {
        throw new BadRequestException(res.message || 'Delhivery rejected shipment edit.');
      }
    }

    const updatedSnap = {
      ...(shipment.shippingAddressSnapshot as any),
      ...(dto.addressLine1 ? { line1: dto.addressLine1 } : {}),
    };
    const settings = await this.repo.getShippingSettings();
    const weight = dto.weightGrams || shipment.actualWeightGrams;
    const len = dto.lengthCm || shipment.lengthCm;
    const wid = dto.widthCm || shipment.widthCm;
    const hgt = dto.heightCm || shipment.heightCm;
    const vol = this.rates.calculateVolumetricWeightGrams(
      len,
      wid,
      hgt,
      settings.volumetricDivisor || 5000,
    );

    const updatedShipments = [...(order.shipments || [])];
    updatedShipments[shipmentIndex] = {
      ...shipment,
      shippingAddressSnapshot: updatedSnap,
      actualWeightGrams: weight,
      lengthCm: len,
      widthCm: wid,
      heightCm: hgt,
      volumetricWeightGrams: vol,
      updatedBy: actor.email,
      updatedAt: new Date(),
    };
    await this.repo.saveOrderShipments(order.id, updatedShipments);

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'EDIT_SHIPMENT',
      entityType: 'Shipment',
      entityId: shipmentId,
      details: dto as any,
    });

    return updatedShipments[shipmentIndex];
  }

  async cancelShipment(shipmentId: string, reason: string, actor: AuthUserPayload) {
    const found = await this.repo.findShipmentGlobally(shipmentId);
    if (!found) throw new NotFoundException('Shipment not found.');
    const { order, shipment, shipmentIndex } = found;

    const nonCancellable: CourierShipmentStatus[] = [
      CourierShipmentStatus.DELIVERED,
      CourierShipmentStatus.RTO_DELIVERED,
      CourierShipmentStatus.CANCELLED,
    ];
    if (nonCancellable.includes(shipment.status)) {
      throw new BadRequestException(`Cannot cancel shipment in ${shipment.status} status.`);
    }

    if (shipment.awbNumber && this.delhivery.hasApiToken) {
      const updatedPending = [...(order.shipments || [])];
      updatedPending[shipmentIndex] = {
        ...shipment,
        status: CourierShipmentStatus.CANCELLATION_PENDING,
        cancellationReason: reason || 'Cancelled by administrator',
        updatedBy: actor.email,
        updatedAt: new Date(),
      };
      await this.repo.saveOrderShipments(order.id, updatedPending);

      let providerRes: { success: boolean; message?: string };
      try {
        providerRes = await this.delhivery.cancelShipment(shipment.awbNumber);
      } catch (err: any) {
        // Provider timeout / unreachable -> keep CANCELLATION_PENDING until verified!
        await this.audit.log({
          adminId: actor.adminId,
          actorEmail: actor.email,
          action: 'CANCEL_SHIPMENT_PENDING',
          entityType: 'Shipment',
          entityId: shipmentId,
          details: { awbNumber: shipment.awbNumber, error: err?.message },
        });
        throw new BadRequestException(
          `Cancellation status uncertain (${err?.message || 'gateway timeout'}). Shipment marked as Cancellation Pending — sync tracking before rebooking.`,
        );
      }

      if (!providerRes.success) {
        // Explicit provider rejection: restore prior active status & record failure reason
        const restored = [...(order.shipments || [])];
        restored[shipmentIndex] = {
          ...shipment,
          failureReason: providerRes.message || 'Delhivery rejected cancellation request.',
          updatedAt: new Date(),
        };
        await this.repo.saveOrderShipments(order.id, restored);
        throw new BadRequestException(
          providerRes.message || 'Courier rejected cancellation request after lifecycle cutoff.',
        );
      }
    }

    const cancelledAt = new Date();
    const cleanReason = (reason || 'Cancelled by administrator').trim();
    const updatedShipments = [...(order.shipments || [])];
    updatedShipments[shipmentIndex] = {
      ...shipment,
      status: CourierShipmentStatus.CANCELLED,
      cancellationReason: cleanReason,
      cancelledBy: actor.email,
      failureReason: cleanReason,
      cancelledAt,
      updatedBy: actor.email,
      updatedAt: cancelledAt,
    };

    const existingActivities = Array.isArray((order as any).activities) ? (order as any).activities : [];
    const activityEntry = {
      id: `act-${crypto.randomUUID().slice(0, 8)}`,
      action: 'SHIPMENT_CANCELLED',
      summary: `Shipment ${shipment.awbNumber || shipment.shipmentReference} cancelled (${cleanReason}). Order remains valid for rebooking.`,
      actorEmail: actor.email,
      details: { shipmentId, awbNumber: shipment.awbNumber, reason: cleanReason },
      createdAt: cancelledAt,
    };

    await this.repo.saveOrderShipments(order.id, updatedShipments, {
      activities: [...existingActivities, activityEntry] as any,
    });

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'CANCEL_SHIPMENT',
      entityType: 'Shipment',
      entityId: shipmentId,
      details: { awbNumber: shipment.awbNumber, reason: cleanReason, autoRefunded: false, orderCancelled: false },
    });

    return updatedShipments[shipmentIndex];
  }

  async listShipments(filters?: {
    status?: string;
    tab?: string;
    shipmentType?: string;
    search?: string;
    warehouseId?: string;
    fromDate?: string;
    toDate?: string;
    page?: number;
    limit?: number;
  }) {
    const orders = await this.repo.getAllOrdersWithShipping(500);
    const flat: any[] = [];

    for (const order of orders) {
      for (const s of order.shipments || []) {
        const addr = (s.shippingAddressSnapshot || order.shippingAddress || {}) as any;
        flat.push({
          ...s,
          orderId: order.id,
          orderNumber: order.orderNumber,
          orderStatus: order.status,
          fulfillmentStatus: order.fulfillmentStatus,
          customerName: order.customerName,
          customerEmail: order.customerEmail,
          customerPhone: order.customerPhone,
          destinationCity: addr.city || '',
          destinationState: addr.state || '',
          destinationPincode: addr.postalCode || '',
        });
      }
    }

    const matchesTabBucket = (s: any, bucket: string) => {
      switch (bucket) {
        case 'BOOKING_PENDING':
          return (
            s.status === CourierShipmentStatus.PENDING ||
            s.status === CourierShipmentStatus.READY_TO_SHIP ||
            s.status === CourierShipmentStatus.BOOKING_IN_PROGRESS ||
            s.status === CourierShipmentStatus.BOOKING_UNKNOWN
          );
        case 'BOOKING_FAILED':
          return s.status === CourierShipmentStatus.BOOKING_FAILED;
        case 'AWAITING_PICKUP':
          return s.status === CourierShipmentStatus.MANIFESTED;
        case 'PICKUP_SCHEDULED':
          return s.status === CourierShipmentStatus.PICKUP_REQUESTED;
        case 'IN_TRANSIT':
          return (
            s.status === CourierShipmentStatus.PICKED_UP ||
            s.status === CourierShipmentStatus.IN_TRANSIT
          );
        case 'OUT_FOR_DELIVERY':
          return s.status === CourierShipmentStatus.OUT_FOR_DELIVERY;
        case 'DELIVERED':
          return s.status === CourierShipmentStatus.DELIVERED;
        case 'NDR':
          return s.status === CourierShipmentStatus.NDR;
        case 'RTO':
          return (
            s.status === CourierShipmentStatus.RTO_INITIATED ||
            s.status === CourierShipmentStatus.RTO_IN_TRANSIT ||
            s.status === CourierShipmentStatus.RTO_DELIVERED
          );
        case 'CANCELLED':
          return (
            s.status === CourierShipmentStatus.CANCELLED ||
            s.status === CourierShipmentStatus.CANCELLATION_PENDING
          );
        case 'EXCEPTIONS':
          return (
            s.status === CourierShipmentStatus.EXCEPTION ||
            s.status === CourierShipmentStatus.BOOKING_FAILED ||
            s.status === CourierShipmentStatus.BOOKING_UNKNOWN ||
            s.status === CourierShipmentStatus.NDR ||
            s.status === CourierShipmentStatus.CANCELLATION_PENDING
          );
        default:
          return true;
      }
    };

    const statusCounts: Record<string, number> = {
      ALL: flat.length,
      BOOKING_PENDING: 0,
      BOOKING_FAILED: 0,
      AWAITING_PICKUP: 0,
      PICKUP_SCHEDULED: 0,
      IN_TRANSIT: 0,
      OUT_FOR_DELIVERY: 0,
      DELIVERED: 0,
      NDR: 0,
      RTO: 0,
      CANCELLED: 0,
      EXCEPTIONS: 0,
    };
    const tabKeys = Object.keys(statusCounts).filter((k) => k !== 'ALL');
    for (const item of flat) {
      for (const key of tabKeys) {
        if (matchesTabBucket(item, key)) statusCounts[key]++;
      }
    }

    let filtered = flat;
    if (filters?.tab && filters.tab !== 'ALL') {
      filtered = filtered.filter((s) => matchesTabBucket(s, filters.tab!));
    } else if (filters?.status && filters.status !== 'ALL') {
      filtered = filtered.filter((s) => s.status === filters.status);
    }
    if (filters?.shipmentType && filters.shipmentType !== 'ALL') {
      filtered = filtered.filter((s) => s.shipmentType === filters.shipmentType);
    }
    if (filters?.warehouseId && filters.warehouseId !== 'ALL') {
      filtered = filtered.filter((s) => s.pickupWarehouseId === filters.warehouseId);
    }
    if (filters?.fromDate) {
      const fromMs = new Date(`${filters.fromDate}T00:00:00.000Z`).getTime();
      if (!Number.isNaN(fromMs)) {
        filtered = filtered.filter((s) => new Date(s.createdAt).getTime() >= fromMs);
      }
    }
    if (filters?.toDate) {
      const toMs = new Date(`${filters.toDate}T23:59:59.999Z`).getTime();
      if (!Number.isNaN(toMs)) {
        filtered = filtered.filter((s) => new Date(s.createdAt).getTime() <= toMs);
      }
    }
    if (filters?.search?.trim()) {
      const q = filters.search.trim().toLowerCase();
      filtered = filtered.filter((s) =>
        `${s.orderNumber} ${s.shipmentReference} ${s.awbNumber || ''} ${s.customerName} ${s.destinationPincode} ${s.destinationCity}`
          .toLowerCase()
          .includes(q),
      );
    }

    filtered.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const page = Math.max(1, Number(filters?.page || 1));
    const limit = Math.min(100, Math.max(1, Number(filters?.limit || 25)));
    const start = (page - 1) * limit;

    return {
      total: filtered.length,
      page,
      limit,
      statusCounts,
      items: filtered.slice(start, start + limit),
    };
  }

  async getOverviewMetrics() {
    const [orders, settings, jobs] = await Promise.all([
      this.repo.getAllOrdersWithShipping(500),
      this.repo.getShippingSettings(),
      this.repo.listJobs(100),
    ]);

    const shipments = orders.flatMap((o) =>
      (o.shipments || []).map((s: any) => ({
        ...s,
        orderNumber: o.orderNumber,
        customerName: o.customerName,
        destinationState: (s.shippingAddressSnapshot as any)?.state || 'Delhi',
      })),
    );

    const readyToShipOrders = orders.filter((o) => {
      const paid =
        o.status === OrderStatus.PAID || o.status === OrderStatus.PROCESSING;
      const hasActiveForward = (o.shipments || []).some(
        (s: any) => s.shipmentType === 'FORWARD' && s.status !== CourierShipmentStatus.CANCELLED,
      );
      return paid && !hasActiveForward && o.region !== ShippingRegion.INTERNATIONAL;
    });

    const returns = orders.flatMap((o) => o.returnRequests || []);
    const ndrCases = shipments.flatMap((s: any) => s.ndrCases || []);
    const expenses = await this.rates.getExpensesLedger({ limit: 500 });

    const delivered = shipments.filter((s: any) => s.status === CourierShipmentStatus.DELIVERED);
    const deliveryDurations = delivered
      .filter((s: any) => s.manifestedAt && s.deliveredAt)
      .map(
        (s: any) =>
          (new Date(s.deliveredAt).getTime() - new Date(s.manifestedAt).getTime()) /
          (1000 * 60 * 60),
      );
    const avgDeliveryHours =
      deliveryDurations.length > 0
        ? Number(
            (
              deliveryDurations.reduce((a, b) => a + b, 0) / deliveryDurations.length
            ).toFixed(1),
          )
        : 0;

    const statusCounts: Record<string, number> = {};
    const stateCounts: Record<string, number> = {};
    for (const s of shipments) {
      statusCounts[s.status] = (statusCounts[s.status] || 0) + 1;
      const st = s.destinationState || 'Unknown';
      stateCounts[st] = (stateCounts[st] || 0) + 1;
    }

    const rtoCount = shipments.filter((s: any) =>
      [
        CourierShipmentStatus.RTO_INITIATED,
        CourierShipmentStatus.RTO_IN_TRANSIT,
        CourierShipmentStatus.RTO_DELIVERED,
      ].includes(s.status),
    ).length;

    const completedShipmentsCount = delivered.length + rtoCount;
    const deliverySuccessRate =
      completedShipmentsCount > 0
        ? Number(((delivered.length / completedShipmentsCount) * 100).toFixed(1))
        : 0;
    const rtoRate =
      completedShipmentsCount > 0
        ? Number(((rtoCount / completedShipmentsCount) * 100).toFixed(1))
        : 0;

    const ndrResolved = ndrCases.filter((n: any) => n.status === 'RESOLVED').length;
    const ndrResolutionRate =
      ndrCases.length > 0 ? Number(((ndrResolved / ndrCases.length) * 100).toFixed(1)) : 0;

    return {
      kpis: {
        totalShipments: shipments.length,
        readyToShip: readyToShipOrders.length,
        bookingInProgress: statusCounts[CourierShipmentStatus.BOOKING_IN_PROGRESS] || 0,
        bookingFailed:
          (statusCounts[CourierShipmentStatus.BOOKING_FAILED] || 0) +
          (statusCounts[CourierShipmentStatus.BOOKING_UNKNOWN] || 0),
        pickupPending:
          shipments.filter(
            (s: any) =>
              s.status === CourierShipmentStatus.MANIFESTED &&
              s.pickupStatus === PickupScheduleStatus.PENDING,
          ).length,
        pickedUp: statusCounts[CourierShipmentStatus.PICKED_UP] || 0,
        inTransit: statusCounts[CourierShipmentStatus.IN_TRANSIT] || 0,
        outForDelivery: statusCounts[CourierShipmentStatus.OUT_FOR_DELIVERY] || 0,
        delivered: delivered.length,
        ndrPending: ndrCases.filter((n: any) => n.status === 'PENDING' || n.status === 'ACTION_SUBMITTED').length,
        rtoShipments: rtoCount,
        reverseShipments: shipments.filter((s: any) => s.shipmentType === ShipmentType.REVERSE).length,
        cancelledShipments: statusCounts[CourierShipmentStatus.CANCELLED] || 0,
        estimatedExpenses: expenses.summary.totalEstimated,
        actualExpenses: expenses.summary.totalActual,
        avgDeliveryHours,
        deliverySuccessRate,
        rtoRate,
        ndrResolutionRate,
        pendingReturns: returns.filter((r: any) => r.status === 'REQUESTED' || r.status === 'UNDER_REVIEW').length,
        failedJobs: jobs.filter((j: any) => j.status === 'FAILED' || j.status === 'DEAD_LETTER').length,
      },
      statusDistribution: statusCounts,
      stateDistribution: Object.entries(stateCounts).map(([state, count]) => ({ state, count })),
      recentShipments: shipments.slice(0, 12),
      readyToShipOrders: readyToShipOrders.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        customerName: o.customerName,
        customerPhone: o.customerPhone,
        totalAmount: o.totalAmount,
        packingCompleted: o.packingCompleted,
        shippingAddress: o.shippingAddress,
        items: o.items,
        createdAt: o.createdAt,
      })),
      settings,
    };
  }
}
