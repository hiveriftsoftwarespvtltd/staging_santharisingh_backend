import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { OrderStatus, ProductStatus, UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { AuthUserPayload, CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('Admin')
@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@ApiBearerAuth()
export class AdminController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('dashboard')
  @ApiOperation({ summary: 'Get Admin Dashboard overview metrics, recent orders, and audit logs' })
  async getDashboard(@CurrentUser() user: AuthUserPayload) {
    const [orders, totalCustomers, variants, pendingReviews, auditLogs, settings, adminRecord] =
      await Promise.all([
        this.prisma.order.findMany({
          orderBy: { createdAt: 'desc' },
          take: 25,
        }),
        this.prisma.user.count({
          where: {
            role: UserRole.CUSTOMER,
            OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }],
          },
        }),
        this.prisma.productVariant.findMany({
          where: {
            isActive: true,
            product: {
              status: ProductStatus.ACTIVE,
              OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }],
            },
          },
          select: { stockQuantity: true, reservedQuantity: true },
        }),
        this.prisma.review.count({ where: { status: 'PENDING' } }),
        this.prisma.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 25 }),
        this.prisma.adminSettings.findUnique({ where: { id: 'default' } }),
        this.prisma.user.findUnique({
          where: { id: user.sub },
          select: { fullName: true, email: true },
        }),
      ]);

    const availableStockUnits = variants.reduce(
      (acc, v) => acc + Math.max(0, v.stockQuantity - v.reservedQuantity),
      0,
    );

    const allConfirmedOrders = await this.prisma.order.findMany({
      where: {
        status: {
          in: [
            OrderStatus.PAID,
            OrderStatus.PROCESSING,
            OrderStatus.SHIPPED,
            OrderStatus.DELIVERED,
          ],
        },
      },
      select: { totalAmount: true },
    });

    const totalRevenue = Number(
      allConfirmedOrders.reduce((acc, o) => acc + Number(o.totalAmount), 0).toFixed(2),
    );

    return {
      storeName: settings?.storeName || 'Santhari Ayurveda',
      supportEmail: settings?.supportEmail || 'info@santharisingh.com',
      adminName: adminRecord?.fullName || 'Store Admin',
      kpis: {
        totalRevenue,
        confirmedOrdersCount: allConfirmedOrders.length,
        totalOrdersCount: orders.length,
        totalCustomers,
        availableStockUnits,
        pendingReviews,
      },
      recentOrders: orders,
      auditLogs,
    };
  }

  @Get('audit-logs')
  @ApiOperation({ summary: 'Get security audit trail of admin actions' })
  getAuditLogs() {
    return this.prisma.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
  }
}
