import { Module } from '@nestjs/common';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { InventoryModule } from '../inventory/inventory.module';
import { MagicCheckoutModule } from './magic/magic.module';

@Module({
  imports: [InventoryModule, MagicCheckoutModule],
  controllers: [PaymentsController],
  providers: [PaymentsService],
  exports: [PaymentsService, MagicCheckoutModule],
})
export class PaymentsModule {}
