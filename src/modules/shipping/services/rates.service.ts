import { BadRequestException, Injectable } from '@nestjs/common';
import { CourierShippingMode, ShippingRegion } from '@prisma/client';
import * as crypto from 'crypto';
import { NormalizedRateQuote } from '../providers/courier.interface';
import { DelhiveryClient } from '../providers/delhivery/delhivery.client';
import { ShippingRepository } from '../repositories/shipping.repository';

@Injectable()
export class RatesService {
  constructor(
    private readonly repo: ShippingRepository,
    private readonly delhivery: DelhiveryClient,
  ) {}

  calculateVolumetricWeightGrams(
    lengthCm: number,
    widthCm: number,
    heightCm: number,
    divisor = 5000,
  ): number {
    const safeDivisor = Math.max(1000, divisor || 5000);
    const volGrams =
      ((Math.max(0.1, lengthCm) * Math.max(0.1, widthCm) * Math.max(0.1, heightCm)) /
        safeDivisor) *
      1000;
    return Math.max(1, Math.ceil(volGrams));
  }

  /**
   * Customer-facing Pan-India Prepaid shipping calculation (Admin-configurable rules).
   * International shipping is completely disabled.
   */
  async calculateCustomerShipping(params: {
    region?: ShippingRegion;
    subtotalAfterDiscount: number;
    weightGrams?: number;
    postalCode?: string;
  }) {
    if (params.region === ShippingRegion.INTERNATIONAL) {
      throw new BadRequestException(
        'International shipping is disabled. Only Pan-India domestic prepaid delivery is supported.',
      );
    }

    const [adminSettings, shippingSettings] = await Promise.all([
      this.repo.getAdminSettingsDoc(),
      this.repo.getShippingSettings(),
    ]);

    const freeThreshold =
      shippingSettings?.freeShippingThreshold ?? Number(adminSettings?.freeShippingThreshold || 0);
    const flatFee =
      shippingSettings?.flatShippingFee ?? Number(adminSettings?.panIndiaShippingFee || 0);
    const per500g = Number(shippingSettings?.weightBasedRatePer500g || 0);
    const weightGrams = Math.max(
      1,
      params.weightGrams ?? (shippingSettings?.defaultPackageWeightGrams || 250),
    );

    const free =
      (freeThreshold === 0 && flatFee === 0 && per500g === 0) ||
      (freeThreshold > 0 && params.subtotalAfterDiscount >= freeThreshold);

    let shippingAmount = 0;
    if (!free) {
      const units500g = Math.ceil(weightGrams / 500);
      shippingAmount = Number((flatFee + (per500g > 0 ? units500g * per500g : 0)).toFixed(2));
    }

    return {
      region: ShippingRegion.PAN_INDIA,
      shippingAmount,
      freeShippingEligible: shippingAmount === 0,
      freeShippingThreshold: freeThreshold,
      estimatedDeliveryDays: '3–5 business days',
      carrier: 'Delhivery B2C Express',
      paymentMode: 'Prepaid',
      internationalEnabled: false,
      codEnabled: false,
    };
  }

  /**
   * Admin courier freight estimator via Delhivery Kinko API.
   * Maintained separately from customer shipping charges.
   */
  async estimateCourierCost(params: {
    originPincode?: string;
    destinationPincode: string;
    actualWeightGrams: number;
    lengthCm?: number;
    widthCm?: number;
    heightCm?: number;
    shippingMode?: CourierShippingMode;
    shipmentStatusType?: 'Delivered' | 'RTO' | 'DTO';
  }): Promise<NormalizedRateQuote> {
    if (!/^[1-9][0-9]{5}$/.test(String(params.destinationPincode || '').trim())) {
      throw new BadRequestException('Valid 6-digit Indian destination pincode is required.');
    }

    const settings = await this.repo.getShippingSettings();
    const origin = (params.originPincode || '110053').trim();
    const l = params.lengthCm || settings?.defaultLengthCm || 12;
    const w = params.widthCm || settings?.defaultWidthCm || 8;
    const h = params.heightCm || settings?.defaultHeightCm || 8;
    const divisor = settings?.volumetricDivisor || 5000;
    const volWeight = this.calculateVolumetricWeightGrams(l, w, h, divisor);
    const chargeableWeight = Math.max(Math.max(1, Math.round(params.actualWeightGrams)), volWeight);
    const mode = params.shippingMode || settings?.defaultShippingMode || CourierShippingMode.SURFACE;

    if (!this.delhivery.hasApiToken) {
      return {
        originPincode: origin,
        destinationPincode: params.destinationPincode,
        weightGrams: params.actualWeightGrams,
        volumetricWeightGrams: volWeight,
        chargeableWeightGrams: chargeableWeight,
        shippingMode: mode,
        paymentMode: 'Prepaid',
        estimatedCost: 0,
        apiAvailable: false,
        note: 'DELHIVERY_API_TOKEN is not configured — configure server env to fetch live Delhivery rates.',
      };
    }

    try {
      const quote = await this.delhivery.estimateRates({
        originPincode: origin,
        destinationPincode: params.destinationPincode,
        weightGrams: chargeableWeight,
        shippingMode: mode === CourierShippingMode.EXPRESS ? 'Express' : 'Surface',
        shipmentStatusType: params.shipmentStatusType || 'Delivered',
      });
      return {
        ...quote,
        volumetricWeightGrams: volWeight,
        chargeableWeightGrams: chargeableWeight,
      };
    } catch (err: any) {
      return {
        originPincode: origin,
        destinationPincode: params.destinationPincode,
        weightGrams: params.actualWeightGrams,
        volumetricWeightGrams: volWeight,
        chargeableWeightGrams: chargeableWeight,
        shippingMode: mode,
        paymentMode: 'Prepaid',
        estimatedCost: 0,
        apiAvailable: false,
        note: err?.message || 'Unable to fetch Delhivery cost estimate right now.',
      };
    }
  }

  buildCostRecord(params: {
    costType: 'FORWARD' | 'REVERSE' | 'RTO' | 'EXCHANGE';
    customerChargedAmount: number;
    estimatedCost: number;
    actualCost?: number | null;
    additionalCharges?: number;
    adjustments?: number;
    notes?: string;
  }) {
    const actual = params.actualCost ?? null;
    const baseCost = actual ?? params.estimatedCost;
    const variance = Number(
      (
        params.customerChargedAmount -
        (baseCost + (params.additionalCharges || 0) + (params.adjustments || 0))
      ).toFixed(2),
    );

    return {
      id: `cost-${crypto.randomUUID().slice(0, 8)}`,
      costType: params.costType,
      customerChargedAmount: params.customerChargedAmount,
      estimatedCost: params.estimatedCost,
      actualCost: actual,
      additionalCharges: params.additionalCharges || 0,
      adjustments: params.adjustments || 0,
      varianceAmount: variance,
      billedSource: actual !== null ? 'IMPORTED_OR_ADMIN' : 'DELHIVERY_ESTIMATE',
      notes: params.notes || null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  }

  async getExpensesLedger(query?: { costType?: string; limit?: number }) {
    const orders = await this.repo.getAllOrdersWithShipping(400);
    const records: any[] = [];

    for (const order of orders) {
      for (const shipment of order.shipments || []) {
        for (const cost of shipment.shippingCosts || []) {
          if (query?.costType && query.costType !== 'ALL' && cost.costType !== query.costType) {
            continue;
          }
          records.push({
            ...cost,
            orderNumber: order.orderNumber,
            orderId: order.id,
            shipmentId: shipment.id,
            shipmentReference: shipment.shipmentReference,
            awbNumber: shipment.awbNumber,
            shippingMode: shipment.shippingMode,
            shipmentStatus: shipment.status,
            actualWeightGrams: shipment.actualWeightGrams,
            volumetricWeightGrams: shipment.volumetricWeightGrams,
          });
        }
      }
    }

    records.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const summary = records.reduce(
      (acc, r) => {
        acc.totalCustomerCharged += Number(r.customerChargedAmount || 0);
        acc.totalEstimated += Number(r.estimatedCost || 0);
        acc.totalActual += Number(r.actualCost || 0);
        acc.totalAdditional += Number(r.additionalCharges || 0);
        acc.totalVariance += Number(r.varianceAmount || 0);
        if (r.costType === 'RTO') acc.rtoCost += Number(r.actualCost ?? r.estimatedCost ?? 0);
        if (r.costType === 'REVERSE') acc.reverseCost += Number(r.actualCost ?? r.estimatedCost ?? 0);
        return acc;
      },
      {
        totalCustomerCharged: 0,
        totalEstimated: 0,
        totalActual: 0,
        totalAdditional: 0,
        totalVariance: 0,
        rtoCost: 0,
        reverseCost: 0,
      },
    );

    return {
      summary: {
        totalCustomerCharged: Number(summary.totalCustomerCharged.toFixed(2)),
        totalEstimated: Number(summary.totalEstimated.toFixed(2)),
        totalActual: Number(summary.totalActual.toFixed(2)),
        totalAdditional: Number(summary.totalAdditional.toFixed(2)),
        totalVariance: Number(summary.totalVariance.toFixed(2)),
        rtoCost: Number(summary.rtoCost.toFixed(2)),
        reverseCost: Number(summary.reverseCost.toFixed(2)),
      },
      records: records.slice(0, Math.min(500, query?.limit || 200)),
    };
  }
}
