import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CourierShipmentStatus, NdrState } from '@prisma/client';
import * as crypto from 'crypto';
import { AuditService } from '../../../common/services/audit.service';
import { AuthUserPayload } from '../../../common/decorators/current-user.decorator';
import { DelhiveryClient } from '../providers/delhivery/delhivery.client';
import { ShippingRepository } from '../repositories/shipping.repository';

@Injectable()
export class NdrService {
  constructor(
    private readonly repo: ShippingRepository,
    private readonly delhivery: DelhiveryClient,
    private readonly audit: AuditService,
  ) {}

  async listNdrCases(statusFilter?: string) {
    const orders = await this.repo.getAllOrdersWithShipping(500);
    const list: any[] = [];

    for (const order of orders) {
      for (const s of order.shipments || []) {
        for (const n of s.ndrCases || []) {
          if (statusFilter && statusFilter !== 'ALL' && n.status !== statusFilter) continue;
          list.push({
            ...n,
            shipmentId: s.id,
            shipmentReference: s.shipmentReference,
            shipmentStatus: s.status,
            orderId: order.id,
            orderNumber: order.orderNumber,
            customerName: order.customerName,
            customerPhone: order.customerPhone,
            customerEmail: order.customerEmail,
            shippingAddress: s.shippingAddressSnapshot,
          });
        }
      }
    }

    return list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  async handleNdrAction(
    ndrCaseId: string,
    dto: {
      actionType:
        | 'RE-ATTEMPT'
        | 'DEFER_DLV'
        | 'EDIT_DETAILS'
        | 'REQUEST_RTO'
        | 'REMARK_ONLY';
      deferredDate?: string;
      customerName?: string;
      customerPhone?: string;
      addressLine1?: string;
      customerConfirmed?: boolean;
      customerNote?: string;
      adminRemarks?: string;
    },
    actor: AuthUserPayload,
  ) {
    const orders = await this.repo.getAllOrdersWithShipping(500);
    let targetOrder: any = null;
    let targetShipmentIdx = -1;
    let targetNdrIdx = -1;

    for (const order of orders) {
      (order.shipments || []).forEach((s: any, sIdx: number) => {
        (s.ndrCases || []).forEach((n: any, nIdx: number) => {
          if (n.id === ndrCaseId) {
            targetOrder = order;
            targetShipmentIdx = sIdx;
            targetNdrIdx = nIdx;
          }
        });
      });
      if (targetOrder) break;
    }

    if (!targetOrder) throw new NotFoundException('NDR case not found.');

    const shipments = [...targetOrder.shipments];
    const shipment = { ...shipments[targetShipmentIdx] };
    const ndrCases = [...(shipment.ndrCases || [])];
    const ndr = { ...ndrCases[targetNdrIdx] };

    if (
      [
        CourierShipmentStatus.DELIVERED,
        CourierShipmentStatus.CANCELLED,
        CourierShipmentStatus.RTO_DELIVERED,
      ].includes(shipment.status)
    ) {
      throw new BadRequestException(`NDR actions cannot be applied in ${shipment.status} status.`);
    }

    const settings = await this.repo.getShippingSettings();
    let uplId: string | null = ndr.latestUplId || null;
    let providerStatus = 'LOGGED_LOCALLY';
    let providerResponse: any = null;

    if (
      dto.actionType === 'RE-ATTEMPT' ||
      dto.actionType === 'DEFER_DLV' ||
      dto.actionType === 'EDIT_DETAILS'
    ) {
      if (!settings?.ndrManagementEnabled || !this.delhivery.hasApiToken) {
        throw new BadRequestException(
          'Delhivery NDR API action capability (DELHIVERY_NDR_ENABLED) is not enabled or API token is missing. You may save internal remarks or enable NDR Management after verifying account permissions.',
        );
      }

      if (dto.actionType === 'DEFER_DLV' && !dto.deferredDate) {
        throw new BadRequestException('Deferred delivery date (YYYY-MM-DD) is required.');
      }

      const apiRes = await this.delhivery.submitNdrAction({
        waybill: ndr.awbNumber,
        act: dto.actionType,
        deferred_date: dto.deferredDate,
        name: dto.customerName,
        phone: dto.customerPhone,
        add: dto.addressLine1,
      });

      uplId = apiRes.uplId;
      providerResponse = apiRes.rawResponse;
      providerStatus = apiRes.success ? 'SUBMITTED_TO_DELHIVERY' : 'PROVIDER_FAILED';
    }

    const nextNdrStatus =
      dto.actionType === 'REQUEST_RTO'
        ? NdrState.RTO_REQUESTED
        : dto.actionType === 'DEFER_DLV'
          ? NdrState.RESCHEDULED
          : dto.actionType === 'REMARK_ONLY'
            ? ndr.status
            : providerStatus === 'PROVIDER_FAILED'
              ? NdrState.FAILED
              : NdrState.ACTION_SUBMITTED;

    const actionEntry = {
      id: `ndract-${crypto.randomUUID().slice(0, 8)}`,
      actionType: dto.actionType,
      payload: dto,
      providerUplId: uplId,
      providerStatus,
      providerResponse,
      actorEmail: actor.email,
      remarks: dto.adminRemarks || dto.customerNote || null,
      createdAt: new Date(),
    };

    ndr.status = nextNdrStatus;
    ndr.latestUplId = uplId;
    if (dto.customerConfirmed !== undefined) ndr.customerConfirmed = dto.customerConfirmed;
    if (dto.customerNote !== undefined) ndr.customerNote = dto.customerNote;
    if (dto.adminRemarks !== undefined) ndr.adminRemarks = dto.adminRemarks;
    ndr.actions = [actionEntry, ...(ndr.actions || [])];
    ndr.updatedAt = new Date();

    ndrCases[targetNdrIdx] = ndr;
    shipment.ndrCases = ndrCases;
    shipment.updatedAt = new Date();
    shipments[targetShipmentIdx] = shipment;

    await this.repo.saveOrderShipments(targetOrder.id, shipments);

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: `NDR_${dto.actionType}`,
      entityType: 'NdrCase',
      entityId: ndrCaseId,
      details: { awbNumber: ndr.awbNumber, uplId, providerStatus },
    });

    return ndr;
  }
}
