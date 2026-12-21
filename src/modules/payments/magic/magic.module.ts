import { Module } from '@nestjs/common';
import { CouponsModule } from '../../coupons/coupons.module';
import { InventoryModule } from '../../inventory/inventory.module';
import { ShippingModule } from '../../shipping/shipping.module';
import { MagicCheckoutController } from './magic.controller';
import { MagicCheckoutService } from './magic.service';

@Module({
  imports: [InventoryModule, CouponsModule, ShippingModule],
  controllers: [MagicCheckoutController],
  providers: [MagicCheckoutService],
  exports: [MagicCheckoutService],
})
export class MagicCheckoutModule {}
