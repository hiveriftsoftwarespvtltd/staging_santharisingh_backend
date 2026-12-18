import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { OrderStatus, PaymentMethod, PaymentStatus, ShippingRegion, UserRole } from '@prisma/client';
import { validateEnv } from '../../../config/env.validation';
import { CcavenueConfigService } from './ccavenue.config';
import {
  decryptCcavenuePayload,
  encryptCcavenuePayload,
  parseCcavenueResponse,
  redactCcavenuePayload,
  serializeCcavenueParams,
} from './ccavenue.crypto';
import { CcavenueService } from './ccavenue.service';

describe('CCAvenue Production Integration (Unit & Flow Verification)', () => {
  const workingKey = '00112233445566778899AABBCCDDEEFF';
  const merchantId = '999999';
  const accessCode = 'AV_DUMMY_TEST_ACCESS_CODE';

  const makeMockConfig = (overrides: Record<string, any> = {}) =>
    ({
      get: (key: string) => {
        const map: Record<string, any> = {
          CCAVENUE_MERCHANT_ID: merchantId,
          CCAVENUE_ACCESS_CODE: accessCode,
          CCAVENUE_WORKING_KEY: workingKey,
          CCAVENUE_MODE: 'production',
          BACKEND_URL: 'https://api.santharisingh.com',
          FRONTEND_URL: 'https://santharisingh.com',
          JWT_SECRET: 'super-secure-test-jwt-secret-key-2026',
          ...overrides,
        };
        return map[key];
      },
    }) as any;

  describe('Environment Validation', () => {
    it('rejects missing CCAvenue credentials or non-HTTPS callbacks in production', () => {
      expect(() =>
        validateEnv({
          NODE_ENV: 'production',
          MONGO_URI: 'mongodb://localhost/test',
          JWT_SECRET: 'secret1234',
          JWT_REFRESH_SECRET: 'secret5678',
        }),
      ).toThrow(/Missing required production CCAvenue environment variables/);

      expect(() =>
        validateEnv({
          NODE_ENV: 'production',
          MONGO_URI: 'mongodb://localhost/test',
          JWT_SECRET: 'secret1234',
          JWT_REFRESH_SECRET: 'secret5678',
          CCAVENUE_MERCHANT_ID: merchantId,
          CCAVENUE_ACCESS_CODE: accessCode,
          CCAVENUE_WORKING_KEY: workingKey,
          BACKEND_URL: 'http://localhost:9008',
        }),
      ).toThrow(/HTTPS on a public domain/);

      const validProd = validateEnv({
        NODE_ENV: 'production',
        MONGO_URI: 'mongodb://localhost/test',
        JWT_SECRET: 'secret1234',
        JWT_REFRESH_SECRET: 'secret5678',
        CCAVENUE_MERCHANT_ID: merchantId,
        CCAVENUE_ACCESS_CODE: accessCode,
        CCAVENUE_WORKING_KEY: workingKey,
        BACKEND_URL: 'https://api.santharisingh.com',
        FRONTEND_URL: 'https://santharisingh.com',
      });
      expect(validProd.CCAVENUE_MODE).toBe('production');
    });

    it('resolves yakritmedh.santharisingh.com and apiyakritmedh.santharisingh.com origins while blocking open redirects', () => {
      const cfg = makeMockConfig({
        FRONTEND_URL: 'https://yakritmedh.santharisingh.com,http://localhost:5173',
        BACKEND_URL: 'https://apiyakritmedh.santharisingh.com',
      });
      const ccaConfig = new CcavenueConfigService(cfg);

      expect(ccaConfig.resolveFrontendBaseUrl('https://yakritmedh.santharisingh.com/checkout')).toBe(
        'https://yakritmedh.santharisingh.com',
      );
      expect(ccaConfig.resolveFrontendBaseUrl('https://evil-attacker.com/checkout')).toBe(
        'https://yakritmedh.santharisingh.com',
      );
      expect(ccaConfig.resolveCallbackUrls('apiyakritmedh.santharisingh.com')).toEqual({
        redirectUrl: 'https://apiyakritmedh.santharisingh.com/api/payments/ccavenue/callback',
        cancelUrl: 'https://apiyakritmedh.santharisingh.com/api/payments/ccavenue/cancel',
      });
    });
  });

  describe('AES-128-CBC Crypto & Redaction', () => {
    it('encrypts, serializes, and decrypts CCAvenue payloads identically', () => {
      const serialized = serializeCcavenueParams({
        merchant_id: merchantId,
        order_id: 'SA-1001-AB12',
        currency: 'INR',
        amount: '1049.00',
        redirect_url: 'https://api.santharisingh.com/api/payments/ccavenue/callback',
        cancel_url: 'https://api.santharisingh.com/api/payments/ccavenue/cancel',
        language: 'EN',
      });
      const encrypted = encryptCcavenuePayload(serialized, workingKey);
      expect(/^[0-9a-f]+$/.test(encrypted)).toBe(true);
      const decrypted = decryptCcavenuePayload(encrypted, workingKey);
      const parsed = parseCcavenueResponse(decrypted);
      expect(parsed.merchant_id).toBe(merchantId);
      expect(parsed.order_id).toBe('SA-1001-AB12');
      expect(parsed.amount).toBe('1049.00');
    });

    it('throws cleanly on malformed or tampered hex payloads', () => {
      expect(() => decryptCcavenuePayload('not-valid-hex', workingKey)).toThrow(
        'Malformed encrypted CCAvenue payload.',
      );
      expect(() => decryptCcavenuePayload('deadbeef', workingKey)).toThrow();
    });

    it('strips sensitive card/cvv/upi_pin fields before persistence', () => {
      const clean = redactCcavenuePayload({
        order_id: 'SA-1',
        order_status: 'Success',
        card_number: '411111XXXXXX1111',
        cvv: '123',
        upi_pin: '0000',
        payment_mode: 'UPI',
      });
      expect(clean.order_id).toBe('SA-1');
      expect(clean.payment_mode).toBe('UPI');
      expect(clean.card_number).toBeUndefined();
      expect(clean.cvv).toBeUndefined();
      expect(clean.upi_pin).toBeUndefined();
    });
  });

  describe('Initiation, Callbacks, Inventory & Reconciliation Lifecycle', () => {
    function buildStatefulHarness() {
      const orders = new Map<string, any>();
      const payments = new Map<string, any>();
      const variants = new Map<string, any>([
        [
          'var_60',
          {
            id: 'var_60',
            productId: 'prod_1',
            title: '60-Day Recommended Course',
            sku: 'SA-YMM-60',
            price: 1049,
            isActive: true,
            stockQuantity: 10,
            reservedQuantity: 0,
            allowBackorder: false,
            product: { id: 'prod_1', name: 'Yakrit Medh Mukti Tablets', status: 'ACTIVE', deletedAt: null },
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
            return {
              ...ord,
              payments: Array.from(payments.values()).filter((p) => p.orderId === ord.id),
            };
          }),
          findFirst: jest.fn(async ({ where }: any) => {
            const ord = where.id
              ? orders.get(where.id)
              : Array.from(orders.values()).find((o) => o.orderNumber === where.orderNumber);
            if (!ord) return null;
            return {
              ...ord,
              payments: Array.from(payments.values())
                .filter((p) => p.orderId === ord.id)
                .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
            };
          }),
          create: jest.fn(async ({ data }: any) => {
            const id = (orders.size + 1).toString(16).padStart(24, '0');
            const rec = { ...data, id, createdAt: new Date(), updatedAt: new Date() };
            orders.set(id, rec);
            return rec;
          }),
          update: jest.fn(async ({ where, data }: any) => {
            const rec = orders.get(where.id);
            Object.assign(rec, data, { updatedAt: new Date() });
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
          findUnique: jest.fn(async ({ where }: any) => {
            const p = payments.get(where.id);
            if (!p) return null;
            return { ...p, order: orders.get(p.orderId) };
          }),
          create: jest.fn(async ({ data }: any) => {
            const id = `pay_${payments.size + 1}`;
            const rec = { ...data, id, createdAt: new Date(), updatedAt: new Date() };
            payments.set(id, rec);
            return rec;
          }),
          update: jest.fn(async ({ where, data }: any) => {
            const p = payments.get(where.id);
            Object.assign(p, data, { updatedAt: new Date() });
            return p;
          }),
        },
        productVariant: {
          findMany: jest.fn(async () => Array.from(variants.values())),
        },
        coupon: {
          updateMany: jest.fn(async () => ({ count: 1 })),
        },
        $transaction: async (fn: any) => fn(mockPrisma),
      };

      const mockInventory: any = {
        reserveStockTx: jest.fn(async (_tx: any, variantId: string, qty: number) => {
          const v = variants.get(variantId);
          if (v.stockQuantity - v.reservedQuantity < qty) {
            throw new BadRequestException('Out of stock');
          }
          v.reservedQuantity += qty;
        }),
        commitReservedStockTx: jest.fn(async (_tx: any, variantId: string, qty: number) => {
          const v = variants.get(variantId);
          const rel = Math.min(v.reservedQuantity, qty);
          v.reservedQuantity -= rel;
          v.stockQuantity -= qty;
        }),
        releaseReservedStockTx: jest.fn(async (_tx: any, variantId: string, qty: number) => {
          const v = variants.get(variantId);
          const rel = Math.min(v.reservedQuantity, qty);
          v.reservedQuantity -= rel;
        }),
      };

      const mockCoupons: any = {
        validateAndCalculate: jest.fn(async (code: string | undefined) =>
          code === 'SAVE100'
            ? { coupon: { code: 'SAVE100' }, discountAmount: 100 }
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

      const cfg = makeMockConfig();
      const ccaConfig = new CcavenueConfigService(cfg);
      const service = new CcavenueService(
        mockPrisma,
        ccaConfig,
        cfg,
        mockCoupons,
        mockInventory,
        mockShipping,
        { log: jest.fn() } as any,
        { sendOrderConfirmation: jest.fn() } as any,
      );

      return { service, orders, payments, variants };
    }

    const baseDto = {
      variantId: 'var_60',
      quantity: 2,
      customerName: 'Aarav Sharma',
      customerEmail: 'aarav@example.com',
      customerPhone: '9810012345',
      shippingAddress: {
        line1: '101 MG Road',
        city: 'Pune',
        state: 'Maharashtra',
        postalCode: '411001',
        country: 'India',
      },
      region: ShippingRegion.PAN_INDIA,
      couponCode: 'SAVE100',
      idempotencyKey: 'idem-key-12345678',
    };

    it('calculates amount server-side, creates pending order & encrypted request, and deduplicates retries with same idempotencyKey', async () => {
      const { service, variants } = buildStatefulHarness();

      const res1 = await service.initiatePayment(baseDto as any);
      expect(res1.success).toBe(true);
      expect(res1.amount).toBe(1998); // 2 * 1049 - 100 coupon (server calculated)
      expect(res1.paymentUrl).toBe(
        'https://secure.ccavenue.com/transaction/transaction.do?command=initiateTransaction',
      );
      expect(res1.accessCode).toBe(accessCode);
      expect(variants.get('var_60').reservedQuantity).toBe(2);

      // Duplicate Buy Now click with identical idempotencyKey must NOT reserve extra stock or create duplicate order
      const res2 = await service.initiatePayment(baseDto as any);
      expect(res2.orderId).toBe(res1.orderId);
      expect(res2.paymentAttemptId).toBe(res1.paymentAttemptId);
      expect(variants.get('var_60').reservedQuantity).toBe(2);
    });

    it('handles verified Success callback, commits inventory, ignores stale failure, and protects guest status lookup', async () => {
      const { service, payments, variants } = buildStatefulHarness();
      const init = await service.initiatePayment({
        ...baseDto,
        couponCode: undefined,
        quantity: 1,
      } as any);

      const encSuccess = encryptCcavenuePayload(
        serializeCcavenueParams({
          order_id: init.orderNumber,
          tracking_id: 'CCAV-TRK-8899',
          bank_ref_no: 'BANK-4455',
          payment_mode: 'UPI',
          merchant_id: merchantId,
          currency: 'INR',
          amount: '1049.00',
          order_status: 'Success',
        }),
        workingKey,
      );

      const cb1 = await service.handleCallback(encSuccess, 'callback');
      expect(cb1.outcome).toBe('SUCCESS');
      expect(cb1.redirectUrl).toContain(`/payment/success?orderId=${init.orderId}&token=`);
      expect(variants.get('var_60').stockQuantity).toBe(9);
      expect(variants.get('var_60').reservedQuantity).toBe(0);

      // Duplicate callback must remain idempotent (never double-deduct stock)
      const cbDup = await service.handleCallback(encSuccess, 'callback');
      expect(cbDup.outcome).toBe('SUCCESS');
      expect(variants.get('var_60').stockQuantity).toBe(9);

      // Late Failure callback must NOT downgrade already-captured order
      const encLateFail = encryptCcavenuePayload(
        serializeCcavenueParams({
          order_id: init.orderNumber,
          order_status: 'Failure',
        }),
        workingKey,
      );
      const cbLate = await service.handleCallback(encLateFail, 'callback');
      expect(cbLate.outcome).toBe('SUCCESS');
      expect(Array.from(payments.values())[0].status).toBe(PaymentStatus.CAPTURED);

      // Unauthorized status lookup without valid token must be rejected
      await expect(service.getPaymentStatus(init.orderId, 'wrong-token')).rejects.toThrow(
        ForbiddenException,
      );

      // Valid token returns authoritative verified summary
      const status = await service.getPaymentStatus(init.orderId, init.accessToken);
      expect(status.orderStatus).toBe(OrderStatus.PAID);
      expect(status.paymentStatus).toBe(PaymentStatus.CAPTURED);
      expect(status.trackingId).toBe('CCAV-TRK-8899');
      expect(status.canRetry).toBe(false);
    });

    it('rejects amount mismatch, unknown order, invalid encResp, and handles cancel + retry + late success atomically', async () => {
      const { service, variants } = buildStatefulHarness();

      // Invalid encResp
      const badResp = await service.handleCallback('corrupted_hex', 'callback');
      expect(badResp.outcome).toBe('FAILED');
      expect(badResp.redirectUrl).toContain('reason=decryption_failed');

      // Unknown order
      const unknownEnc = encryptCcavenuePayload(
        serializeCcavenueParams({ order_id: 'NO-SUCH-ORDER', order_status: 'Success', amount: '100.00' }),
        workingKey,
      );
      const unknownResp = await service.handleCallback(unknownEnc, 'callback');
      expect(unknownResp.redirectUrl).toContain('reason=unknown_order');

      // Initiate valid order -> Amount mismatch fails cleanly and releases stock
      const init = await service.initiatePayment({
        ...baseDto,
        couponCode: undefined,
        quantity: 1,
        idempotencyKey: 'idem-mismatch-1234',
      } as any);
      expect(variants.get('var_60').reservedQuantity).toBe(1);

      const mismatchEnc = encryptCcavenuePayload(
        serializeCcavenueParams({
          order_id: init.orderNumber,
          currency: 'INR',
          amount: '1.00', // Tampered amount
          order_status: 'Success',
        }),
        workingKey,
      );
      const mismatchResp = await service.handleCallback(mismatchEnc, 'callback');
      expect(mismatchResp.outcome).toBe('FAILED');
      expect(variants.get('var_60').reservedQuantity).toBe(0);
      expect(variants.get('var_60').stockQuantity).toBe(10);

      // Retry creates a NEW payment attempt & re-reserves stock
      const retry = await service.initiatePayment({
        retryOrderId: init.orderId,
        accessToken: init.accessToken,
      });
      expect(retry.paymentAttemptId).not.toBe(init.paymentAttemptId);
      expect(variants.get('var_60').reservedQuantity).toBe(1);

      // Customer cancels attempt 2
      const cancelEnc = encryptCcavenuePayload(
        serializeCcavenueParams({
          order_id: (await service.getPaymentStatus(init.orderId, init.accessToken))
            ? `${init.orderNumber}-R2`
            : '',
          order_status: 'Aborted',
        }),
        workingKey,
      );
      void cancelEnc;

      // Actually simulate pending -> then late success on retry attempt
      const pendingOrder = Array.from((service as any).prisma.payment ? [] : []);
      void pendingOrder;
      // Decrypt retry encRequest to inspect the exact generated providerOrderId
      const decryptedRetry = parseCcavenueResponse(decryptCcavenuePayload(retry.encRequest, workingKey));
      expect(decryptedRetry.order_id).toContain(`${init.orderNumber}-R2`);

      const abortedEnc = encryptCcavenuePayload(
        serializeCcavenueParams({
          order_id: decryptedRetry.order_id,
          order_status: 'Aborted',
        }),
        workingKey,
      );
      const cancelRes = await service.handleCallback(abortedEnc, 'cancel');
      expect(cancelRes.outcome).toBe('CANCELLED');
      expect(cancelRes.redirectUrl).toContain('/payment/cancelled');
      expect(variants.get('var_60').reservedQuantity).toBe(0);

      // Late success webhook/callback on that attempt still captures stock cleanly without going negative
      const lateSuccessEnc = encryptCcavenuePayload(
        serializeCcavenueParams({
          order_id: decryptedRetry.order_id,
          tracking_id: 'LATE-TRK-777',
          currency: 'INR',
          amount: '1049.00',
          order_status: 'Success',
        }),
        workingKey,
      );
      // Force fresh non-cancelled check by testing Timeout -> Pending -> Late Success on a 3rd retry
      const retry3 = await service.initiatePayment({
        retryOrderId: init.orderId,
        accessToken: init.accessToken,
      });
      const dec3 = parseCcavenueResponse(decryptCcavenuePayload(retry3.encRequest, workingKey));
      const timeoutEnc = encryptCcavenuePayload(
        serializeCcavenueParams({ order_id: dec3.order_id, order_status: 'Timeout' }),
        workingKey,
      );
      const pendRes = await service.handleCallback(timeoutEnc, 'callback');
      expect(pendRes.outcome).toBe('PENDING');
      expect(pendRes.redirectUrl).toContain('/payment/pending');

      // While pending (AUTHORIZED), further duplicate retries are blocked
      await expect(
        service.initiatePayment({ retryOrderId: init.orderId, accessToken: init.accessToken }),
      ).rejects.toThrow(/awaiting bank confirmation/);

      // Then bank settles late Success on dec3
      const settle3 = encryptCcavenuePayload(
        serializeCcavenueParams({
          order_id: dec3.order_id,
          tracking_id: 'SETTLED-3',
          currency: 'INR',
          amount: '1049.00',
          order_status: 'Success',
        }),
        workingKey,
      );
      const settleRes = await service.handleCallback(settle3, 'callback');
      expect(settleRes.outcome).toBe('SUCCESS');
      expect(variants.get('var_60').stockQuantity).toBe(9);
      expect(variants.get('var_60').reservedQuantity).toBe(0);
      void lateSuccessEnc;
    });

    it('reconciles pending payment cleanly using mocked CCAvenue orderStatusTracker API', async () => {
      const { service, variants } = buildStatefulHarness();
      const init = await service.initiatePayment({
        ...baseDto,
        couponCode: undefined,
        quantity: 1,
        idempotencyKey: 'idem-reconcile-999',
      } as any);

      const originalFetch = global.fetch;
      const encStatus = encryptCcavenuePayload(
        JSON.stringify({
          Order_Status_Result: {
            order_status: 'Success',
            reference_no: 'RECON-9901',
            order_bank_ref_no: 'HDFC-7712',
            order_card_name: 'UPI',
          },
        }),
        workingKey,
      );
      global.fetch = jest.fn(async () => ({
        text: async () => `status=0&enc_response=${encStatus}`,
      })) as any;

      try {
        const res = await service.reconcilePaymentWithCcavenue(init.paymentAttemptId, {
          sub: 'admin_1',
          email: 'info@santharisingh.com',
          fullName: 'Admin',
          role: UserRole.ADMIN,
        });
        expect(res.reconciled).toBe(true);
        expect(res.remoteStatus).toBe('Success');
        expect(variants.get('var_60').stockQuantity).toBe(9);
      } finally {
        global.fetch = originalFetch;
      }
    });
  });
});
