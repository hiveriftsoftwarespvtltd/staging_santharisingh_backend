import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsOptional, IsString } from 'class-validator';
import {
  CourierShipmentStatus,
  FulfillmentStatus,
  OrderStatus,
  PaymentStatus,
  ShipmentStatus,
  UserRole,
} from '@prisma/client';
import { Response } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../common/guards/optional-jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { AuthUserPayload, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AuditService } from '../../common/services/audit.service';
import { InventoryService } from '../inventory/inventory.service';
import { ShippingService } from '../shipping/shipping.service';
import { TrackingService } from '../shipping/services/tracking.service';
import { OrderLifecycleService } from '../shipping/services/order-lifecycle.service';
import {
  deriveOrderLifecycleSnapshot,
  TERMINAL_ORDER_STATUSES,
} from '../shipping/services/order-lifecycle.helpers';
import { InvoiceService } from './invoice.service';

class UpdateOrderStatusDto {
  @IsEnum(OrderStatus) status!: OrderStatus;
}

class CancelOrderDto {
  @IsString() reason!: string;
  @IsOptional() @IsBoolean() initiateRefund?: boolean;
}

class UpdateShipmentDto {
  @IsOptional() @IsEnum(ShipmentStatus) status?: ShipmentStatus;
  @IsOptional() @IsString() carrier?: string;
  @IsOptional() @IsString() trackingNumber?: string;
  @IsOptional() @IsString() trackingUrl?: string;
}

@ApiTags('Orders')
@Controller()
export class OrdersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly inventory: InventoryService,
    private readonly shipping: ShippingService,
    private readonly tracking: TrackingService,
    private readonly lifecycle: OrderLifecycleService,
    private readonly invoices: InvoiceService,
  ) {}

  private matchesOrderFilterBucket(ord: any, bucket: string): boolean {
    const lifecycle = deriveOrderLifecycleSnapshot(ord, ord.shipments || []);
    const effFulfillment = lifecycle.fulfillmentStatus;
    const effStatus = lifecycle.orderStatus;
    const hasReturns = Array.isArray(ord.returnRequests) && ord.returnRequests.length > 0;

    switch (bucket) {
      case 'AWAITING_PAYMENT':
        return effStatus === OrderStatus.PENDING || effStatus === OrderStatus.AWAITING_PAYMENT;
      case 'CONFIRMED':
        return (
          effStatus === OrderStatus.PAID &&
          effFulfillment === FulfillmentStatus.UNFULFILLED
        );
      case 'PROCESSING':
        return (
          effStatus === OrderStatus.PROCESSING &&
          (effFulfillment === FulfillmentStatus.UNFULFILLED ||
            effFulfillment === FulfillmentStatus.PROCESSING)
        );
      case 'READY_TO_SHIP':
        return (
          (effStatus === OrderStatus.PAID || effStatus === OrderStatus.PROCESSING) &&
          (effFulfillment === FulfillmentStatus.PACKED ||
            effFulfillment === FulfillmentStatus.SHIPMENT_BOOKED ||
            effFulfillment === FulfillmentStatus.PICKUP_SCHEDULED)
        );
      case 'SHIPPED':
        return (
          effStatus === OrderStatus.SHIPPED ||
          (
            [
              FulfillmentStatus.SHIPPED,
              FulfillmentStatus.PARTIALLY_SHIPPED,
              FulfillmentStatus.IN_TRANSIT,
              FulfillmentStatus.OUT_FOR_DELIVERY,
              FulfillmentStatus.DELIVERY_EXCEPTION,
              FulfillmentStatus.RTO_INITIATED,
            ] as FulfillmentStatus[]
          ).includes(effFulfillment)
        );
      case 'DELIVERED':
        return effStatus === OrderStatus.DELIVERED || effFulfillment === FulfillmentStatus.DELIVERED;
      case 'CANCELLED':
        return effStatus === OrderStatus.CANCELLED || effStatus === OrderStatus.REFUNDED;
      case 'RETURNS':
        return hasReturns || effFulfillment === FulfillmentStatus.RETURNED;
      default:
        return true;
    }
  }

  private enrichOrderSummary(ord: any) {
    const lifecycle = deriveOrderLifecycleSnapshot(ord, ord.shipments || []);
    const capturedPayment = (ord.payments || []).find((p: any) => p.status === PaymentStatus.CAPTURED);
    const latestPayment = (ord.payments || [])[0] || null;
    const isTerminal = TERMINAL_ORDER_STATUSES.has(lifecycle.orderStatus);
    return {
      ...ord,
      effectiveOrderStatus: lifecycle.orderStatus,
      effectiveFulfillmentStatus: lifecycle.fulfillmentStatus,
      activeShipment: lifecycle.activeShipment,
      activeAwbNumber: lifecycle.activeShipment?.awbNumber || null,
      historicalShipmentsCount: (ord.shipments || []).length,
      cancelledShipmentsCount: (ord.shipments || []).filter(
        (s: any) => s.status === CourierShipmentStatus.CANCELLED,
      ).length,
      paymentStatus: capturedPayment ? 'PAID' : latestPayment?.status || 'PENDING',
      hasRemainingAllocatableQty: lifecycle.hasRemainingAllocatableQty,
      isTerminalLocked: isTerminal,
    };
  }

  @Get('orders')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List orders for authenticated customer' })
  async listMyOrders(@CurrentUser() user: AuthUserPayload) {
    const orders = await this.prisma.order.findMany({
      where: { OR: [{ userId: user.sub }, { customerEmail: user.email }] },
      include: { payments: true },
      orderBy: { createdAt: 'desc' },
    });
    return orders.map((o) => ({
      ...o,
      trackingView: this.tracking.buildCustomerTrackingView(o),
    }));
  }

  @Get('orders/track')
  @ApiOperation({ summary: 'Track an order by orderNumber and customer mobile number' })
  async trackOrder(
    @Query('orderNumber') orderNumber: string,
    @Query('phone') phone?: string,
    @Query('mobile') mobile?: string,
    @Query('email') email?: string,
  ) {
    const cleanOrderNo = (orderNumber || '').trim().toUpperCase();
    const rawPhone = (phone || mobile || '').trim();
    const cleanDigits = rawPhone.replace(/\D/g, '').slice(-10);

    if (!cleanOrderNo) {
      throw new BadRequestException('Order number is required.');
    }

    if (cleanDigits.length >= 10) {
      const order = await this.prisma.order.findFirst({
        where: { orderNumber: cleanOrderNo },
        include: { payments: true },
      });
      const orderPhoneDigits = String(order?.customerPhone || '')
        .replace(/\D/g, '')
        .slice(-10);
      if (!order || orderPhoneDigits !== cleanDigits) {
        throw new NotFoundException(
          'No matching order found for that order number and mobile number.',
        );
      }
      return {
        ...order,
        trackingView: this.tracking.buildCustomerTrackingView(order),
      };
    }

    if (email && email.trim()) {
      const order = await this.prisma.order.findFirst({
        where: {
          orderNumber: cleanOrderNo,
          customerEmail: email.trim().toLowerCase(),
        },
        include: { payments: true },
      });
      if (!order) throw new NotFoundException('No matching order found for those details.');
      return {
        ...order,
        trackingView: this.tracking.buildCustomerTrackingView(order),
      };
    }

    throw new BadRequestException('Please enter a valid 10-digit mobile number.');
  }

  @Get('orders/:id')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Get order details by ID or orderNumber' })
  async getOrder(@Param('id') id: string) {
    const isObjectId = /^[a-f0-9]{24}$/i.test(id);
    const order = await this.prisma.order.findFirst({
      where: isObjectId ? { OR: [{ id }, { orderNumber: id }] } : { orderNumber: id },
      include: { payments: { orderBy: { createdAt: 'desc' } } },
    });
    if (!order) throw new NotFoundException('Order not found.');
    return {
      ...this.enrichOrderSummary(order),
      trackingView: this.tracking.buildCustomerTrackingView(order),
    };
  }

  @Get('orders/:id/invoice')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Get customer/order invoice metadata (ownership or order token protected)' })
  async getCustomerInvoice(
    @Param('id') id: string,
    @Query('token') token: string | undefined,
    @CurrentUser() user?: AuthUserPayload,
  ) {
    const { order, invoice } = await this.invoices.getOrGenerateInvoice(id);
    this.invoices.verifyOrderAccess(order, token, user);
    return invoice;
  }

  @Get('orders/:id/invoice/pdf')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Download A4 Tax/Retail Invoice PDF (ownership or token protected)' })
  async downloadCustomerInvoicePdf(
    @Param('id') id: string,
    @Query('token') token: string | undefined,
    @CurrentUser() user: AuthUserPayload | undefined,
    @Res() res: Response,
  ) {
    const { order } = await this.invoices.getOrGenerateInvoice(id);
    this.invoices.verifyOrderAccess(order, token, user);
    const { filename, buffer } = await this.invoices.generateInvoicePdfBuffer(order.id);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length,
    });
    res.send(buffer);
  }

  @Get('admin/orders')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List store orders (Admin)' })
  async listAdminOrders() {
    const orders = await this.prisma.order.findMany({
      include: { payments: { orderBy: { createdAt: 'desc' } } },
      orderBy: { createdAt: 'desc' },
    });
    return orders.map((o) => this.enrichOrderSummary(o));
  }

  @Get('admin/orders/summary')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Server-side paginated Orders table with horizontal tab counts and date filters' })
  async listAdminOrdersPaginated(
    @Query('tab') tab?: string,
    @Query('search') search?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('page') page = '1',
    @Query('limit') limit = '20',
  ) {
    const allOrders = await this.prisma.order.findMany({
      include: { payments: { orderBy: { createdAt: 'desc' } } },
      orderBy: { createdAt: 'desc' },
    });

    const enriched = allOrders.map((o) => this.enrichOrderSummary(o));
    const buckets = [
      'AWAITING_PAYMENT',
      'CONFIRMED',
      'PROCESSING',
      'READY_TO_SHIP',
      'SHIPPED',
      'DELIVERED',
      'CANCELLED',
      'RETURNS',
    ];
    const counts: Record<string, number> = { ALL: enriched.length };
    for (const b of buckets) counts[b] = 0;
    for (const ord of enriched) {
      for (const b of buckets) {
        if (this.matchesOrderFilterBucket(ord, b)) counts[b]++;
      }
    }

    let filtered = enriched;
    if (tab && tab !== 'ALL') {
      filtered = filtered.filter((ord) => this.matchesOrderFilterBucket(ord, tab));
    }
    if (fromDate) {
      const fromMs = new Date(`${fromDate}T00:00:00.000Z`).getTime();
      if (!Number.isNaN(fromMs)) {
        filtered = filtered.filter((ord) => new Date(ord.createdAt).getTime() >= fromMs);
      }
    }
    if (toDate) {
      const toMs = new Date(`${toDate}T23:59:59.999Z`).getTime();
      if (!Number.isNaN(toMs)) {
        filtered = filtered.filter((ord) => new Date(ord.createdAt).getTime() <= toMs);
      }
    }
    if (search?.trim()) {
      const q = search.trim().toLowerCase();
      filtered = filtered.filter((ord) =>
        `${ord.orderNumber} ${ord.customerName} ${ord.customerEmail} ${ord.customerPhone || ''} ${
          ord.activeAwbNumber || ''
        }`
          .toLowerCase()
          .includes(q),
      );
    }

    const pageNum = Math.max(1, Number(page || 1));
    const limitNum = Math.min(100, Math.max(1, Number(limit || 20)));
    const start = (pageNum - 1) * limitNum;

    return {
      total: filtered.length,
      page: pageNum,
      limit: limitNum,
      counts,
      items: filtered.slice(start, start + limitNum),
    };
  }

  @Post('admin/orders/:id/start-processing')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Transition verified paid order to Processing' })
  startProcessing(@Param('id') id: string, @CurrentUser() user: AuthUserPayload) {
    return this.lifecycle.startProcessing(id, user);
  }

  @Post('admin/orders/:id/pack')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Mark paid/processing order as Packed (Ready to Ship)' })
  packOrder(@Param('id') id: string, @CurrentUser() user: AuthUserPayload) {
    return this.lifecycle.markPacked(id, user);
  }

  @Post('admin/orders/:id/cancel')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Cancel complete order after checking & cancelling active courier shipments' })
  cancelOrder(
    @Param('id') id: string,
    @Body() dto: CancelOrderDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.lifecycle.cancelOrder(id, dto, user);
  }

  @Get('admin/orders/:id/invoice')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get or generate immutable order invoice snapshot (Admin)' })
  async getAdminInvoice(@Param('id') id: string) {
    const { invoice } = await this.invoices.getOrGenerateInvoice(id);
    return invoice;
  }

  @Get('admin/orders/:id/invoice/pdf')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Download A4 Tax/Retail Invoice PDF (Admin)' })
  async downloadAdminInvoicePdf(@Param('id') id: string, @Res() res: Response) {
    const { filename, buffer } = await this.invoices.generateInvoicePdfBuffer(id);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length,
    });
    res.send(buffer);
  }

  @Patch('admin/orders/:id/status')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Restricted legacy order status endpoint (blocks terminal overrides and unvalidated transitions)' })
  updateStatus(
    @Param('id') id: string,
    @Body() dto: UpdateOrderStatusDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.lifecycle.handleRestrictedLegacyStatusUpdate(id, dto.status, user);
  }

  @Patch('admin/orders/:id/shipment')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update manual fallback shipment tracking (blocked when Delhivery shipment active or order terminal)' })
  async updateShipment(
    @Param('id') id: string,
    @Body() dto: UpdateShipmentDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Order not found.');

    if (TERMINAL_ORDER_STATUSES.has(order.status)) {
      throw new BadRequestException(
        `Order ${order.orderNumber} is locked in terminal status ${order.status}. Manual shipment edits are disabled.`,
      );
    }

    const hasActiveCourier = (order.shipments || []).some(
      (s: any) =>
        s.shipmentType === 'FORWARD' &&
        s.status !== CourierShipmentStatus.CANCELLED &&
        s.status !== CourierShipmentStatus.BOOKING_FAILED,
    );
    if (hasActiveCourier) {
      throw new BadRequestException(
        'Courier-managed Delhivery shipment is active. Provider tracking states cannot be manually overwritten.',
      );
    }

    const current = order.shipment || {
      carrier: 'Pan-India Express Courier',
      region: order.region,
      estimatedDeliveryDays: '3–5 business days',
      status: ShipmentStatus.PENDING,
    };

    const nextShipment = {
      ...current,
      ...dto,
      ...(dto.status === ShipmentStatus.DISPATCHED ? { shippedAt: new Date() } : {}),
      ...(dto.status === ShipmentStatus.DELIVERED ? { deliveredAt: new Date() } : {}),
    };

    const updatedOrder = await this.prisma.order.update({
      where: { id },
      data: { shipment: { set: nextShipment } },
    });
    await this.audit.log({
      adminId: user.adminId,
      actorEmail: user.email,
      action: 'UPDATE_SHIPMENT',
      entityType: 'Shipment',
      entityId: id,
      details: dto as any,
    });
    return updatedOrder.shipment;
  }

  @Post('admin/orders/purge-unpaid')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Purge abandoned AWAITING_PAYMENT & PENDING unpaid drafts safely' })
  async purgeUnpaidOrders(@CurrentUser() user: AuthUserPayload) {
    const candidates = await this.prisma.order.findMany({
      where: {
        status: {
          in: [OrderStatus.AWAITING_PAYMENT, OrderStatus.PENDING],
        },
      },
      include: { payments: true },
    });

    const eligible = candidates.filter((o) => {
      const hasAnyShipment = (o.shipments || []).length > 0;
      const hasCapturedPayment = (o.payments || []).some((p: any) => p.status === 'CAPTURED');
      return !hasAnyShipment && !hasCapturedPayment;
    });

    if (eligible.length === 0) {
      return { deletedOrders: 0, deletedPayments: 0 };
    }

    const ids = eligible.map((o) => o.id);
    const result = await this.prisma.$transaction(async (tx) => {
      for (const ord of eligible) {
        for (const item of ord.items || []) {
          await this.inventory.releaseReservedStockTx(
            tx,
            item.variantId,
            item.quantity,
            ord.id,
            'ADMIN_PURGE_UNPAID_ORDER',
          );
        }
      }
      const deletedPayments = await tx.payment.deleteMany({ where: { orderId: { in: ids } } });
      const deletedOrders = await tx.order.deleteMany({ where: { id: { in: ids } } });
      return {
        deletedOrders: deletedOrders.count,
        deletedPayments: deletedPayments.count,
      };
    });

    await this.audit.log({
      adminId: user.adminId,
      actorEmail: user.email,
      action: 'PURGE_UNPAID_ORDERS',
      entityType: 'Order',
      details: result,
    });

    return result;
  }

  @Delete('admin/orders/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete only unpaid draft test orders (paid/cancelled/fulfilled financial records are preserved)' })
  async deleteOrder(@Param('id') id: string, @CurrentUser() user: AuthUserPayload) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { payments: true },
    });
    if (!order) throw new NotFoundException('Order not found.');

    const hasCapturedOrRefunded = (order.payments || []).some(
      (p: any) => p.status === PaymentStatus.CAPTURED || p.status === PaymentStatus.REFUNDED,
    );
    if (
      hasCapturedOrRefunded ||
      (order.status !== OrderStatus.PENDING && order.status !== OrderStatus.AWAITING_PAYMENT)
    ) {
      throw new BadRequestException(
        'Paid, cancelled, or fulfilled order records cannot be permanently deleted. Use Cancel Order / Credit Note workflows instead.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      for (const item of order.items || []) {
        await this.inventory.releaseReservedStockTx(
          tx,
          item.variantId,
          item.quantity,
          order.id,
          'ADMIN_DELETE_ORDER_RELEASE',
        );
      }
      await tx.payment.deleteMany({ where: { orderId: order.id } });
      await tx.order.delete({ where: { id: order.id } });
    });

    await this.audit.log({
      adminId: user.adminId,
      actorEmail: user.email,
      action: 'DELETE_ORDER',
      entityType: 'Order',
      entityId: order.id,
      details: { orderNumber: order.orderNumber, status: order.status, totalAmount: order.totalAmount },
    });

    return { deleted: true, orderNumber: order.orderNumber };
  }

  @Post('admin/orders/:id/shiprocket')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Shiprocket integration disabled (Delhivery B2C used)' })
  async syncShiprocket(@Param('id') id: string) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Order not found.');
    return { synced: false, reason: 'SHIPROCKET_DISABLED' };
  }
}
