import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BookingState,
  CourierShipmentStatus,
  CourierShippingMode,
  OrderStatus,
  PaymentStatus,
  ReturnQcResult,
  ReturnRequestStatus,
  ReturnResolutionType,
  ShipmentType,
  UserRole,
} from '@prisma/client';
import * as crypto from 'crypto';
import { AuditService } from '../../../common/services/audit.service';
import { AuthUserPayload } from '../../../common/decorators/current-user.decorator';
import { PrismaService } from '../../../prisma/prisma.service';
import { InventoryService } from '../../inventory/inventory.service';
import { DelhiveryClient } from '../providers/delhivery/delhivery.client';
import { ShippingRepository } from '../repositories/shipping.repository';
import { RatesService } from './rates.service';
import { ShipmentsService } from './shipments.service';
import { WarehousesService } from './warehouses.service';

@Injectable()
export class ReturnsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: ShippingRepository,
    private readonly delhivery: DelhiveryClient,
    private readonly warehouses: WarehousesService,
    private readonly rates: RatesService,
    private readonly inventory: InventoryService,
    private readonly shipments: ShipmentsService,
    private readonly audit: AuditService,
  ) {}

  async createCustomerReturnRequest(
    orderId: string,
    dto: {
      resolutionType: ReturnResolutionType;
      reason: string;
      customerComment?: string;
      evidenceImages?: string[];
      requestedItems?: Array<{ orderItemId: string; quantity: number }>;
    },
    user?: AuthUserPayload,
  ) {
    const order = await this.repo.getOrderWithDetails(orderId);
    if (!order) throw new NotFoundException('Order not found.');

    const isOwner = user && (order.userId === user.sub || order.customerEmail === user.email);
    const isAdmin = user && (user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN);
    if (!isOwner && !isAdmin) {
      throw new ForbiddenException('You can request returns only for your own orders.');
    }

    const settings = await this.repo.getShippingSettings();
    if (!settings?.returnWindowDays || settings.returnWindowDays <= 0) {
      throw new BadRequestException(
        'Return policy window is not configured by the store administrator yet.',
      );
    }

    if (dto.resolutionType === ReturnResolutionType.EXCHANGE && !settings.exchangeAllowed) {
      throw new BadRequestException('Exchanges are disabled by current store return policy.');
    }

    const forwardDelivered = (order.shipments || []).find(
      (s: any) => s.shipmentType === 'FORWARD' && s.status === CourierShipmentStatus.DELIVERED,
    );
    if (!forwardDelivered && order.status !== OrderStatus.DELIVERED) {
      throw new BadRequestException('Returns can be requested only after order delivery.');
    }

    const deliveredDate = forwardDelivered?.deliveredAt
      ? new Date(forwardDelivered.deliveredAt)
      : new Date(order.updatedAt);
    const elapsedDays = (Date.now() - deliveredDate.getTime()) / (1000 * 60 * 60 * 24);
    if (elapsedDays > settings.returnWindowDays) {
      throw new BadRequestException(
        `Return window of ${settings.returnWindowDays} day(s) after delivery has expired.`,
      );
    }

    const items =
      dto.requestedItems && dto.requestedItems.length > 0
        ? dto.requestedItems
        : (order.items || []).map((it: any) => ({
            orderItemId: it.id,
            variantId: it.variantId,
            title: `${it.productName} — ${it.variantTitle}`,
            quantity: it.quantity,
            unitPrice: it.unitPrice,
          }));

    const enrichedItems = items.map((req: any) => {
      const match = (order.items || []).find((it: any) => it.id === req.orderItemId);
      if (!match || req.quantity <= 0 || req.quantity > match.quantity) {
        throw new BadRequestException('Invalid requested return quantity.');
      }
      return {
        orderItemId: match.id,
        variantId: match.variantId,
        sku: match.sku,
        title: `${match.productName} — ${match.variantTitle}`,
        quantity: req.quantity,
        unitPrice: Number(match.unitPrice),
      };
    });

    const newReq = {
      id: `ret-${crypto.randomUUID().slice(0, 8)}`,
      returnNumber: `RET-${Date.now().toString().slice(-6)}-${crypto
        .randomBytes(2)
        .toString('hex')
        .toUpperCase()}`,
      originalShipmentId: forwardDelivered?.id || null,
      reverseShipmentId: null,
      exchangeShipmentId: null,
      resolutionType: dto.resolutionType,
      status: ReturnRequestStatus.REQUESTED,
      reason: dto.reason.trim(),
      customerComment: dto.customerComment?.trim() || null,
      evidenceImages: dto.evidenceImages || [],
      requestedItems: enrichedItems,
      adminDecisionNote: null,
      reviewedBy: null,
      reviewedAt: null,
      receivedAtWarehouseAt: null,
      qcResult: ReturnQcResult.PENDING,
      qcNotes: null,
      qcPerformedBy: null,
      qcPerformedAt: null,
      inventoryRestoredAt: null,
      refundAmount: Number(
        enrichedItems.reduce((sum: number, i: any) => sum + i.unitPrice * i.quantity, 0).toFixed(2),
      ),
      refundStatus: 'NONE',
      refundedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const nextReturns = [...(order.returnRequests || []), newReq];
    await this.repo.saveOrderReturns(order.id, nextReturns);
    return newReq;
  }

  async listReturnRequests(statusFilter?: string) {
    const orders = await this.repo.getAllOrdersWithShipping(500);
    const list: any[] = [];

    for (const order of orders) {
      for (const ret of order.returnRequests || []) {
        if (statusFilter && statusFilter !== 'ALL' && ret.status !== statusFilter) continue;
        list.push({
          ...ret,
          orderId: order.id,
          orderNumber: order.orderNumber,
          customerName: order.customerName,
          customerEmail: order.customerEmail,
          customerPhone: order.customerPhone,
          shippingAddress: order.shippingAddress,
        });
      }
    }

    return list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  private async locateReturn(returnId: string) {
    const orders = await this.repo.getAllOrdersWithShipping(500);
    for (const order of orders) {
      const idx = (order.returnRequests || []).findIndex(
        (r: any) => r.id === returnId || r.returnNumber === returnId,
      );
      if (idx !== -1) {
        return { order, idx, ret: order.returnRequests[idx] };
      }
    }
    throw new NotFoundException('Return request not found.');
  }

  async decideReturn(
    returnId: string,
    approve: boolean,
    note: string | undefined,
    actor: AuthUserPayload,
  ) {
    const { order, idx, ret } = await this.locateReturn(returnId);
    if (ret.status !== ReturnRequestStatus.REQUESTED && ret.status !== ReturnRequestStatus.UNDER_REVIEW) {
      throw new BadRequestException(`Return request is already ${ret.status}.`);
    }

    const updated = {
      ...ret,
      status: approve ? ReturnRequestStatus.APPROVED : ReturnRequestStatus.REJECTED,
      adminDecisionNote: note || null,
      reviewedBy: actor.email,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    };

    const nextList = [...order.returnRequests];
    nextList[idx] = updated;
    await this.repo.saveOrderReturns(order.id, nextList);

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: approve ? 'APPROVE_RETURN' : 'REJECT_RETURN',
      entityType: 'ReturnRequest',
      entityId: ret.id,
      details: { returnNumber: ret.returnNumber, note },
    });

    return updated;
  }

  async bookReversePickup(returnId: string, actor: AuthUserPayload) {
    const { order, idx, ret } = await this.locateReturn(returnId);
    if (ret.status !== ReturnRequestStatus.APPROVED) {
      throw new BadRequestException('Return request must be APPROVED before booking reverse pickup.');
    }
    if (ret.reverseShipmentId) {
      throw new BadRequestException('Reverse pickup shipment is already booked for this return.');
    }

    const settings = await this.repo.getShippingSettings();
    if (!settings?.reversePickupEnabled || !this.delhivery.hasApiToken) {
      throw new BadRequestException(
        'Delhivery Reverse Pickup capability (DELHIVERY_REVERSE_PICKUP_ENABLED) is not enabled or verified on this account.',
      );
    }

    const returnWh = await this.warehouses.getDefaultReturnWarehouse();
    this.warehouses.assertWarehouseReadyForBooking(returnWh);

    const addr = (order.shippingAddress || {}) as Record<string, any>;
    const items: any[] = Array.isArray(ret.requestedItems) ? ret.requestedItems : [];
    const totalQty = Math.max(1, items.reduce((s, i) => s + Number(i.quantity || 1), 0));
    const weightGrams = settings.defaultPackageWeightGrams || 250;
    const len = settings.defaultLengthCm || 12;
    const wid = settings.defaultWidthCm || 8;
    const hgt = settings.defaultHeightCm || 8;

    const rvpId = `rvp-${crypto.randomUUID().slice(0, 8)}`;
    const rvpRef = `${ret.returnNumber}-RVP`;

    const booking = await this.delhivery.bookReverseShipment({
      shipmentReference: rvpRef,
      orderNumber: order.orderNumber,
      orderDateIso: new Date().toISOString(),
      declaredValue: Number(ret.refundAmount || order.totalAmount),
      shippingMode: 'Surface',
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      customerAddressLine1: String(addr.line1 || ''),
      customerAddressLine2: String(addr.line2 || ''),
      customerCity: String(addr.city || ''),
      customerState: String(addr.state || ''),
      customerPincode: String(addr.postalCode || ''),
      productsDescription: items.map((i) => `${i.title} x${i.quantity}`).join(', ').slice(0, 200),
      itemsCount: totalQty,
      weightGrams,
      lengthCm: len,
      widthCm: wid,
      heightCm: hgt,
      returnWarehouseName: String(returnWh.registeredName || returnWh.warehouseCode),
      returnAddress: returnWh.returnAddress || returnWh.address,
      returnCity: returnWh.returnCity || returnWh.city,
      returnState: returnWh.returnState || returnWh.state,
      returnPincode: returnWh.returnPincode || returnWh.pincode,
      returnPhone: String(returnWh.returnPhone || returnWh.contactPhone || ''),
    });

    const reverseShipment = {
      id: rvpId,
      shipmentReference: rvpRef,
      packageReference: `${rvpRef}-P1`,
      courierProvider: 'DELHIVERY',
      awbNumber: booking.awbNumber,
      paymentMode: 'Pickup',
      codAmount: 0,
      shipmentType: ShipmentType.REVERSE,
      shippingMode: 'Surface',
      pickupWarehouseId: returnWh.id,
      returnWarehouseId: returnWh.id,
      pickupWarehouseCode: returnWh.registeredName || returnWh.warehouseCode,
      returnWarehouseCode: returnWh.registeredName || returnWh.warehouseCode,
      shippingAddressSnapshot: addr,
      productDetailsSnapshot: items,
      actualWeightGrams: weightGrams,
      lengthCm: len,
      widthCm: wid,
      heightCm: hgt,
      volumetricWeightGrams: this.rates.calculateVolumetricWeightGrams(
        len,
        wid,
        hgt,
        settings.volumetricDivisor || 5000,
      ),
      volumetricDivisor: settings.volumetricDivisor || 5000,
      customerShippingCharged: 0,
      estimatedShippingCost: 0,
      actualShippingCost: null,
      status: CourierShipmentStatus.MANIFESTED,
      rawProviderStatus: 'RVP Manifested',
      trackingUrl: `https://www.delhivery.com/track-v2/package/${booking.awbNumber}`,
      bookingState: BookingState.BOOKED,
      packingCompleted: true,
      reconcileRequired: false,
      manifestedAt: new Date(),
      createdBy: actor.email,
      updatedBy: actor.email,
      createdAt: new Date(),
      updatedAt: new Date(),
      packages: [],
      itemAllocations: items,
      trackingEvents: [],
      ndrCases: [],
      rtoRecord: null,
      shippingCosts: [
        this.rates.buildCostRecord({
          costType: 'REVERSE',
          customerChargedAmount: 0,
          estimatedCost: 0,
          notes: 'Reverse Pickup AWB generated',
        }),
      ],
    };

    const nextReturns = [...order.returnRequests];
    nextReturns[idx] = {
      ...ret,
      reverseShipmentId: rvpId,
      status: ReturnRequestStatus.PICKUP_SCHEDULED,
      updatedAt: new Date(),
    };

    await this.repo.saveOrderShipments(order.id, [...(order.shipments || []), reverseShipment], {
      returnRequests: nextReturns,
    });

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'BOOK_REVERSE_PICKUP',
      entityType: 'ReturnRequest',
      entityId: ret.id,
      details: { awbNumber: booking.awbNumber, rvpRef },
    });

    return { returnRequest: nextReturns[idx], reverseShipment };
  }

  async receiveAtWarehouse(returnId: string, actor: AuthUserPayload) {
    const { order, idx, ret } = await this.locateReturn(returnId);
    const updated = {
      ...ret,
      status: ReturnRequestStatus.RECEIVED_AT_WAREHOUSE,
      receivedAtWarehouseAt: new Date(),
      updatedAt: new Date(),
    };
    const nextList = [...order.returnRequests];
    nextList[idx] = updated;
    await this.repo.saveOrderReturns(order.id, nextList);

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'RECEIVE_RETURN_WAREHOUSE',
      entityType: 'ReturnRequest',
      entityId: ret.id,
    });

    return updated;
  }

  async completeQcAndResolve(
    returnId: string,
    dto: {
      qcResult: ReturnQcResult;
      qcNotes?: string;
      restoreInventory?: boolean;
      issueRefund?: boolean;
      createExchangeShipment?: boolean;
    },
    actor: AuthUserPayload,
  ) {
    const { order, idx, ret } = await this.locateReturn(returnId);
    if (!ret.receivedAtWarehouseAt) {
      throw new BadRequestException(
        'Physical return receipt at warehouse must be recorded before QC resolution or inventory restoration.',
      );
    }

    let inventoryRestoredAt = ret.inventoryRestoredAt || null;
    if (dto.restoreInventory) {
      if (inventoryRestoredAt) {
        throw new BadRequestException('Inventory already restored for this return request.');
      }
      if (dto.qcResult !== ReturnQcResult.PASSED) {
        throw new BadRequestException('Cannot restore inventory when return QC did not pass.');
      }
      await this.prisma.$transaction(async (tx) => {
        for (const item of (ret.requestedItems as any[]) || []) {
          await this.inventory.restockCommittedTx(tx, item.variantId, item.quantity, order.id);
        }
      });
      inventoryRestoredAt = new Date();
    }

    let refundStatus = ret.refundStatus || 'NONE';
    let refundedAt = ret.refundedAt || null;
    if (dto.issueRefund) {
      if (refundedAt || refundStatus === 'REFUNDED') {
        throw new BadRequestException('Refund has already been processed for this return.');
      }
      const captured = (order.payments || []).find((p: any) => p.status === PaymentStatus.CAPTURED);
      if (!captured) {
        throw new BadRequestException('No captured prepaid payment found on order.');
      }
      await this.prisma.$transaction(async (tx) => {
        await tx.payment.update({
          where: { id: captured.id },
          data: { status: PaymentStatus.REFUNDED, refundedAt: new Date() },
        });
        await tx.order.update({
          where: { id: order.id },
          data: { status: OrderStatus.REFUNDED },
        });
      });
      refundStatus = 'REFUNDED';
      refundedAt = new Date();
    }

    let exchangeShipmentId = ret.exchangeShipmentId || null;
    if (dto.createExchangeShipment && ret.resolutionType === ReturnResolutionType.EXCHANGE) {
      const settings = await this.repo.getShippingSettings();
      if (!settings?.exchangeAllowed) {
        throw new BadRequestException('Exchange fulfillment is disabled in policy settings.');
      }
      const exchangeShp = await this.shipments.bookForwardShipment(
        {
          orderId: order.id,
          confirmPackingCompleted: true,
          notes: `Exchange replacement for ${ret.returnNumber}`,
        },
        actor,
      );
      exchangeShipmentId = exchangeShp.id;
    }

    const nextStatus =
      refundStatus === 'REFUNDED'
        ? ReturnRequestStatus.REFUNDED
        : exchangeShipmentId
          ? ReturnRequestStatus.EXCHANGED
          : dto.qcResult === ReturnQcResult.PASSED
            ? ReturnRequestStatus.QC_PASSED
            : ReturnRequestStatus.QC_FAILED;

    const updated = {
      ...ret,
      qcResult: dto.qcResult,
      qcNotes: dto.qcNotes || null,
      qcPerformedBy: actor.email,
      qcPerformedAt: new Date(),
      inventoryRestoredAt,
      refundStatus,
      refundedAt,
      exchangeShipmentId,
      status: nextStatus,
      updatedAt: new Date(),
    };

    const nextList = [...order.returnRequests];
    nextList[idx] = updated;
    await this.repo.saveOrderReturns(order.id, nextList);

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'RETURN_QC_RESOLUTION',
      entityType: 'ReturnRequest',
      entityId: ret.id,
      details: { qcResult: dto.qcResult, refundStatus, exchangeShipmentId },
    });

    return updated;
  }
}
