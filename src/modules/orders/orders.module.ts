import { Module } from '@nestjs/common';
import { ShippingModule } from '../shipping/shipping.module';
import { OrdersController } from './orders.controller';

@Module({
  imports: [ShippingModule],
  controllers: [OrdersController],
})
export class OrdersModule {}
