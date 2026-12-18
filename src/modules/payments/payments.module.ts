import { Module } from '@nestjs/common';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { InventoryModule } from '../inventory/inventory.module';
import { CcavenueModule } from './ccavenue/ccavenue.module';

@Module({
  imports: [InventoryModule, CcavenueModule],
  controllers: [PaymentsController],
  providers: [PaymentsService],
  exports: [PaymentsService, CcavenueModule],
})
export class PaymentsModule {}
