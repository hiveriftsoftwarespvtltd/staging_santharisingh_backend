import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CourierShipmentStatus, OrderStatus, PaymentStatus } from '@prisma/client';
import { AuditService } from '../../../common/services/audit.service';
import { AuthUserPayload } from '../../../common/decorators/current-user.decorator';
import { PrismaService } from '../../../prisma/prisma.service';
import { InventoryService } from '../../inventory/inventory.service';
import { ShippingRepository } from '../repositories/shipping.repository';
import { RatesService } from './rates.service';

@Injectable()
export class RtoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: ShippingRepository,
    private readonly inventory: InventoryService,
    private readonly rates: RatesService,
    private readonly audit: AuditService,
  ) {}

  async listRtoRecords() {
    const orders = await this.repo.getAllOrdersWithShipping(500);
    const list: any[] = [];

    for (const order of orders) {
      for (const s of order.shipments || []) {
        const isRtoStatus = (
          [
            CourierShipmentStatus.RTO_INITIATED,
            CourierShipmentStatus.RTO_IN_TRANSIT,
            CourierShipmentStatus.RTO_DELIVERED,
          ] as CourierShipmentStatus[]
        ).includes(s.status);

        if (s.rtoRecord || isRtoStatus) {
          list.push({
            ...(s.rtoRecord || {
              id: `rto-${s.id}`,
              awbNumber: s.awbNumber,
              status: s.status,
              rtoReason: s.rawProviderStatus || 'RTO',
              initiatedAt: s.updatedAt,
              inventoryRestoredAt: null,
              refundStatus: 'NONE',
            }),
            shipmentId: s.id,
            shipmentReference: s.shipmentReference,
            shipmentStatus: s.status,
            orderId: order.id,
            orderNumber: order.orderNumber,
            customerName: order.customerName,
            customerEmail: order.customerEmail,
            totalAmount: order.totalAmount,
            items: s.itemAllocations,
          });
        }
      }
    }

    return list.sort((a, b) => new Date(b.initiatedAt || b.createdAt).getTime() - new Date(a.initiatedAt || a.createdAt).getTime());
  }

  /**
   * Confirms physical RTO warehouse receipt & QC inspection before any stock restoration or prepaid refund.
   */
  async receiveAndInspectRto(
    shipmentId: string,
    dto: {
      packageCondition: string;
      qcPassed: boolean;
      qcNotes?: string;
      restockQty?: number;
      damagedQty?: number;
      missingQty?: number;
      rtoShippingCost?: number;
      restoreInventory?: boolean;
      initiateRefund?: boolean;
    },
    actor: AuthUserPayload,
  ) {
    const found = await this.repo.findShipmentGlobally(shipmentId);
    if (!found) throw new NotFoundException('Shipment not found.');
    const { order, shipment, shipmentIndex } = found;

    const existingRto: Record<string, any> = shipment.rtoRecord || {
      id: `rto-${shipment.id}`,
      awbNumber: shipment.awbNumber,
      rtoReason: shipment.rawProviderStatus || 'RTO',
      status: shipment.status,
      initiatedAt: shipment.updatedAt || new Date(),
      receivedAtWarehouse: null,
      inventoryRestoredAt: null,
      rtoShippingCost: 0,
      refundStatus: 'NONE',
      refundedAt: null,
    };

    const totalAllocated = (shipment.itemAllocations || []).reduce(
      (sum: number, a: any) => sum + Number(a.quantity || 0),
      0,
    );
    const restockQty = Math.min(totalAllocated, Math.max(0, Number(dto.restockQty ?? (dto.qcPassed ? totalAllocated : 0))));
    const damagedQty = Math.max(0, Number(dto.damagedQty || 0));
    const missingQty = Math.max(0, Number(dto.missingQty || 0));
    if (restockQty + damagedQty + missingQty > totalAllocated) {
      throw new BadRequestException(
        `Combined inspected units (${restockQty + damagedQty + missingQty}) cannot exceed shipped quantity (${totalAllocated}).`,
      );
    }

    let inventoryRestoredAt = existingRto.inventoryRestoredAt || null;
    if (dto.restoreInventory) {
      if (inventoryRestoredAt) {
        throw new BadRequestException('Inventory has already been restored for this RTO.');
      }
      if (!dto.qcPassed || restockQty <= 0) {
        throw new BadRequestException(
          'Inventory restoration requires passed QC and restock quantity > 0.',
        );
      }

      await this.prisma.$transaction(async (tx) => {
        let remainingToRestore = restockQty;
        for (const alloc of shipment.itemAllocations || []) {
          if (remainingToRestore <= 0) break;
          const take = Math.min(remainingToRestore, Number(alloc.quantity));
          await this.inventory.restockCommittedTx(tx, alloc.variantId, take, order.id);
          remainingToRestore -= take;
        }
      });
      inventoryRestoredAt = new Date();
    }

    let refundStatus = existingRto.refundStatus || 'NONE';
    let refundedAt = existingRto.refundedAt || null;
    if (dto.initiateRefund) {
      if (refundedAt || refundStatus === 'REFUNDED') {
        throw new BadRequestException('Prepaid refund has already been processed for this RTO.');
      }
      const capturedPayment = (order.payments || []).find(
        (p: any) => p.status === PaymentStatus.CAPTURED,
      );
      if (!capturedPayment) {
        throw new BadRequestException('No captured prepaid payment found on this order to refund.');
      }

      await this.prisma.$transaction(async (tx) => {
        await tx.payment.update({
          where: { id: capturedPayment.id },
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

    const rtoCostVal = Number(dto.rtoShippingCost || existingRto.rtoShippingCost || 0);
    const nextShippingCosts = [...(shipment.shippingCosts || [])];
    if (rtoCostVal > 0 && !nextShippingCosts.some((c: any) => c.costType === 'RTO')) {
      nextShippingCosts.push(
        this.rates.buildCostRecord({
          costType: 'RTO',
          customerChargedAmount: 0,
          estimatedCost: rtoCostVal,
          actualCost: rtoCostVal,
          notes: 'Recorded upon RTO warehouse receipt',
        }),
      );
    }

    const nextRto = {
      ...existingRto,
      status: 'RECEIVED_AT_WAREHOUSE',
      receivedAtWarehouse: existingRto.receivedAtWarehouse || new Date(),
      receivedBy: actor.email,
      packageCondition: dto.packageCondition,
      qcPassed: dto.qcPassed,
      qcNotes: dto.qcNotes || null,
      restockQty,
      damagedQty,
      missingQty,
      inventoryRestoredAt,
      rtoShippingCost: rtoCostVal,
      refundStatus,
      refundedAt,
      updatedAt: new Date(),
    };

    const nextShipments = [...(order.shipments || [])];
    nextShipments[shipmentIndex] = {
      ...shipment,
      status: CourierShipmentStatus.RTO_DELIVERED,
      rtoRecord: nextRto as any,
      shippingCosts: nextShippingCosts,
      updatedAt: new Date(),
    };

    await this.repo.saveOrderShipments(order.id, nextShipments);

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'RTO_WAREHOUSE_INSPECTION',
      entityType: 'RtoRecord',
      entityId: shipment.id,
      details: {
        awbNumber: shipment.awbNumber,
        qcPassed: dto.qcPassed,
        restockQty,
        refundStatus,
      },
    });

    return nextRto;
  }
}
