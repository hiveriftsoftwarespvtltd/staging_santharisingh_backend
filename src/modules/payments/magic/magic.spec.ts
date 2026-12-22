import { BadRequestException } from '@nestjs/common';
import { DiscountType, OrderStatus, PaymentMethod, PaymentStatus } from '@prisma/client';
import * as crypto from 'crypto';
import { validateEnv } from '../../../config/env.validation';
import { MagicCheckoutService } from './magic.service';

describe('Razorpay Magic Checkout Service (Unit & Flow)', () => {
  const keyId = 'rzp_test_dummy_12345';
  const keySecret = 'dummy_secret_key_abcdef';

  const makeConfig = () =>
    ({
      get: (key: string) => {
        if (key === 'RAZORPAY_KEY_ID') return keyId;
        if (key === 'RAZORPAY_KEY_SECRET') return keySecret;
        if (key === 'JWT_SECRET') return 'test-jwt-secret-2026';
        if (key === 'FRONTEND_URL') return 'https://yakritmedh.santharisingh.com';
        return undefined;
      },
    }) as any;

  function buildHarness() {
    const orders = new Map<string, any>();
    const payments = new Map<string, any>();
    const variants = new Map<string, any>([
      [
        'var_60',
        {
          id: 'var_60',
          productId: 'prod_1',
          title: '30-Day Complete Course',
          sku: 'SA-YMM-30',
          price: 5499,
          compareAtPrice: 6499,
          isActive: true,
          stockQuantity: 10,
          reservedQuantity: 0,
          allowBackorder: false,
          product: {
            id: 'prod_1',
            name: 'Yakrit Medh Mukti Tablets',
            status: 'ACTIVE',
            deletedAt: null,
            images: [{ url: '/assets/santhari/oooo.png', isPrimary: true }],
          },
        },
      ],
    ]);

    const mockPrisma: any = {
      order: {
        findUnique: jest.fn(async ({ where }: any) => {
          const ord = where.id
            ? orders.get(where.id)
            : Array.from(orders.values()).find((o) => o.idempotencyKey === where.idempotencyKey);
          if (!ord) return null;
          return { ...ord, payments: Array.from(payments.values()).filter((p) => p.orderId === ord.id) };
        }),
        create: jest.fn(async ({ data }: any) => {
          const id = (orders.size + 1).toString(16).padStart(24, '0');
          const rec = { ...data, id, createdAt: new Date(), updatedAt: new Date() };
          orders.set(id, rec);
          return rec;
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const rec = orders.get(where.id);
          Object.assign(rec, data);
          return rec;
        }),
      },
      payment: {
        findFirst: jest.fn(async ({ where }: any) => {
          const p = Array.from(payments.values()).find(
            (item) => item.providerOrderId === where.providerOrderId,
          );
          if (!p) return null;
          return { ...p, order: orders.get(p.orderId) };
        }),
        create: jest.fn(async ({ data }: any) => {
          const id = (payments.size + 1).toString(16).padStart(24, '0');
          const rec = { ...data, id, createdAt: new Date(), updatedAt: new Date() };
          payments.set(id, rec);
          return rec;
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const p = payments.get(where.id);
          Object.assign(p, data);
          return p;
        }),
      },
      productVariant: { findMany: jest.fn(async () => Array.from(variants.values())) },
      auditLog: { create: jest.fn(async ({ data }: any) => ({ id: 'audit_1', ...data })) },
      coupon: {
        findMany: jest.fn(async () => [
          {
            code: 'WELCOME10',
            description: '10% off on first order',
            discountType: DiscountType.PERCENTAGE,
            discountValue: 10,
            minOrderAmount: 500,
            isActive: true,
            usageLimit: 100,
            usedCount: 2,
          },
        ]),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      adminSettings: {
        findUnique: jest.fn(async () => ({
          id: 'default',
          freeShippingThreshold: 499,
          panIndiaShippingFee: 60,
          internationalShippingFee: 1490,
          codEnabled: false,
          codFee: 0,
        })),
      },
      $transaction: async (fn: any) => fn(mockPrisma),
    };

    const mockInventory: any = {
      reserveStockTx: jest.fn(async (_tx: any, variantId: string, qty: number) => {
        variants.get(variantId).reservedQuantity += qty;
      }),
      commitReservedStockTx: jest.fn(async (_tx: any, variantId: string, qty: number) => {
        const v = variants.get(variantId);
        v.reservedQuantity = Math.max(0, v.reservedQuantity - qty);
        v.stockQuantity -= qty;
      }),
      releaseReservedStockTx: jest.fn(async (_tx: any, variantId: string, qty: number) => {
        const v = variants.get(variantId);
        v.reservedQuantity = Math.max(0, v.reservedQuantity - qty);
      }),
    };

    const mockCoupons: any = {
      validateAndCalculate: jest.fn(async (code: string | undefined, subtotal: number) =>
        code === 'WELCOME10'
          ? { coupon: { code: 'WELCOME10' }, discountAmount: Number((subtotal * 0.1).toFixed(2)) }
          : { coupon: null, discountAmount: 0 },
      ),
    };

    const mockShipping: any = {
      calculateShipping: jest.fn(async () => ({
        shippingAmount: 0,
        carrier: 'Pan-India Express Courier',
        estimatedDeliveryDays: '3–5 business days',
      })),
    };

    const service = new MagicCheckoutService(
      mockPrisma,
      makeConfig(),
      mockCoupons,
      mockInventory,
      mockShipping,
      { sendOrderConfirmation: jest.fn() } as any,
    );

    return { service, orders, payments, variants };
  }

  it('creates Razorpay Magic order with line_items and verifies prepaid HMAC signature + syncs customer', async () => {
    const { service, orders, payments, variants } = buildHarness();
    const origFetch = global.fetch;

    let capturedBody: any = null;
    global.fetch = jest.fn(async (url: string, init?: any) => {
      if (url === 'https://api.razorpay.com/v1/orders') {
        capturedBody = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'order_magic_001', amount: capturedBody.amount, currency: 'INR' }),
        } as any;
      }
      if (url.includes('/v1/orders/order_magic_001')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 'order_magic_001',
            amount: 549900,
            status: 'paid',
            customer_details: {
              name: 'Neha Joshi',
              email: 'neha@example.com',
              contact: '+919811122334',
              shipping_address: {
                line1: '12 MG Road',
                city: 'Pune',
                state: 'Maharashtra',
                zipcode: '411001',
                country: 'in',
              },
            },
          }),
        } as any;
      }
      return { ok: false, status: 404, json: async () => ({}) } as any;
    }) as any;

    try {
      const initRes = await service.initiateMagicCheckout({
        variantId: 'var_60',
        quantity: 1,
        idempotencyKey: 'magic-idem-001',
      });

      expect(initRes.razorpayOrderId).toBe('order_magic_001');
      expect(capturedBody.line_items_total).toBe(549900);
      expect(capturedBody.line_items[0].sku).toBe('SA-YMM-30');
      expect(variants.get('var_60').reservedQuantity).toBe(1);

      const sig = crypto
        .createHmac('sha256', keySecret)
        .update('order_magic_001|pay_magic_999')
        .digest('hex');

      const verifyRes = await service.verifyMagicCheckout({
        orderId: initRes.orderId,
        razorpay_order_id: 'order_magic_001',
        razorpay_payment_id: 'pay_magic_999',
        razorpay_signature: sig,
      });

      expect(verifyRes.verified).toBe(true);
      expect(variants.get('var_60').stockQuantity).toBe(9);
      expect(orders.get(initRes.orderId).customerName).toBe('Neha Joshi');
      expect(orders.get(initRes.orderId).status).toBe(OrderStatus.PAID);
      expect(Array.from(payments.values())[0].status).toBe(PaymentStatus.CAPTURED);

      // Tampered signature rejection
      await expect(
        service.verifyMagicCheckout({
          orderId: initRes.orderId,
          razorpay_order_id: 'order_magic_001',
          razorpay_payment_id: 'pay_magic_999',
          razorpay_signature: 'bad_sig',
        }),
      ).resolves.toMatchObject({ alreadyCaptured: true });
    } finally {
      global.fetch = origFetch;
    }
  });

  it('releases reserved stock if Razorpay API rejects order initiation', async () => {
    const { service, variants } = buildHarness();
    const origFetch = global.fetch;
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: { description: 'Access Denied' } }),
    })) as any;

    try {
      await expect(
        service.initiateMagicCheckout({ variantId: 'var_60', quantity: 2, idempotencyKey: 'magic-fail-1' }),
      ).rejects.toThrow(BadRequestException);
      expect(variants.get('var_60').reservedQuantity).toBe(0);
    } finally {
      global.fetch = origFetch;
    }
  });

  it('serves Magic Checkout shipping-info, promotions, and apply-promotion webhooks cleanly', async () => {
    const { service } = buildHarness();

    const shipRes = await service.handleMagicShippingInfo({
      addresses: [
        { id: '0', zipcode: '411001', state_code: 'MH', country: 'IN' },
        { id: '1', zipcode: '10001', state_code: 'NY', country: 'US' },
      ],
    });
    expect(shipRes.addresses[0].shipping_methods[0].serviceable).toBe(true);
    expect(shipRes.addresses[0].shipping_methods[0].cod).toBe(false);
    expect(shipRes.addresses[0].shipping_methods[0].cod_fee).toBe(0);
    expect(shipRes.addresses[1].shipping_methods[0].serviceable).toBe(false);
    expect(shipRes.addresses[1].shipping_methods[0].cod).toBe(false);
    expect(shipRes.addresses[1].shipping_methods[0].shipping_fee).toBe(0);

    const promoList = await service.handleMagicPromotions({ cart: { cart_amount: 104900 } });
    expect(promoList.promotions[0].code).toBe('WELCOME10');

    const applied = await service.handleMagicApplyPromotion({
      code: 'WELCOME10',
      cart_amount: 100000,
    });
    expect(applied.success).toBe(true);
    expect(applied.discount_amount).toBe(10000);

    const abandoned = await service.handleMagicAbandoned({
      email: 'drop@example.com',
      phone: '+919876543210',
      cart_token: 'c1-68be3bdc33',
      utm_parameters: { utm_source: 'fb' },
      line_items: [{ sku: 'SA-YMM-60', quantity: 1 }],
    });
    expect(abandoned).toEqual({ ok: true, status: 'received' });
  });

  it('requires Razorpay credentials in production environment validation', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        MONGO_URI: 'mongodb://localhost/test',
        JWT_SECRET: 'secret1234',
        JWT_REFRESH_SECRET: 'secret5678',
      }),
    ).toThrow(/Missing production Razorpay credentials/);

    const valid = validateEnv({
      NODE_ENV: 'production',
      MONGO_URI: 'mongodb://localhost/test',
      JWT_SECRET: 'secret1234',
      JWT_REFRESH_SECRET: 'secret5678',
      RAZORPAY_KEY_ID: keyId,
      RAZORPAY_KEY_SECRET: keySecret,
    });
    expect(valid.RAZORPAY_KEY_ID).toBe(keyId);
  });
});
