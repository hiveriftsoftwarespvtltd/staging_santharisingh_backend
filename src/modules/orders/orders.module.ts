import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { ShippingModule } from '../shipping/shipping.module';
import { InvoiceService } from './invoice.service';
import { OrdersController } from './orders.controller';

@Module({
  imports: [InventoryModule, ShippingModule],
  controllers: [OrdersController],
  providers: [InvoiceService],
  exports: [InvoiceService],
})
export class OrdersModule {}
