import { Module } from '@nestjs/common';
import { CouponsModule } from '../../coupons/coupons.module';
import { InventoryModule } from '../../inventory/inventory.module';
import { ShippingModule } from '../../shipping/shipping.module';
import { CcavenueConfigService } from './ccavenue.config';
import { CcavenueController } from './ccavenue.controller';
import { CcavenueService } from './ccavenue.service';

@Module({
  imports: [InventoryModule, CouponsModule, ShippingModule],
  controllers: [CcavenueController],
  providers: [CcavenueConfigService, CcavenueService],
  exports: [CcavenueConfigService, CcavenueService],
})
export class CcavenueModule {}
