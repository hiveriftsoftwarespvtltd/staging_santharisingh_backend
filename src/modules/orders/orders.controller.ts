import { Body, Controller, Get, NotFoundException, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString } from 'class-validator';
import { OrderStatus, ShipmentStatus, UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../common/guards/optional-jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { AuthUserPayload, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AuditService } from '../../common/services/audit.service';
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
      data: { shipment: nextShipment },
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
