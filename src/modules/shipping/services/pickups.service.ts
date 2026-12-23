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

  private getIstNowInfo() {
    const now = new Date();
    const istFmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = Object.fromEntries(istFmt.formatToParts(now).map((p) => [p.type, p.value]));
    return {
      todayStr: `${parts.year}-${parts.month}-${parts.day}`,
      hour: Number(parts.hour || 0),
      minute: Number(parts.minute || 0),
    };
  }

  async getPickupSlots(warehouseId?: string, dateStr?: string) {
    const warehouses = await this.repo.listWarehouses();
    const wh = warehouseId
      ? warehouses.find((w: any) => w.id === warehouseId && w.isActive)
      : warehouses.find((w: any) => w.isDefaultPickup && w.isActive) || warehouses[0];
    if (!wh) throw new NotFoundException('Active warehouse not found.');

    const ist = this.getIstNowInfo();
    const targetDate = (dateStr || ist.todayStr).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
      throw new BadRequestException('Invalid pickup date format. Use YYYY-MM-DD.');
    }

    const isPastDate = targetDate < ist.todayStr;
    const isToday = targetDate === ist.todayStr;
    const dayOfWeek = new Date(`${targetDate}T12:00:00+05:30`).getDay(); // 0 = Sunday
    const isSunday = dayOfWeek === 0;

    // Delhivery B2C Standard API does not expose dynamic live pickup slot availability;
    // return warehouse operating hours in Asia/Kolkata clearly labelled as preferred request windows.
    const configuredWindows = [
      { value: '10:00:00', endHour: 12, label: '10:00 AM – 12:00 PM (Preferred)' },
      { value: '12:00:00', endHour: 14, label: '12:00 PM – 02:00 PM (Preferred)' },
      { value: '14:00:00', endHour: 16, label: '02:00 PM – 04:00 PM (Preferred)' },
      { value: '16:00:00', endHour: 18, label: '04:00 PM – 06:00 PM (Preferred)' },
    ];

    const currentHourDecimal = ist.hour + ist.minute / 60;
    const slots = configuredWindows.map((win) => {
      const passedToday = isToday && currentHourDecimal >= win.endHour - 0.5;
      const disabled = isPastDate || isSunday || passedToday;
      return {
        value: win.value,
        label: win.label,
        available: !disabled,
        reason: isPastDate
          ? 'Past date'
          : isSunday
            ? 'Warehouse closed on Sunday'
            : passedToday
              ? 'Cutoff passed for today (IST)'
              : null,
      };
    });

    const pickups = await this.repo.listPickups();
    const existingForDate = pickups.find(
      (p: any) =>
        p.warehouseId === wh.id &&
        p.pickupDate === targetDate &&
        (p.status === PickupScheduleStatus.SCHEDULED || p.status === PickupScheduleStatus.PENDING),
    );

    return {
      warehouse: {
        id: wh.id,
        displayName: wh.displayName,
        address: wh.address,
        pincode: wh.pincode,
        registeredName: wh.registeredName || wh.warehouseCode,
      },
      pickupDate: targetDate,
      timezone: 'Asia/Kolkata',
      slotAvailabilityMode: 'CONFIGURED_PREFERRED',
      slotNotice:
        'Preferred pickup windows based on warehouse operating hours (Mon–Sat, Asia/Kolkata). Final acceptance is confirmed by Delhivery upon submission.',
      existingPickup: existingForDate || null,
      slots,
    };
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
    const ist = this.getIstNowInfo();
    const cleanDate = String(dto.pickupDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      throw new BadRequestException('Invalid pickup date format. Expected YYYY-MM-DD.');
    }
    if (cleanDate < ist.todayStr) {
      throw new BadRequestException('Pickup date cannot be in the past (Asia/Kolkata).');
    }
    const slotInfo = await this.getPickupSlots(dto.warehouseId, cleanDate);
    const chosenSlot = slotInfo.slots.find((s) => s.value === String(dto.pickupTime || '').trim());
    if (chosenSlot && !chosenSlot.available) {
      throw new BadRequestException(chosenSlot.reason || 'Selected pickup time slot is unavailable.');
    }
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
        const matchesWarehouse =
          s.pickupWarehouseId === dto.warehouseId || (!s.pickupWarehouseId && wh.isDefaultPickup);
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
        const rawMsg = String(err?.message || 'Pickup request failed');
        failureReason = /wallet balance/i.test(rawMsg)
          ? `Delhivery wallet issue: ${rawMsg}. Please recharge your Delhivery One wallet above ₹500 to schedule pickups.`
          : rawMsg;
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
