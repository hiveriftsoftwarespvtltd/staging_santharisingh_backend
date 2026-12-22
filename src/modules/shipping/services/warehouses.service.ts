import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import * as crypto from 'crypto';
import { AuditService } from '../../../common/services/audit.service';
import { AuthUserPayload } from '../../../common/decorators/current-user.decorator';
import { DelhiveryClient } from '../providers/delhivery/delhivery.client';
import { ShippingRepository } from '../repositories/shipping.repository';

@Injectable()
export class WarehousesService {
  constructor(
    private readonly repo: ShippingRepository,
    private readonly delhivery: DelhiveryClient,
    private readonly audit: AuditService,
  ) {}

  async listWarehouses() {
    const [warehouses, orders] = await Promise.all([
      this.repo.listWarehouses(),
      this.repo.getAllOrdersWithShipping(400),
    ]);

    const counts = new Map<string, number>();
    for (const order of orders) {
      for (const s of order.shipments || []) {
        if (s.pickupWarehouseId) {
          counts.set(s.pickupWarehouseId, (counts.get(s.pickupWarehouseId) || 0) + 1);
        }
      }
    }

    return warehouses.map((w: any) => ({
      ...w,
      shipmentCount: counts.get(w.id) || 0,
    }));
  }

  async getDefaultPickupWarehouse() {
    const [warehouses, settings] = await Promise.all([
      this.repo.listWarehouses(),
      this.repo.getShippingSettings(),
    ]);
    if (settings?.defaultPickupWarehouseId) {
      const match = warehouses.find(
        (w: any) => w.id === settings.defaultPickupWarehouseId && w.isActive,
      );
      if (match) return match;
    }
    return warehouses.find((w: any) => w.isDefaultPickup && w.isActive) || warehouses[0] || null;
  }

  async getDefaultReturnWarehouse() {
    const [warehouses, settings] = await Promise.all([
      this.repo.listWarehouses(),
      this.repo.getShippingSettings(),
    ]);
    if (settings?.defaultReturnWarehouseId) {
      const match = warehouses.find(
        (w: any) => w.id === settings.defaultReturnWarehouseId && w.isActive,
      );
      if (match) return match;
    }
    return warehouses.find((w: any) => w.isDefaultReturn && w.isActive) || this.getDefaultPickupWarehouse();
  }

  assertWarehouseReadyForBooking(wh: any) {
    if (!wh || !wh.isActive) {
      throw new BadRequestException('No active pickup warehouse selected or enabled.');
    }
    const missing: string[] = [];
    if (!(wh.registeredName || '').trim()) {
      missing.push('Registered Delhivery Warehouse Identifier');
    }
    if (!wh.isVerifiedWithProvider) {
      missing.push('Delhivery One Registration Verification');
    }
    if (!(wh.contactName || '').trim()) missing.push('Contact Name');
    if (!(wh.contactPhone || '').trim()) missing.push('Contact Phone');
    if (!(wh.contactEmail || '').trim()) missing.push('Contact Email');
    if (!/^[1-9][0-9]{5}$/.test(String(wh.pincode || '').trim())) {
      missing.push('Valid 6-digit Pincode');
    }

    if (missing.length > 0) {
      throw new BadRequestException(
        `Pickup warehouse "${wh.displayName}" has configuration blockers: ${missing.join(', ')}. Verify and save contact info in Warehouse Management before live booking.`,
      );
    }
  }

  async createWarehouse(dto: Record<string, any>, actor: AuthUserPayload) {
    if (!/^[1-9][0-9]{5}$/.test(String(dto.pincode || '').trim())) {
      throw new BadRequestException('Warehouse pincode must be a valid 6-digit Indian pincode.');
    }

    const warehouses = await this.repo.listWarehouses();
    if (warehouses.some((w: any) => w.warehouseCode === String(dto.warehouseCode || '').trim())) {
      throw new BadRequestException('A warehouse with this identifier code already exists.');
    }

    let providerSynced = false;
    let providerPayload: any = null;
    if (dto.syncWithProvider) {
      if (!dto.contactPhone || !dto.contactEmail) {
        throw new BadRequestException(
          'Contact phone and email are required to register a warehouse with Delhivery.',
        );
      }
      const res = await this.delhivery.createWarehouse({
        name: String(dto.registeredName || dto.warehouseCode).trim(),
        registeredName: String(dto.registeredName || dto.warehouseCode).trim(),
        address: String(dto.address || '').trim(),
        city: String(dto.city || '').trim(),
        state: String(dto.state || '').trim(),
        pincode: String(dto.pincode || '').trim(),
        country: 'India',
        phone: String(dto.contactPhone || '').trim(),
        email: String(dto.contactEmail || '').trim(),
        returnAddress: dto.returnAddress?.trim(),
        returnCity: dto.returnCity?.trim(),
        returnState: dto.returnState?.trim(),
        returnPincode: dto.returnPincode?.trim(),
        returnCountry: 'India',
      });
      providerSynced = res.success;
      providerPayload = res.rawResponse;
    }

    const newWh = {
      id: `wh-${crypto.randomUUID().slice(0, 8)}`,
      displayName: String(dto.displayName || '').trim(),
      warehouseCode: String(dto.warehouseCode || '').trim(),
      registeredName: dto.registeredName?.trim() || null,
      address: String(dto.address || '').trim(),
      landmark: dto.landmark?.trim() || null,
      city: String(dto.city || '').trim(),
      state: String(dto.state || '').trim(),
      pincode: String(dto.pincode || '').trim(),
      country: 'India',
      countryCode: 'IN',
      timezone: 'Asia/Kolkata',
      contactName: dto.contactName?.trim() || null,
      contactPhone: dto.contactPhone?.trim() || null,
      contactEmail: dto.contactEmail?.trim() || null,
      returnAddress: dto.returnAddress?.trim() || String(dto.address || '').trim(),
      returnCity: dto.returnCity?.trim() || String(dto.city || '').trim(),
      returnState: dto.returnState?.trim() || String(dto.state || '').trim(),
      returnPincode: dto.returnPincode?.trim() || String(dto.pincode || '').trim(),
      returnCountry: 'India',
      returnPhone: dto.returnPhone?.trim() || dto.contactPhone?.trim() || null,
      isDefaultPickup: Boolean(dto.isDefaultPickup),
      isDefaultReturn: Boolean(dto.isDefaultReturn),
      isActive: true,
      isVerifiedWithProvider: Boolean(dto.isVerifiedWithProvider) || providerSynced,
      verificationNote: dto.verificationNote?.trim() || null,
      providerPayload,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const nextList = warehouses.map((w: any) => ({
      ...w,
      ...(dto.isDefaultPickup ? { isDefaultPickup: false } : {}),
      ...(dto.isDefaultReturn ? { isDefaultReturn: false } : {}),
    }));
    nextList.push(newWh);

    await this.repo.saveWarehouses(nextList);

    if (newWh.isDefaultPickup || newWh.isDefaultReturn) {
      await this.repo.updateShippingSettings({
        ...(newWh.isDefaultPickup ? { defaultPickupWarehouseId: newWh.id } : {}),
        ...(newWh.isDefaultReturn ? { defaultReturnWarehouseId: newWh.id } : {}),
      });
    }

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'CREATE_WAREHOUSE',
      entityType: 'PickupWarehouse',
      entityId: newWh.id,
      details: { warehouseCode: newWh.warehouseCode, providerSynced },
    });

    return newWh;
  }

  async updateWarehouse(id: string, dto: Record<string, any>, actor: AuthUserPayload) {
    const warehouses = await this.repo.listWarehouses();
    const idx = warehouses.findIndex((w: any) => w.id === id);
    if (idx === -1) throw new NotFoundException('Warehouse not found.');

    const existing = warehouses[idx];
    const merged: any = {
      ...existing,
      displayName: dto.displayName ?? existing.displayName,
      registeredName:
        dto.registeredName !== undefined ? dto.registeredName : existing.registeredName,
      address: dto.address ?? existing.address,
      landmark: dto.landmark !== undefined ? dto.landmark : existing.landmark,
      city: dto.city ?? existing.city,
      state: dto.state ?? existing.state,
      pincode: dto.pincode ?? existing.pincode,
      contactName: dto.contactName !== undefined ? dto.contactName : existing.contactName,
      contactPhone: dto.contactPhone !== undefined ? dto.contactPhone : existing.contactPhone,
      contactEmail: dto.contactEmail !== undefined ? dto.contactEmail : existing.contactEmail,
      returnAddress: dto.returnAddress !== undefined ? dto.returnAddress : existing.returnAddress,
      returnCity: dto.returnCity !== undefined ? dto.returnCity : existing.returnCity,
      returnState: dto.returnState !== undefined ? dto.returnState : existing.returnState,
      returnPincode: dto.returnPincode !== undefined ? dto.returnPincode : existing.returnPincode,
      returnPhone: dto.returnPhone !== undefined ? dto.returnPhone : existing.returnPhone,
      isActive: dto.isActive !== undefined ? Boolean(dto.isActive) : existing.isActive,
      isVerifiedWithProvider:
        dto.isVerifiedWithProvider !== undefined
          ? Boolean(dto.isVerifiedWithProvider)
          : existing.isVerifiedWithProvider,
      verificationNote:
        dto.verificationNote !== undefined ? dto.verificationNote : existing.verificationNote,
      updatedAt: new Date(),
    };

    if (dto.syncWithProvider) {
      if (!merged.contactPhone || !merged.contactEmail) {
        throw new BadRequestException(
          'Contact phone and email are required before syncing to Delhivery.',
        );
      }
      const res = await this.delhivery.editWarehouse({
        name: String(merged.registeredName || existing.warehouseCode).trim(),
        registeredName: String(merged.registeredName || existing.warehouseCode).trim(),
        address: merged.address,
        city: merged.city,
        state: merged.state,
        pincode: merged.pincode,
        country: 'India',
        phone: merged.contactPhone,
        email: merged.contactEmail,
        returnAddress: merged.returnAddress || merged.address,
        returnCity: merged.returnCity || merged.city,
        returnState: merged.returnState || merged.state,
        returnPincode: merged.returnPincode || merged.pincode,
        returnCountry: 'India',
      });
      merged.providerPayload = res.rawResponse;
      if (res.success) merged.isVerifiedWithProvider = true;
    }

    const nextList = warehouses.map((w: any, i: number) => {
      if (i === idx) {
        return {
          ...merged,
          ...(dto.isDefaultPickup !== undefined
            ? { isDefaultPickup: Boolean(dto.isDefaultPickup) }
            : {}),
          ...(dto.isDefaultReturn !== undefined
            ? { isDefaultReturn: Boolean(dto.isDefaultReturn) }
            : {}),
        };
      }
      return {
        ...w,
        ...(dto.isDefaultPickup ? { isDefaultPickup: false } : {}),
        ...(dto.isDefaultReturn ? { isDefaultReturn: false } : {}),
      };
    });

    await this.repo.saveWarehouses(nextList);

    if (dto.isDefaultPickup || dto.isDefaultReturn) {
      await this.repo.updateShippingSettings({
        ...(dto.isDefaultPickup ? { defaultPickupWarehouseId: id } : {}),
        ...(dto.isDefaultReturn ? { defaultReturnWarehouseId: id } : {}),
      });
    }

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'UPDATE_WAREHOUSE',
      entityType: 'PickupWarehouse',
      entityId: id,
      details: { syncWithProvider: Boolean(dto.syncWithProvider) },
    });

    return nextList[idx];
  }
}
