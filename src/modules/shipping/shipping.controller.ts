import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ShippingRegion } from '@prisma/client';
import { ShippingService } from './shipping.service';

@ApiTags('Shipping')
@Controller('shipping')
export class ShippingController {
  constructor(private readonly shippingService: ShippingService) {}

  @Get('estimate')
  @ApiOperation({ summary: 'Estimate shipping cost and delivery window (Shiprocket-integrated)' })
  @ApiQuery({ name: 'region', enum: ShippingRegion, required: false })
  @ApiQuery({ name: 'subtotal', required: false })
  @ApiQuery({ name: 'postalCode', required: false })
  estimate(
    @Query('region') region: ShippingRegion = ShippingRegion.PAN_INDIA,
    @Query('subtotal') subtotalStr = '490',
    @Query('postalCode') postalCode?: string,
  ) {
    const subtotal = Math.max(0, Number(subtotalStr) || 0);
    return this.shippingService.calculateShipping(region, subtotal, postalCode);
  }
}
