import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { DelhiveryClient } from './providers/delhivery/delhivery.client';
import { ShippingRepository } from './repositories/shipping.repository';
import { ShippingJobsScheduler } from './services/jobs.scheduler';
import { LabelsService } from './services/labels.service';
import { NdrService } from './services/ndr.service';
import { PickupsService } from './services/pickups.service';
import { RatesService } from './services/rates.service';
import { ReturnsService } from './services/returns.service';
import { RtoService } from './services/rto.service';
import { OrderLifecycleService } from './services/order-lifecycle.service';
import { ServiceabilityService } from './services/serviceability.service';
import { ShipmentsService } from './services/shipments.service';
import { TrackingService } from './services/tracking.service';
import { WarehousesService } from './services/warehouses.service';
import { WebhooksService } from './services/webhooks.service';
import { ShippingAdminController } from './shipping-admin.controller';
import { ShippingController } from './shipping.controller';
import { ShippingService } from './shipping.service';
import { ShippingWebhooksController } from './shipping-webhooks.controller';

@Module({
  imports: [InventoryModule],
  controllers: [ShippingController, ShippingAdminController, ShippingWebhooksController],
  providers: [
    ShippingRepository,
    DelhiveryClient,
    ServiceabilityService,
    RatesService,
    WarehousesService,
    LabelsService,
    ShipmentsService,
    PickupsService,
    TrackingService,
    WebhooksService,
    NdrService,
    RtoService,
    ReturnsService,
    OrderLifecycleService,
    ShippingJobsScheduler,
    ShippingService,
  ],
  exports: [
    ShippingService,
    ShippingRepository,
    DelhiveryClient,
    ServiceabilityService,
    RatesService,
    ShipmentsService,
    TrackingService,
    OrderLifecycleService,
    ShippingJobsScheduler,
  ],
})
export class ShippingModule {}
