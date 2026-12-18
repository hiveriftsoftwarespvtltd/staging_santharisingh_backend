import { Controller, Get, Header, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { validateEnv } from './config/env.validation';
import { PrismaModule } from './prisma/prisma.module';
import { CommonModule } from './common/common.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { CategoriesModule } from './modules/categories/categories.module';
import { ProductsModule } from './modules/products/products.module';
import { ProductContentModule } from './modules/product-content/product-content.module';
import { ProductImagesModule } from './modules/product-images/product-images.module';
import { FaqModule } from './modules/faq/faq.module';
import { ReviewsModule } from './modules/reviews/reviews.module';
import { NewsletterModule } from './modules/newsletter/newsletter.module';
import { CouponsModule } from './modules/coupons/coupons.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { ShippingModule } from './modules/shipping/shipping.module';
import { CartModule } from './modules/cart/cart.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { CheckoutModule } from './modules/checkout/checkout.module';
import { OrdersModule } from './modules/orders/orders.module';
import { UploadsModule } from './modules/uploads/uploads.module';
import { SettingsModule } from './modules/settings/settings.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { AdminModule } from './modules/admin/admin.module';

@Controller()
class HealthController {
  @Get('health')
  health() {
    return { status: 'ok', service: 'himalibuti-brahmi-api', timestamp: new Date().toISOString() };
  }

  @Get('seo/sitemap.xml')
  @Header('Content-Type', 'application/xml')
  sitemap() {
    const origins = (process.env.FRONTEND_URL || 'http://localhost:5173')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean);
    const base = origins.find((u) => u.startsWith('https://')) || origins[0] || 'http://localhost:5173';
    return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${base}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>
  <url><loc>${base}/products/himalibuti-brahmi-capsules</loc><changefreq>daily</changefreq><priority>1.0</priority></url>
  <url><loc>${base}/track-order</loc><changefreq>weekly</changefreq><priority>0.6</priority></url>
  <url><loc>${base}/policies/shipping-policy</loc><changefreq>monthly</changefreq><priority>0.4</priority></url>
  <url><loc>${base}/policies/refund-policy</loc><changefreq>monthly</changefreq><priority>0.4</priority></url>
  <url><loc>${base}/policies/privacy-policy</loc><changefreq>monthly</changefreq><priority>0.4</priority></url>
  <url><loc>${base}/policies/terms-of-service</loc><changefreq>monthly</changefreq><priority>0.4</priority></url>
</urlset>`;
  }
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
    ThrottlerModule.forRoot([
      {
        ttl: 60000,
        limit: 120,
      },
    ]),
    PrismaModule,
    CommonModule,
    AuthModule,
    UsersModule,
    CategoriesModule,
    ProductsModule,
    ProductContentModule,
    ProductImagesModule,
    FaqModule,
    ReviewsModule,
    NewsletterModule,
    CouponsModule,
    InventoryModule,
    ShippingModule,
    CartModule,
    PaymentsModule,
    CheckoutModule,
    OrdersModule,
    UploadsModule,
    SettingsModule,
    AnalyticsModule,
    AdminModule,
  ],
  controllers: [HealthController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
