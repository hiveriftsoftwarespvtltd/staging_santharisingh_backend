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
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString } from 'class-validator';
import { CourierShipmentStatus, OrderStatus, ShipmentStatus, UserRole } from '@prisma/client';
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

class UpdateOrderStatusDto {
  @IsEnum(OrderStatus) status!: OrderStatus;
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
  ) {}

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
  @ApiOperation({ summary: 'Track an order by orderNumber and email' })
  async trackOrder(@Query('orderNumber') orderNumber: string, @Query('email') email: string) {
    const order = await this.prisma.order.findFirst({
      where: {
        orderNumber: (orderNumber || '').trim(),
        customerEmail: (email || '').trim().toLowerCase(),
      },
    });
    if (!order) throw new NotFoundException('No matching order found for those details.');
    return {
      ...order,
      trackingView: this.tracking.buildCustomerTrackingView(order),
    };
  }

  @Get('orders/:id')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Get order details by ID or orderNumber' })
  async getOrder(@Param('id') id: string) {
    const isObjectId = /^[a-f0-9]{24}$/i.test(id);
    const order = await this.prisma.order.findFirst({
      where: isObjectId ? { OR: [{ id }, { orderNumber: id }] } : { orderNumber: id },
      include: { payments: true },
    });
    if (!order) throw new NotFoundException('Order not found.');
    return order;
  }

  @Get('admin/orders')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List all store orders (Admin)' })
  listAdminOrders() {
    return this.prisma.order.findMany({
      include: { payments: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  @Patch('admin/orders/:id/status')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update order status (Admin)' })
  async updateStatus(
    @Param('id') id: string,
    @Body() dto: UpdateOrderStatusDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    const updated = await this.prisma.order.update({
      where: { id },
      data: { status: dto.status },
      include: { payments: true },
    });
    await this.audit.log({
      adminId: user.adminId,
      actorEmail: user.email,
      action: 'UPDATE_ORDER_STATUS',
      entityType: 'Order',
      entityId: id,
      details: { status: dto.status },
    });
    return updated;
  }

  @Patch('admin/orders/:id/shipment')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update shipment tracking details (Admin)' })
  async updateShipment(
    @Param('id') id: string,
    @Body() dto: UpdateShipmentDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Order not found.');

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
  @ApiOperation({ summary: 'Purge abandoned AWAITING_PAYMENT, PENDING, and CANCELLED test orders safely' })
  async purgeUnpaidOrders(@CurrentUser() user: AuthUserPayload) {
    const candidates = await this.prisma.order.findMany({
      where: {
        status: {
          in: [OrderStatus.AWAITING_PAYMENT, OrderStatus.PENDING, OrderStatus.CANCELLED],
        },
      },
      include: { payments: true },
    });

    const eligible = candidates.filter((o) => {
      const hasActiveShipment = (o.shipments || []).some(
        (s: any) =>
          s.awbNumber &&
          s.status !== CourierShipmentStatus.CANCELLED &&
          s.status !== CourierShipmentStatus.BOOKING_FAILED,
      );
      const hasCapturedPayment = (o.payments || []).some((p: any) => p.status === 'CAPTURED');
      return !hasActiveShipment && !hasCapturedPayment;
    });

    if (eligible.length === 0) {
      return { deletedOrders: 0, deletedPayments: 0 };
    }

    const ids = eligible.map((o) => o.id);
    const result = await this.prisma.$transaction(async (tx) => {
      for (const ord of eligible) {
        if (ord.status === OrderStatus.AWAITING_PAYMENT || ord.status === OrderStatus.PENDING) {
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
  @ApiOperation({ summary: 'Delete a test or unshipped order and its associated payment records safely' })
  async deleteOrder(@Param('id') id: string, @CurrentUser() user: AuthUserPayload) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { payments: true },
    });
    if (!order) throw new NotFoundException('Order not found.');

    const hasActiveAwb = (order.shipments || []).some(
      (s: any) =>
        s.awbNumber &&
        s.status !== CourierShipmentStatus.CANCELLED &&
        s.status !== CourierShipmentStatus.BOOKING_FAILED,
    );
    if (hasActiveAwb) {
      throw new BadRequestException(
        'Cannot delete an order that has an active Delhivery shipment. Cancel the AWB first.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      if (order.status === OrderStatus.AWAITING_PAYMENT || order.status === OrderStatus.PENDING) {
        for (const item of order.items || []) {
          await this.inventory.releaseReservedStockTx(
            tx,
            item.variantId,
            item.quantity,
            order.id,
            'ADMIN_DELETE_ORDER_RELEASE',
          );
        }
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
  @ApiOperation({ summary: 'Shiprocket integration disabled (manual dispatch used)' })
  async syncShiprocket(@Param('id') id: string) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Order not found.');
    return { synced: false, reason: 'SHIPROCKET_DISABLED' };
  }
}
