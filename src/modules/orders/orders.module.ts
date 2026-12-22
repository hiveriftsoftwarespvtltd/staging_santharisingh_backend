import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { ShippingModule } from '../shipping/shipping.module';
import { OrdersController } from './orders.controller';

@Module({
  imports: [InventoryModule, ShippingModule],
  controllers: [OrdersController],
})
export class OrdersModule {}
