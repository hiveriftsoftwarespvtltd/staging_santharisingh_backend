import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CourierShipmentStatus } from '@prisma/client';
import { DelhiveryClient } from '../providers/delhivery/delhivery.client';
import { ShippingRepository } from '../repositories/shipping.repository';

@Injectable()
export class LabelsService {
  constructor(
    private readonly repo: ShippingRepository,
    private readonly delhivery: DelhiveryClient,
  ) {}

  async getShipmentLabel(shipmentId: string, forceRefresh = false) {
    const found = await this.repo.findShipmentGlobally(shipmentId);
    if (!found) throw new NotFoundException('Shipment not found.');

    const { order, shipment, shipmentIndex } = found;
    if (!shipment.awbNumber) {
      throw new BadRequestException(
        'AWB number has not been allocated yet. Reconcile or complete booking first without creating a duplicate shipment.',
      );
    }
    if (shipment.status === CourierShipmentStatus.CANCELLED) {
      throw new BadRequestException('Shipping labels cannot be generated for cancelled shipments.');
    }

    if (!forceRefresh && (shipment.labelUrl || shipment.labelData)) {
      return {
        shipmentId: shipment.id,
        shipmentReference: shipment.shipmentReference,
        awbNumber: shipment.awbNumber,
        orderNumber: order.orderNumber,
        pdfUrl: shipment.labelUrl || null,
        labelData: shipment.labelData,
        cached: true,
      };
    }

    let pdfUrl: string | null = shipment.labelUrl || null;
    let labelData: any = shipment.labelData || null;
    let providerFetchError: string | null = null;

    if (this.delhivery.hasApiToken) {
      try {
        const res = await this.delhivery.fetchLabel(shipment.awbNumber);
        pdfUrl = res.pdfUrl || pdfUrl;
        labelData = res.labelJson || labelData;

        const updatedShipments = [...(order.shipments || [])];
        updatedShipments[shipmentIndex] = {
          ...shipment,
          labelUrl: pdfUrl,
          labelData: labelData || undefined,
          updatedAt: new Date(),
        };
        await this.repo.saveOrderShipments(order.id, updatedShipments);
      } catch (err: any) {
        providerFetchError = err?.message || 'Unable to fetch Delhivery packing slip.';
      }
    } else {
      providerFetchError =
        'DELHIVERY_API_TOKEN is not configured; returning internal packing summary.';
    }

    return {
      shipmentId: shipment.id,
      shipmentReference: shipment.shipmentReference,
      awbNumber: shipment.awbNumber,
      orderNumber: order.orderNumber,
      pdfUrl,
      labelData: labelData || {
        waybill: shipment.awbNumber,
        order: order.orderNumber,
        paymentMode: shipment.paymentMode,
        weightGrams: shipment.actualWeightGrams,
        dimensionsCm: `${shipment.lengthCm}x${shipment.widthCm}x${shipment.heightCm}`,
        consignee: shipment.shippingAddressSnapshot,
        originWarehouseCode: shipment.pickupWarehouseCode,
      },
      providerFetchError,
      cached: false,
    };
  }

  async getBulkLabels(shipmentIds: string[]) {
    const uniqueIds = Array.from(new Set((shipmentIds || []).filter(Boolean)));
    if (uniqueIds.length === 0) {
      throw new BadRequestException('Select at least one manifested shipment to generate labels.');
    }

    const results: any[] = [];
    const errors: Array<{ shipmentId: string; reason: string }> = [];

    for (const id of uniqueIds) {
      try {
        const label = await this.getShipmentLabel(id, false);
        results.push(label);
      } catch (err: any) {
        errors.push({ shipmentId: id, reason: err?.message || 'Label fetch failed' });
      }
    }

    return {
      totalRequested: uniqueIds.length,
      generatedCount: results.length,
      failedCount: errors.length,
      labels: results,
      errors,
    };
  }
}
