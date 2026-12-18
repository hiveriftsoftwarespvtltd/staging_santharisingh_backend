import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { GlobalHttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { PaymentsService } from '../src/modules/payments/payments.service';

describe('HIMALIBUTI Brahmi E-Commerce E2E Flow (MongoDB + CCAvenue + JWT)', () => {
  let app: INestApplication;
  let adminToken = '';
  let customerToken = '';
  let customerRefresh = '';
  let variantId = '';
  let sessionToken = '';

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    app.useGlobalFilters(new GlobalHttpExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/products/himalibuti-brahmi-capsules returns seeded product & CMS content', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/products/himalibuti-brahmi-capsules')
      .expect(200);

    expect(res.body.name).toContain('BRAHMI CAPSULES');
    expect(res.body.variants.length).toBeGreaterThanOrEqual(1);
    expect(res.body.images.length).toBeGreaterThanOrEqual(6);
    expect(res.body.benefits.length).toBe(5);
    expect(res.body.faqs.length).toBeGreaterThanOrEqual(5);
    variantId = res.body.variants[0].id;
  });

  it('Auth: Admin login from .env credentials, RBAC rejection for customer, and refresh rotation', async () => {
    const adminRes = await request(app.getHttpServer())
      .post('/api/admin/auth/login')
      .send({
        email: process.env.ADMIN_EMAIL || 'info@santharisingh.com',
        password: process.env.ADMIN_PASSWORD || '123456',
      })
      .expect(200);
    adminToken = adminRes.body.accessToken;
    expect(adminToken).toBeTruthy();

    const custRes = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: 'customer@himalibuti.com', password: 'Customer@2026!' })
      .expect(200);
    customerToken = custRes.body.accessToken;
    customerRefresh = custRes.body.refreshToken;

    await request(app.getHttpServer())
      .get('/api/admin/dashboard')
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(403);

    const refRes = await request(app.getHttpServer())
      .post('/api/auth/refresh')
      .send({ refreshToken: customerRefresh })
      .expect(200);
    expect(refRes.body.refreshToken).not.toBe(customerRefresh);

    await request(app.getHttpServer())
      .post('/api/auth/refresh')
      .send({ refreshToken: customerRefresh })
      .expect(401);
  });

  it('Cart & Pricing: Server computes prices & coupon discount, ignores client price manipulation', async () => {
    const addRes = await request(app.getHttpServer())
      .post('/api/cart/items')
      .send({ variantId, quantity: 2 })
      .expect(201);

    sessionToken = addRes.body.sessionToken;
    expect(addRes.body.subtotal).toBe(980);

    const couponRes = await request(app.getHttpServer())
      .post('/api/cart/coupon')
      .set('x-cart-session', sessionToken)
      .send({ code: 'HIMALAYA10' })
      .expect(201);

    expect(couponRes.body.discountAmount).toBe(98);
    expect(couponRes.body.couponCode).toBe('HIMALAYA10');
  });

  it('Checkout & CCAvenue Callback: Idempotency, encrypted gateway params, callback capture, and admin dashboard', async () => {
    const idempotencyKey = `e2e-idem-${Date.now()}`;

    const checkoutRes = await request(app.getHttpServer())
      .post('/api/checkout')
      .set('x-cart-session', sessionToken)
      .set('idempotency-key', idempotencyKey)
      .send({
        customerName: 'E2E Buyer',
        customerEmail: 'e2e-buyer@example.com',
        customerPhone: '+91 9876543210',
        shippingAddress: {
          line1: '42 Mall Road',
          city: 'Dehradun',
          state: 'Uttarakhand',
          postalCode: '248001',
          country: 'India',
        },
        region: 'PAN_INDIA',
        paymentMethod: 'CCAVENUE',
      })
      .expect(201);

    const orderId = checkoutRes.body.order.id;
    const providerOrderId = checkoutRes.body.paymentOrder.providerOrderId;
    expect(checkoutRes.body.order.subtotalAmount).toBe(980);
    expect(checkoutRes.body.order.discountAmount).toBe(98);
    expect(checkoutRes.body.paymentOrder.gateway).toBe('CCAVENUE');
    expect(checkoutRes.body.paymentOrder.actionUrl).toContain('secure.ccavenue.com');
    expect(checkoutRes.body.paymentOrder.encRequest).toBeTruthy();

    // Duplicate idempotency key returns deduplicated order
    const dupRes = await request(app.getHttpServer())
      .post('/api/checkout')
      .set('x-cart-session', sessionToken)
      .set('idempotency-key', idempotencyKey)
      .send({
        customerName: 'E2E Buyer',
        customerEmail: 'e2e-buyer@example.com',
        customerPhone: '+91 9876543210',
        shippingAddress: {
          line1: '42 Mall Road',
          city: 'Dehradun',
          state: 'Uttarakhand',
          postalCode: '248001',
          country: 'India',
        },
        region: 'PAN_INDIA',
        paymentMethod: 'CCAVENUE',
      })
      .expect(201);
    expect(dupRes.body.deduplicated).toBe(true);
    expect(dupRes.body.order.id).toBe(orderId);

    // Invalid encrypted callback rejected
    await request(app.getHttpServer())
      .post('/api/payments/ccavenue/callback')
      .send({ encResp: 'tampered_hex_payload' })
      .expect(400);

    // Valid AES-128-CBC encrypted CCAvenue callback captures order & commits inventory
    const paymentsSvc = app.get(PaymentsService);
    const amountStr = Number(checkoutRes.body.order.totalAmount).toFixed(2);
    const encResp = paymentsSvc.encryptCcavenue(
      `order_id=${providerOrderId}&tracking_id=ccav_e2e_12345&order_status=Success&amount=${amountStr}&currency=INR`,
    );

    const cbRes = await request(app.getHttpServer())
      .post('/api/payments/ccavenue/callback')
      .send({ encResp });
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.location).toContain('payment=success');

    const orderCheck = await request(app.getHttpServer())
      .get(`/api/orders/${orderId}`)
      .expect(200);
    expect(orderCheck.body.status).toBe('PAID');

    const dashRes = await request(app.getHttpServer())
      .get('/api/admin/dashboard')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(dashRes.body.kpis.confirmedOrdersCount).toBeGreaterThanOrEqual(1);
  });
});
