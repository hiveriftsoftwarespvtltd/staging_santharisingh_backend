import { Body, Controller, Get, NotFoundException, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { AuthUserPayload, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import {
  BookShipmentDto,
  BulkBookShipmentsDto,
  BulkLabelsDto,
  CancelShipmentDto,
  CreatePickupDto,
  CreateWarehouseDto,
  EditShipmentDto,
  EstimateRatesDto,
  NdrActionDto,
  ReceiveRtoDto,
  ReturnDecisionDto,
  ReturnQcDto,
  UpdateShippingSettingsDto,
  UpdateWarehouseDto,
} from './dto/shipping.dto';
import { DelhiveryClient } from './providers/delhivery/delhivery.client';
import { ShippingRepository } from './repositories/shipping.repository';
import { LabelsService } from './services/labels.service';
import { NdrService } from './services/ndr.service';
import { PickupsService } from './services/pickups.service';
import { RatesService } from './services/rates.service';
import { ReturnsService } from './services/returns.service';
import { RtoService } from './services/rto.service';
import { ShipmentsService } from './services/shipments.service';
import { TrackingService } from './services/tracking.service';
import { WarehousesService } from './services/warehouses.service';
import { OrderLifecycleService } from './services/order-lifecycle.service';
import { ShippingJobsScheduler } from './services/jobs.scheduler';

@ApiTags('Admin Shipping & Delhivery Logistics')
@Controller('admin/shipping')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@ApiBearerAuth()
export class ShippingAdminController {
  constructor(
    private readonly repo: ShippingRepository,
    private readonly delhivery: DelhiveryClient,
    private readonly shipments: ShipmentsService,
    private readonly labels: LabelsService,
    private readonly warehouses: WarehousesService,
    private readonly pickups: PickupsService,
    private readonly tracking: TrackingService,
    private readonly ndr: NdrService,
    private readonly rto: RtoService,
    private readonly returns: ReturnsService,
    private readonly rates: RatesService,
    private readonly lifecycle: OrderLifecycleService,
    private readonly jobs: ShippingJobsScheduler,
  ) {}

  @Get('dashboard')
  @ApiOperation({ summary: 'Get database-backed Shipping Overview KPIs & trends' })
  dashboard() {
    return this.shipments.getOverviewMetrics();
  }

  @Get('shipments')
  @ApiOperation({ summary: 'List paginated Delhivery shipments with search, date filters, and human-friendly bucket counts' })
  listShipments(
    @Query('status') status?: string,
    @Query('tab') tab?: string,
    @Query('shipmentType') shipmentType?: string,
    @Query('search') search?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.shipments.listShipments({
      status,
      tab,
      shipmentType,
      search,
      warehouseId,
      fromDate,
      toDate,
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 25,
    });
  }

  @Post('orders/:orderId/pack')
  @ApiOperation({ summary: 'Mark prepaid domestic order packing as completed' })
  markOrderPacked(@Param('orderId') orderId: string, @CurrentUser() user: AuthUserPayload) {
    return this.lifecycle.markPacked(orderId, user);
  }

  @Post('orders/:orderId/start-processing')
  @ApiOperation({ summary: 'Move confirmed prepaid order into Processing stage' })
  startProcessing(@Param('orderId') orderId: string, @CurrentUser() user: AuthUserPayload) {
    return this.lifecycle.startProcessing(orderId, user);
  }

  @Post('shipments')
  @ApiOperation({ summary: 'Manually manifest a forward Prepaid Delhivery shipment' })
  bookShipment(@Body() dto: BookShipmentDto, @CurrentUser() user: AuthUserPayload) {
    return this.shipments.bookForwardShipment(dto, user);
  }

  @Post('shipments/bulk')
  @ApiOperation({ summary: 'Bulk book multiple eligible orders with partial-success isolation' })
  bulkBook(@Body() dto: BulkBookShipmentsDto, @CurrentUser() user: AuthUserPayload) {
    return this.shipments.bookBulkShipments(dto, user);
  }

  @Get('shipments/:id')
  @ApiOperation({ summary: 'Get detailed shipment, packages, tracking events, costs, and NDR/RTO info' })
  async getShipment(@Param('id') id: string) {
    const found = await this.repo.findShipmentGlobally(id);
    if (!found) throw new NotFoundException('Shipment not found.');
    return { ...found.shipment, orderNumber: found.order.orderNumber, orderId: found.order.id };
  }

  @Patch('shipments/:id')
  @ApiOperation({ summary: 'Edit eligible shipment details prior to pickup cutoff' })
  editShipment(
    @Param('id') id: string,
    @Body() dto: EditShipmentDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.shipments.editShipment(id, dto, user);
  }

  @Post('shipments/:id/cancel')
  @ApiOperation({ summary: 'Cancel manifested shipment on Delhivery after lifecycle validation' })
  cancelShipment(
    @Param('id') id: string,
    @Body() dto: CancelShipmentDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.shipments.cancelShipment(id, dto.reason || 'Cancelled by Admin', user);
  }

  @Post('shipments/:id/reconcile')
  @ApiOperation({ summary: 'Reconcile BOOKING_UNKNOWN shipment against Delhivery before retry' })
  reconcileShipment(@Param('id') id: string, @CurrentUser() user: AuthUserPayload) {
    return this.shipments.reconcileUnknownShipment(id, user);
  }

  @Get('shipments/:id/label')
  @ApiOperation({ summary: 'Fetch or regenerate official Delhivery shipping label / packing slip' })
  getLabel(@Param('id') id: string, @Query('refresh') refresh?: string) {
    return this.labels.getShipmentLabel(id, refresh === 'true');
  }

  @Post('labels/bulk')
  @ApiOperation({ summary: 'Fetch shipping labels for bulk print / export' })
  bulkLabels(@Body() dto: BulkLabelsDto) {
    return this.labels.getBulkLabels(dto.shipmentIds);
  }

  @Get('shipments/:id/tracking')
  @ApiOperation({ summary: 'Get shipment tracking event history' })
  async getShipmentTracking(@Param('id') id: string) {
    const found = await this.repo.findShipmentGlobally(id);
    if (!found) throw new NotFoundException('Shipment not found.');
    return {
      shipmentId: found.shipment.id,
      awbNumber: found.shipment.awbNumber,
      status: found.shipment.status,
      rawProviderStatus: found.shipment.rawProviderStatus,
      events: found.shipment.trackingEvents || [],
    };
  }

  @Post('shipments/:id/sync')
  @ApiOperation({ summary: 'Manually synchronize tracking for a single AWB with Delhivery' })
  syncOne(@Param('id') id: string) {
    return this.tracking.syncSingleShipment(id);
  }

  @Post('sync-active')
  @ApiOperation({ summary: 'Synchronize batch tracking for all unresolved active AWBs' })
  syncActive() {
    return this.tracking.syncActiveShipmentsBatch(50);
  }

  @Get('warehouses')
  @ApiOperation({ summary: 'List pickup & return warehouses with configuration verification state' })
  listWarehouses() {
    return this.warehouses.listWarehouses();
  }

  @Post('warehouses')
  @ApiOperation({ summary: 'Create pickup/return warehouse locally or register with Delhivery' })
  createWarehouse(@Body() dto: CreateWarehouseDto, @CurrentUser() user: AuthUserPayload) {
    return this.warehouses.createWarehouse(dto, user);
  }

  @Patch('warehouses/:id')
  @ApiOperation({ summary: 'Update warehouse details, defaults, or sync edits to Delhivery' })
  updateWarehouse(
    @Param('id') id: string,
    @Body() dto: UpdateWarehouseDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.warehouses.updateWarehouse(id, dto, user);
  }

  @Get('pickups')
  @ApiOperation({ summary: 'List warehouse pickup requests' })
  listPickups() {
    return this.pickups.listPickups();
  }

  @Get('pickup-slots')
  @ApiOperation({ summary: 'Get configured warehouse pickup request windows in Asia/Kolkata' })
  getPickupSlots(
    @Query('warehouseId') warehouseId?: string,
    @Query('date') date?: string,
  ) {
    return this.pickups.getPickupSlots(warehouseId, date);
  }

  @Post('pickups')
  @ApiOperation({ summary: 'Create consolidated warehouse-level pickup request' })
  createPickup(@Body() dto: CreatePickupDto, @CurrentUser() user: AuthUserPayload) {
    return this.pickups.createConsolidatedPickup(dto, user);
  }

  @Get('ndr')
  @ApiOperation({ summary: 'List NDR cases & delivery exception action history' })
  listNdr(@Query('status') status?: string) {
    return this.ndr.listNdrCases(status);
  }

  @Post('ndr/:id/action')
  @ApiOperation({ summary: 'Submit eligible NDR resolution action or internal remarks' })
  submitNdrAction(
    @Param('id') id: string,
    @Body() dto: NdrActionDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.ndr.handleNdrAction(id, dto, user);
  }

  @Get('rto')
  @ApiOperation({ summary: 'List Return-to-Origin shipments & inspection state' })
  listRto() {
    return this.rto.listRtoRecords();
  }

  @Post('rto/:id/receive')
  @ApiOperation({ summary: 'Confirm physical RTO receipt, QC, guarded restock, and prepaid refund' })
  receiveRto(
    @Param('id') shipmentId: string,
    @Body() dto: ReceiveRtoDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.rto.receiveAndInspectRto(shipmentId, dto, user);
  }

  @Get('returns')
  @ApiOperation({ summary: 'List customer return and exchange requests' })
  listReturns(@Query('status') status?: string) {
    return this.returns.listReturnRequests(status);
  }

  @Post('returns/:id/approve')
  approveReturn(
    @Param('id') id: string,
    @Body() dto: ReturnDecisionDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.returns.decideReturn(id, true, dto.note, user);
  }

  @Post('returns/:id/reject')
  rejectReturn(
    @Param('id') id: string,
    @Body() dto: ReturnDecisionDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.returns.decideReturn(id, false, dto.note, user);
  }

  @Post('returns/:id/book')
  bookReturn(@Param('id') id: string, @CurrentUser() user: AuthUserPayload) {
    return this.returns.bookReversePickup(id, user);
  }

  @Post('returns/:id/receive')
  receiveReturn(@Param('id') id: string, @CurrentUser() user: AuthUserPayload) {
    return this.returns.receiveAtWarehouse(id, user);
  }

  @Post('returns/:id/qc')
  qcReturn(
    @Param('id') id: string,
    @Body() dto: ReturnQcDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.returns.completeQcAndResolve(id, dto, user);
  }

  @Get('expenses')
  @ApiOperation({ summary: 'Get forward/RTO/reverse shipping cost & variance ledger' })
  expenses(@Query('costType') costType?: string) {
    return this.rates.getExpensesLedger({ costType });
  }

  @Post('rates/estimate')
  @ApiOperation({ summary: 'Calculate volumetric weight and Delhivery estimated freight cost' })
  estimateRates(@Body() dto: EstimateRatesDto) {
    return this.rates.estimateCourierCost(dto);
  }

  @Get('reports')
  @ApiOperation({ summary: 'Get operational courier, expense, NDR, and RTO report summary' })
  async reports() {
    const [overview, expenses, rtoList, ndrList, returnList] = await Promise.all([
      this.shipments.getOverviewMetrics(),
      this.rates.getExpensesLedger({ limit: 500 }),
      this.rto.listRtoRecords(),
      this.ndr.listNdrCases(),
      this.returns.listReturnRequests(),
    ]);
    return {
      generatedAt: new Date(),
      kpis: overview.kpis,
      stateDistribution: overview.stateDistribution,
      expenseSummary: expenses.summary,
      rtoCount: rtoList.length,
      ndrCount: ndrList.length,
      returnsCount: returnList.length,
    };
  }

  @Get('settings')
  @ApiOperation({ summary: 'Get Delhivery shipping configuration & redacted credential status' })
  async getSettings() {
    const [settings, warehouses] = await Promise.all([
      this.repo.getShippingSettings(),
      this.repo.listWarehouses(),
    ]);
    const defaultWh =
      warehouses.find((w: any) => w.id === settings?.defaultPickupWarehouseId) || warehouses[0];
    return {
      settings,
      capabilities: this.delhivery.getCapabilities(),
      tokenConfigured: this.delhivery.hasApiToken,
      environment: this.delhivery.environment,
      blockers: this.delhivery.getConfigurationBlockers(defaultWh),
    };
  }

  @Patch('settings')
  @ApiOperation({ summary: 'Update Delhivery shipping rules and operational toggles (Prepaid & Domestic forced)' })
  updateSettings(@Body() dto: UpdateShippingSettingsDto) {
    return this.repo.updateShippingSettings(dto);
  }

  @Get('jobs')
  listJobs() {
    return this.repo.listJobs(100);
  }

  @Post('jobs/:id/retry')
  retryJob(@Param('id') id: string) {
    return this.jobs.retryJob(id);
  }

  @Get('webhook-logs')
  listWebhookLogs() {
    return this.repo.listWebhookLogs(100);
  }

  @Get('api-logs')
  listApiLogs() {
    return this.repo.listApiLogs(100);
  }

  @Get('health')
  async health() {
    const [probe, settings, warehouses, jobs] = await Promise.all([
      this.delhivery.healthCheck(),
      this.repo.getShippingSettings(),
      this.repo.listWarehouses(),
      this.repo.listJobs(100),
    ]);
    const defaultWh =
      warehouses.find((w: any) => w.id === settings?.defaultPickupWarehouseId) || warehouses[0];
    return {
      ...probe,
      capabilities: this.delhivery.getCapabilities(),
      blockers: this.delhivery.getConfigurationBlockers(defaultWh),
      lastSuccessfulApiAt: settings?.lastSuccessfulApiAt || null,
      lastTrackingSyncAt: settings?.lastTrackingSyncAt || null,
      lastWebhookReceivedAt: settings?.lastWebhookReceivedAt || null,
      pendingJobs: jobs.filter((j: any) => j.status === 'PENDING' || j.status === 'RUNNING').length,
      failedJobs: jobs.filter((j: any) => j.status === 'FAILED' || j.status === 'DEAD_LETTER').length,
    };
  }
}
