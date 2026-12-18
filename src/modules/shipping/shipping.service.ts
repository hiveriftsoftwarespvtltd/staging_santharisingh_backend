import { Injectable } from '@nestjs/common';
import { ShippingRegion } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class ShippingService {
  constructor(private readonly prisma: PrismaService) {}

  // Shiprocket external login/sync disabled per admin configuration;
  // dynamic rates and manual courier tracking remain fully active.
  async getShiprocketToken(): Promise<string | null> {
    return null;
  }

  async checkPincodeServiceability(_deliveryPostcode: string, _weightKg = 0.2, _cod = false) {
    return null;
  }

  async createShiprocketAdhocOrder(_order: any) {
    return { synced: false, reason: 'SHIPROCKET_DISABLED' };
  }

  async calculateShipping(
    region: ShippingRegion,
    subtotalAfterDiscount: number,
    _postalCode?: string,
  ) {
    const settings = await this.prisma.adminSettings.findUnique({ where: { id: 'default' } });
    const freeThreshold = settings ? Number(settings.freeShippingThreshold) : 0;
    const panIndiaFee = settings ? Number(settings.panIndiaShippingFee) : 0;
    const intlFee = settings ? Number(settings.internationalShippingFee) : 1490;

    if (region === ShippingRegion.INTERNATIONAL) {
      return {
        region,
        shippingAmount: intlFee,
        freeShippingEligible: false,
        freeShippingThreshold: freeThreshold,
        estimatedDeliveryDays: '7–12 business days',
        carrier: 'DHL / FedEx International Express',
        shiprocketEnabled: false,
      };
    }

    const free = subtotalAfterDiscount >= freeThreshold || subtotalAfterDiscount === 0;

    return {
      region,
      shippingAmount: free ? 0 : panIndiaFee,
      freeShippingEligible: free,
      freeShippingThreshold: freeThreshold,
      estimatedDeliveryDays: '3–5 business days',
      carrier: 'Pan-India Express Courier',
      shiprocketEnabled: false,
    };
  }
}
