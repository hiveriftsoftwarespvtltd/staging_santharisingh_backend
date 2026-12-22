import { Injectable } from '@nestjs/common';
import { ShippingRegion } from '@prisma/client';
import { RatesService } from './services/rates.service';

@Injectable()
export class ShippingService {
  constructor(private readonly rates: RatesService) {}

  async calculateShipping(
    region: ShippingRegion,
    subtotalAfterDiscount: number,
    postalCode?: string,
    weightGrams?: number,
  ) {
    return this.rates.calculateCustomerShipping({
      region,
      subtotalAfterDiscount,
      postalCode,
      weightGrams,
    });
  }
}
