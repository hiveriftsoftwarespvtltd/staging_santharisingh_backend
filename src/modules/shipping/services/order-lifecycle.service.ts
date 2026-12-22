import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  BookingState,
  CancellationState,
  CourierShipmentStatus,
  FulfillmentStatus,
  OrderStatus,
  PaymentStatus,
  ShipmentStatus,
} from '@prisma/client';
import * as crypto from 'crypto';
import { AuthUserPayload } from '../../../common/decorators/current-user.decorator';
import { AuditService } from '../../../common/services/audit.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { InventoryService } from '../../inventory/inventory.service';
import { DelhiveryClient } from '../providers/delhivery/delhivery.client';
import { ShippingRepository } from '../repositories/shipping.repository';
import {
  PHYSICAL_DISPATCH_SHIPMENT_STATUSES,
  TERMINAL_ORDER_STATUSES,
} from './order-lifecycle.helpers';

@Injectable()
export class OrderLifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: ShippingRepository,
    private readonly inventory: InventoryService,
    private readonly delhivery: DelhiveryClient,
    private readonly audit: AuditService,
  ) {}

  buildActivity(action: string, summary: string, actorEmail?: string, details?: any) {
    return {
      id: `act-${crypto.randomUUID().slice(0, 8)}`,
      action,
      summary,
      actorEmail: actorEmail || 'system',
      details: details || null,
      createdAt: new Date(),
    };
  }

  assertNotTerminalForFulfillment(order: any) {
    if (TERMINAL_ORDER_STATUSES.has(order.status)) {
      throw new BadRequestException(
        `Order ${order.orderNumber} is locked in terminal status ${order.status}.`,
      );
    }
  }

  /**
   * Rejects unrestricted generic status mutations and terminal overrides.
   * Only PAID -> PROCESSING is permitted via legacy status patch; all other transitions
   * must happen through dedicated validated actions (pack, book shipment, sync, cancel, refund).
   */
  async handleRestrictedLegacyStatusUpdate(
    orderId: string,
    requestedStatus: OrderStatus,
    actor: AuthUserPayload,
  ) {
    const order = await this.repo.getOrderWithDetails(orderId);
    if (!order) throw new NotFoundException('Order not found.');

    if (TERMINAL_ORDER_STATUSES.has(order.status)) {
      throw new BadRequestException(
        `Order ${order.orderNumber} is ${order.status} and locked against manual status changes.`,
      );
    }

    if (order.status === requestedStatus) {
      return order;
    }

    if (order.status === OrderStatus.PAID && requestedStatus === OrderStatus.PROCESSING) {
      return this.startProcessing(order.id, actor);
    }

    if (requestedStatus === OrderStatus.CANCELLED) {
      throw new BadRequestException(
        'Use the dedicated Order Cancellation workflow so active shipments, inventory, and refunds are handled safely.',
      );
    }

    if (
      requestedStatus === OrderStatus.SHIPPED ||
      requestedStatus === OrderStatus.DELIVERED ||
      requestedStatus === OrderStatus.REFUNDED
    ) {
      throw new BadRequestException(
        `Manual transition to ${requestedStatus} is disabled. Status updates automatically from verified courier scans, packing, or refund workflows.`,
      );
    }

    throw new BadRequestException(
      `Invalid status transition from ${order.status} to ${requestedStatus}.`,
    );
  }

  async startProcessing(orderId: string, actor: AuthUserPayload) {
    const order = await this.repo.getOrderWithDetails(orderId);
    if (!order) throw new NotFoundException('Order not found.');
    this.assertNotTerminalForFulfillment(order);

    const hasCaptured = (order.payments || []).some((p: any) => p.status === PaymentStatus.CAPTURED);
    if (!hasCaptured) {
      throw new BadRequestException('Payment must be verified before starting order processing.');
    }
    if (order.status !== OrderStatus.PAID && order.status !== OrderStatus.PROCESSING) {
      throw new BadRequestException(`Cannot start processing from ${order.status} state.`);
    }

    const updated = await this.prisma.order.update({
      where: { id: order.id },
      data: {
        status: OrderStatus.PROCESSING,
        fulfillmentStatus: order.packingCompleted
          ? FulfillmentStatus.PACKED
          : FulfillmentStatus.PROCESSING,
        activities: {
          push: this.buildActivity(
            'ORDER_PROCESSING_STARTED',
            'Order moved to Processing by administrator.',
            actor.email,
          ) as any,
        },
      },
      include: { payments: true },
    });

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'START_ORDER_PROCESSING',
      entityType: 'Order',
      entityId: order.id,
      details: { orderNumber: order.orderNumber },
    });

    return updated;
  }

  async markPacked(orderId: string, actor: AuthUserPayload) {
    const order = await this.repo.getOrderWithDetails(orderId);
    if (!order) throw new NotFoundException('Order not found.');
    this.assertNotTerminalForFulfillment(order);

    const hasCaptured = (order.payments || []).some((p: any) => p.status === PaymentStatus.CAPTURED);
    if (!hasCaptured) {
      throw new BadRequestException('Payment must be verified before packing.');
    }

    const packedAt = new Date();
    const updated = await this.repo.saveOrderShipments(order.id, order.shipments || [], {
      packingCompleted: true,
      packedAt,
      activities: [
        ...((order as any).activities || []),
        this.buildActivity(
          'ORDER_PACKED',
          'Order packed and marked Ready to Ship.',
          actor.email,
        ),
      ] as any,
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

  /**
   * Authoritative separated Order Cancellation workflow.
   * Rejects DELIVERED/REFUNDED orders, cancels eligible active Delhivery AWBs first,
   * refuses false success on uncertain/dispatched shipments, restores inventory once,
   * and records eligible refund / credit note metadata.
   */
  async cancelOrder(
    orderId: string,
    dto: { reason: string; initiateRefund?: boolean },
    actor: AuthUserPayload,
  ) {
    const reason = (dto.reason || '').trim();
    if (!reason) {
      throw new BadRequestException('A cancellation reason is required.');
    }

    const order = await this.repo.getOrderWithDetails(orderId);
    if (!order) throw new NotFoundException('Order not found.');

    if (order.status === OrderStatus.DELIVERED) {
      throw new BadRequestException(
        'Delivered orders cannot be cancelled. Use the Return / Exchange workflow instead.',
      );
    }
    if (order.status === OrderStatus.REFUNDED) {
      throw new BadRequestException('Refunded orders are already closed.');
    }
    if (order.status === OrderStatus.CANCELLED && order.cancellationStatus === CancellationState.CANCELLED) {
      return { order, alreadyCancelled: true };
    }

    const shipments: any[] = [...(order.shipments || [])];
    const activeForwardIndices: number[] = [];
    shipments.forEach((s, idx) => {
      if (
        s.shipmentType === 'FORWARD' &&
        s.status !== CourierShipmentStatus.CANCELLED &&
        s.status !== CourierShipmentStatus.BOOKING_FAILED
      ) {
        activeForwardIndices.push(idx);
      }
    });

    // Check if any shipment requires reconciliation first
    const unknownIdx = activeForwardIndices.find(
      (idx) =>
        shipments[idx].bookingState === BookingState.IN_PROGRESS ||
        shipments[idx].bookingState === BookingState.UNKNOWN ||
        shipments[idx].status === CourierShipmentStatus.BOOKING_UNKNOWN,
    );
    if (unknownIdx !== undefined) {
      await this.prisma.order.update({
        where: { id: order.id },
        data: {
          cancellationStatus: CancellationState.ACTION_REQUIRED,
          cancellationReason: reason,
        },
      });
      throw new BadRequestException(
        `Shipment ${shipments[unknownIdx].shipmentReference} has an unresolved booking state. Reconcile with Delhivery first before cancelling this order.`,
      );
    }

    // Check if any parcel has already physically left the warehouse with courier
    const physicallyDispatched = activeForwardIndices.find((idx) =>
      PHYSICAL_DISPATCH_SHIPMENT_STATUSES.has(shipments[idx].status),
    );
    if (physicallyDispatched !== undefined) {
      await this.prisma.order.update({
        where: { id: order.id },
        data: {
          cancellationStatus: CancellationState.ACTION_REQUIRED,
          cancellationReason: reason,
          activities: {
            push: this.buildActivity(
              'ORDER_CANCEL_ACTION_REQUIRED',
              `Order cancellation blocked: shipment ${shipments[physicallyDispatched].awbNumber || shipments[physicallyDispatched].shipmentReference} is already ${shipments[physicallyDispatched].status}. Intercept or wait for RTO.`,
              actor.email,
              { reason },
            ) as any,
          },
        },
      });
      throw new BadRequestException(
        `Shipment ${shipments[physicallyDispatched].awbNumber || shipments[physicallyDispatched].shipmentReference} is already with the courier (${shipments[physicallyDispatched].status}). Use courier RTO intercept before completing cancellation.`,
      );
    }

    // Cancel every pre-pickup active forward AWB with Delhivery before marking order cancelled
    for (const idx of activeForwardIndices) {
      const s = shipments[idx];
      if (s.awbNumber && this.delhivery.hasApiToken) {
        shipments[idx] = {
          ...s,
          status: CourierShipmentStatus.CANCELLATION_PENDING,
          updatedBy: actor.email,
          updatedAt: new Date(),
        };
        await this.prisma.order.update({
          where: { id: order.id },
          data: {
            shipments: { set: shipments as any },
            cancellationStatus: CancellationState.PENDING,
            cancellationReason: reason,
          },
        });

        try {
          const providerRes = await this.delhivery.cancelShipment(s.awbNumber);
          if (!providerRes.success) {
            shipments[idx] = {
              ...s,
              status: s.status,
              failureReason: providerRes.message || 'Delhivery rejected AWB cancellation.',
              updatedAt: new Date(),
            };
            await this.prisma.order.update({
              where: { id: order.id },
              data: {
                shipments: { set: shipments as any },
                cancellationStatus: CancellationState.ACTION_REQUIRED,
              },
            });
            throw new BadRequestException(
              providerRes.message ||
                `Delhivery rejected cancellation for AWB ${s.awbNumber}. Order marked Action Required.`,
            );
          }
        } catch (err: any) {
          if (err instanceof BadRequestException) throw err;
          // Network or uncertain timeout -> retain PENDING state cleanly
          await this.prisma.order.update({
            where: { id: order.id },
            data: {
              cancellationStatus: CancellationState.PENDING,
            },
          });
          throw new BadRequestException(
            `Unable to confirm AWB ${s.awbNumber} cancellation with Delhivery (${err?.message || 'timeout'}). Order stays in Cancellation Pending.`,
          );
        }
      }

      const now = new Date();
      shipments[idx] = {
        ...s,
        status: CourierShipmentStatus.CANCELLED,
        cancelledAt: now,
        cancellationReason: `Order cancelled: ${reason}`,
        cancelledBy: actor.email,
        failureReason: `Order cancelled: ${reason}`,
        updatedBy: actor.email,
        updatedAt: now,
      };
    }

    const cancelledAt = new Date();
    const capturedPayment = (order.payments || []).find(
      (p: any) => p.status === PaymentStatus.CAPTURED,
    );
    const shouldRestockOnce = !order.inventoryRestoredAt;
    const isUnpaidPending =
      order.status === OrderStatus.PENDING || order.status === OrderStatus.AWAITING_PAYMENT;
    const isCommittedPreDispatch =
      order.status === OrderStatus.PAID ||
      order.status === OrderStatus.PROCESSING ||
      order.status === OrderStatus.SHIPPED;

    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      if (shouldRestockOnce) {
        if (isUnpaidPending) {
          for (const item of order.items || []) {
            await this.inventory.releaseReservedStockTx(
              tx,
              item.variantId,
              item.quantity,
              order.id,
              'ORDER_CANCELLED_RELEASE',
            );
          }
        } else if (isCommittedPreDispatch) {
          for (const item of order.items || []) {
            await this.inventory.restockCommittedTx(
              tx,
              item.variantId,
              item.quantity,
              order.id,
              'ORDER_CANCELLED_RESTOCK',
            );
          }
        }
      }

      let refundRecorded = false;
      if (dto.initiateRefund !== false && capturedPayment && !capturedPayment.refundedAt) {
        await tx.payment.update({
          where: { id: capturedPayment.id },
          data: {
            status: PaymentStatus.REFUNDED,
            refundedAt: cancelledAt,
            failureReason: `Order cancelled refund: ${reason}`,
          },
        });
        refundRecorded = true;
      }

      const existingInvoice = (order as any).invoice || null;
      const updatedInvoice = existingInvoice
        ? {
            ...existingInvoice,
            isVoided: true,
            creditNoteNumber:
              existingInvoice.creditNoteNumber ||
              `SA-CN-${order.orderNumber.replace(/^SA-/, '')}`,
            creditNoteDate: existingInvoice.creditNoteDate || cancelledAt,
            creditNoteReason: reason,
          }
        : undefined;

      return tx.order.update({
        where: { id: order.id },
        data: {
          status: OrderStatus.CANCELLED,
          fulfillmentStatus: FulfillmentStatus.CANCELLED,
          cancellationStatus: CancellationState.CANCELLED,
          cancellationReason: reason,
          cancelledAt,
          cancelledBy: actor.email,
          ...(shouldRestockOnce ? { inventoryRestoredAt: cancelledAt } : {}),
          ...(updatedInvoice ? { invoice: { set: updatedInvoice as any } } : {}),
          shipments: { set: shipments as any },
          shipment: {
            set: {
              carrier: 'Delhivery B2C Express',
              trackingNumber: null,
              trackingUrl: null,
              shiprocketOrderId: order.shipment?.shiprocketOrderId || null,
              shiprocketShipmentId: null,
              region: order.region,
              estimatedDeliveryDays: 'Cancelled',
              status: ShipmentStatus.PENDING,
              shippedAt: null,
              deliveredAt: null,
            },
          },
          activities: {
            push: this.buildActivity(
              'ORDER_CANCELLED',
              `Order cancelled by ${actor.email}. Reason: ${reason}${refundRecorded ? ' (Prepaid refund recorded)' : ''}`,
              actor.email,
              {
                cancelledShipmentsCount: activeForwardIndices.length,
                inventoryRestored: shouldRestockOnce,
                refundRecorded,
              },
            ) as any,
          },
        },
        include: { payments: true },
      });
    });

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'CANCEL_ORDER',
      entityType: 'Order',
      entityId: order.id,
      details: {
        orderNumber: order.orderNumber,
        reason,
        cancelledShipmentsCount: activeForwardIndices.length,
      },
    });

    return { order: updatedOrder, alreadyCancelled: false };
  }
}
