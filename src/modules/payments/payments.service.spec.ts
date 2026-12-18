import { PaymentsService } from './payments.service';

describe('PaymentsService (CCAvenue AES & HMAC Signature Unit)', () => {
  const mockConfig = {
    get: (key: string) => {
      if (key === 'RAZORPAY_KEY_SECRET') return 'test_secret_123456';
      if (key === 'RAZORPAY_WEBHOOK_SECRET') return 'webhook_secret_123456';
      if (key === 'RAZORPAY_TEST_MODE') return true;
      if (key === 'CCAVENUE_WORKING_KEY') return '00112233445566778899AABBCCDDEEFF';
      if (key === 'CCAVENUE_MODE') return 'production';
      return undefined;
    },
  } as any;

  const service = new PaymentsService(
    {} as any,
    mockConfig,
    {} as any,
    {} as any,
    { sendOrderConfirmation: jest.fn() } as any,
  );

  it('encrypts and decrypts CCAvenue payload symmetrically using AES-128-CBC', () => {
    const raw = 'merchant_id=999999&order_id=HB-1001&currency=INR&amount=490.00';
    const enc = service.encryptCcavenue(raw);
    expect(enc).not.toEqual(raw);
    expect(service.decryptCcavenue(enc)).toEqual(raw);
  });

  it('verifies valid Razorpay HMAC-SHA256 signature and rejects tampered signature', () => {
    const sig = service.computeRazorpaySignature('order_abc', 'pay_xyz');
    expect(service.verifyRazorpaySignature('order_abc', 'pay_xyz', sig)).toBe(true);
    expect(service.verifyRazorpaySignature('order_abc', 'pay_tampered', sig)).toBe(false);
    expect(service.verifyRazorpaySignature('order_abc', 'pay_xyz', 'invalid_sig')).toBe(false);
  });

  it('verifies webhook HMAC signature accurately', () => {
    const body = JSON.stringify({ event: 'payment.captured', event_id: 'evt_1' });
    const crypto = require('crypto');
    const valid = crypto.createHmac('sha256', 'webhook_secret_123456').update(body).digest('hex');
    expect(service.verifyWebhookSignature(body, valid)).toBe(true);
    expect(service.verifyWebhookSignature(body, 'deadbeef')).toBe(false);
  });

  it('prevents non-admin roles and refunded status transitions in updateStatusAdmin', async () => {
    const mockPrisma = {
      payment: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'pay_1',
          status: 'REFUNDED',
          order: { id: 'ord_1', orderNumber: 'HB-1001', items: [] },
        }),
      },
    } as any;

    const adminService = new PaymentsService(
      mockPrisma,
      mockConfig,
      {} as any,
      {} as any,
      { sendOrderConfirmation: jest.fn() } as any,
    );

    await expect(
      adminService.updateStatusAdmin('pay_1', 'CAPTURED' as any, undefined, {
        sub: 'u1',
        email: 'user@test.com',
        fullName: 'Customer Test',
        role: 'CUSTOMER' as any,
      }),
    ).rejects.toThrow();

    await expect(
      adminService.updateStatusAdmin('pay_1', 'CAPTURED' as any, undefined, {
        sub: 'a1',
        email: 'admin@test.com',
        fullName: 'Admin Test',
        role: 'ADMIN' as any,
      }),
    ).rejects.toThrow('Refunded transactions cannot change status.');
  });
});
