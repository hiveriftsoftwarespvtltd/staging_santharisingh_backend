import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CourierShipmentStatus, PickupScheduleStatus } from '@prisma/client';
import * as crypto from 'crypto';
import { AuditService } from '../../../common/services/audit.service';
import { AuthUserPayload } from '../../../common/decorators/current-user.decorator';
import { DelhiveryClient } from '../providers/delhivery/delhivery.client';
import { ShippingRepository } from '../repositories/shipping.repository';

@Injectable()
export class PickupsService {
  constructor(
    private readonly repo: ShippingRepository,
    private readonly delhivery: DelhiveryClient,
    private readonly audit: AuditService,
  ) {}

  async listPickups() {
    return this.repo.listPickups();
  }

  async createConsolidatedPickup(
    dto: {
      warehouseId: string;
      pickupDate: string;
      pickupTime: string;
      shipmentIds?: string[];
    },
    actor: AuthUserPayload,
  ) {
    const [warehouses, pickups, orders, settings] = await Promise.all([
      this.repo.listWarehouses(),
      this.repo.listPickups(),
      this.repo.getAllOrdersWithShipping(400),
      this.repo.getShippingSettings(),
    ]);

    const wh = warehouses.find((w: any) => w.id === dto.warehouseId && w.isActive);
    if (!wh) throw new NotFoundException('Active warehouse not found.');
    const whCode = String(wh.registeredName || wh.warehouseCode);

    const existingDuplicate = pickups.find(
      (p: any) =>
        p.warehouseId === dto.warehouseId &&
        p.pickupDate === dto.pickupDate &&
        (p.status === PickupScheduleStatus.SCHEDULED || p.status === PickupScheduleStatus.PENDING),
    );
    if (existingDuplicate) {
      throw new BadRequestException(
        `A pickup request (${existingDuplicate.pickupReference}) already exists for ${wh.displayName} on ${dto.pickupDate}. Avoid duplicate pickup requests.`,
      );
    }

    // Group ready manifested shipments belonging to this warehouse
    const candidateOrdersShipments: Array<{ order: any; shipment: any; idx: number }> = [];
    for (const order of orders) {
      (order.shipments || []).forEach((s: any, idx: number) => {
        const matchesWarehouse = s.pickupWarehouseId === dto.warehouseId;
        const matchesSelected =
          !dto.shipmentIds || dto.shipmentIds.length === 0 || dto.shipmentIds.includes(s.id);
        const eligible =
          s.status === CourierShipmentStatus.MANIFESTED &&
          s.pickupStatus === PickupScheduleStatus.PENDING &&
          Boolean(s.awbNumber);

        if (matchesWarehouse && matchesSelected && eligible) {
          candidateOrdersShipments.push({ order, shipment: s, idx });
        }
      });
    }

    if (candidateOrdersShipments.length === 0) {
      throw new BadRequestException(
        'No manifested shipments awaiting pickup for this warehouse.',
      );
    }

    let providerPickupId: string | null = null;
    let providerResponse: any = null;
    let status: PickupScheduleStatus = PickupScheduleStatus.SCHEDULED;
    let failureReason: string | null = null;

    if (settings?.delhiveryEnabled && this.delhivery.hasApiToken) {
      try {
        const outcome = await this.delhivery.requestPickup({
          pickupLocation: whCode,
          pickupDate: dto.pickupDate,
          pickupTime: dto.pickupTime,
          expectedPackageCount: candidateOrdersShipments.length,
        });
        providerPickupId = outcome.providerPickupId;
        providerResponse = outcome.rawResponse;
        if (!outcome.success) {
          status = PickupScheduleStatus.FAILED;
          failureReason = outcome.message || 'Delhivery rejected pickup request.';
        }
      } catch (err: any) {
        status = PickupScheduleStatus.FAILED;
        failureReason = err?.message || 'Pickup request failed';
      }
    } else {
      throw new BadRequestException(
        'Enable Delhivery integration & configure DELHIVERY_API_TOKEN before scheduling live courier pickups.',
      );
    }

    const pickupRecord = {
      id: `pck-${crypto.randomUUID().slice(0, 8)}`,
      pickupReference: `PKP-${dto.pickupDate.replace(/-/g, '')}-${crypto
        .randomBytes(2)
        .toString('hex')
        .toUpperCase()}`,
      providerPickupId,
      warehouseId: dto.warehouseId,
      warehouseCode: whCode,
      pickupDate: dto.pickupDate,
      pickupTime: dto.pickupTime,
      expectedPackageCount: candidateOrdersShipments.length,
      status,
      failureReason,
      providerResponse,
      createdBy: actor.email,
      shipmentIds: candidateOrdersShipments.map((c) => c.shipment.id),
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    await this.repo.savePickups([...(await this.repo.listPickups()).reverse(), pickupRecord]);

    if (status === PickupScheduleStatus.SCHEDULED) {
      const groupedByOrder = new Map<string, { order: any; indices: number[] }>();
      for (const item of candidateOrdersShipments) {
        const cur = groupedByOrder.get(item.order.id) || { order: item.order, indices: [] };
        cur.indices.push(item.idx);
        groupedByOrder.set(item.order.id, cur);
      }

      for (const [, entry] of groupedByOrder) {
        const nextShipments = [...(entry.order.shipments || [])];
        for (const i of entry.indices) {
          nextShipments[i] = {
            ...nextShipments[i],
            pickupRequestId: pickupRecord.id,
            pickupStatus: PickupScheduleStatus.SCHEDULED,
            status: CourierShipmentStatus.PICKUP_REQUESTED,
            updatedAt: new Date(),
          };
        }
        await this.repo.saveOrderShipments(entry.order.id, nextShipments);
      }
    }

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'CREATE_CONSOLIDATED_PICKUP',
      entityType: 'PickupRequest',
      entityId: pickupRecord.id,
      details: {
        warehouseCode: whCode,
        pickupDate: dto.pickupDate,
        packageCount: candidateOrdersShipments.length,
        status,
      },
    });

    if (status === PickupScheduleStatus.FAILED) {
      throw new BadRequestException(failureReason || 'Pickup request failed.');
    }

    return pickupRecord;
  }
}
