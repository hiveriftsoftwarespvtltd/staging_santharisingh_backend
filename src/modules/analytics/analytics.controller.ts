import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { OrderStatus, ProductStatus, UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';

@ApiTags('Analytics')
@Controller('admin/analytics')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@ApiBearerAuth()
export class AnalyticsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({ summary: 'Get dynamic sales, payment, region, and inventory analytics (Admin)' })
  async getAnalytics() {
    const [orders, variants, reviewAgg, subscriberCount] = await Promise.all([
      this.prisma.order.findMany({
        select: {
          status: true,
          totalAmount: true,
          region: true,
          paymentMethod: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.productVariant.findMany({
        where: {
          isActive: true,
          product: {
            status: ProductStatus.ACTIVE,
            OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }],
          },
        },
        select: {
          id: true,
          title: true,
          sku: true,
          price: true,
          stockQuantity: true,
          reservedQuantity: true,
          lowStockThreshold: true,
        },
        orderBy: { sortOrder: 'asc' },
      }),
      this.prisma.review.aggregate({
        where: { status: 'APPROVED' },
        _avg: { rating: true },
        _count: { id: true },
      }),
      this.prisma.newsletterSubscriber.count({ where: { isActive: true } }),
    ]);

    const revenueOrders = orders.filter(
      (o) =>
        o.status !== OrderStatus.CANCELLED &&
        o.status !== OrderStatus.REFUNDED &&
        o.status !== OrderStatus.AWAITING_PAYMENT,
    );

    const totalRevenue = Number(
      revenueOrders.reduce((acc, o) => acc + Number(o.totalAmount), 0).toFixed(2),
    );

    const byStatus: Record<string, { count: number; revenue: number }> = {};
    const byPayment: Record<string, { count: number; revenue: number }> = {};
    const byRegion: Record<string, { count: number; revenue: number }> = {};

    for (const o of orders) {
      const amt = Number(o.totalAmount);
      if (!byStatus[o.status]) byStatus[o.status] = { count: 0, revenue: 0 };
      byStatus[o.status].count += 1;
      byStatus[o.status].revenue = Number((byStatus[o.status].revenue + amt).toFixed(2));

      const pm = o.paymentMethod || 'UNKNOWN';
      if (!byPayment[pm]) byPayment[pm] = { count: 0, revenue: 0 };
      byPayment[pm].count += 1;
      byPayment[pm].revenue = Number((byPayment[pm].revenue + amt).toFixed(2));

      const rg = o.region || 'PAN_INDIA';
      if (!byRegion[rg]) byRegion[rg] = { count: 0, revenue: 0 };
      byRegion[rg].count += 1;
      byRegion[rg].revenue = Number((byRegion[rg].revenue + amt).toFixed(2));
    }

    const ordersByStatus: Record<string, number> = {};
    for (const [k, v] of Object.entries(byStatus)) ordersByStatus[k] = v.count;

    const variantStockList = variants.map((v) => {
      const available = Math.max(0, v.stockQuantity - v.reservedQuantity);
      return {
        variantId: v.id,
        title: v.title,
        sku: v.sku,
        price: Number(v.price),
        stockQuantity: v.stockQuantity,
        reservedQuantity: v.reservedQuantity,
        availableStock: available,
        lowStockThreshold: v.lowStockThreshold,
        stockValue: Number((available * Number(v.price)).toFixed(2)),
        health: available <= v.lowStockThreshold ? 'LOW_STOCK' : 'HEALTHY',
      };
    });

    return {
      totalOrders: orders.length,
      confirmedOrders: revenueOrders.length,
      totalRevenue,
      averageOrderValue:
        revenueOrders.length > 0 ? Number((totalRevenue / revenueOrders.length).toFixed(2)) : 0,
      ordersByStatus,
      ordersByStatusList: Object.entries(byStatus).map(([status, info]) => ({
        status,
        count: info.count,
        revenue: info.revenue,
        sharePct: orders.length > 0 ? Math.round((info.count / orders.length) * 100) : 0,
      })),
      paymentBreakdown: Object.entries(byPayment).map(([method, info]) => ({
        method,
        count: info.count,
        revenue: info.revenue,
      })),
      regionBreakdown: Object.entries(byRegion).map(([region, info]) => ({
        region,
        count: info.count,
        revenue: info.revenue,
      })),
      variantStockList,
      lowStockVariants: variantStockList.filter((v) => v.health === 'LOW_STOCK'),
      averageRating: Number((reviewAgg._avg.rating ?? 4.8).toFixed(2)),
      approvedReviews: reviewAgg._count.id,
      newsletterSubscribers: subscriberCount,
    };
  }
}
