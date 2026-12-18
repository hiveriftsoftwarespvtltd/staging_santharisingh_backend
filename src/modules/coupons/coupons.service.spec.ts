import { BadRequestException } from '@nestjs/common';
import { DiscountType } from '@prisma/client';
import { CouponsService } from './coupons.service';

describe('CouponsService (Unit)', () => {
  const mockPrisma = {
    coupon: {
      findUnique: jest.fn(),
    },
  } as any;

  let service: CouponsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CouponsService(mockPrisma);
  });

  it('calculates percentage discount capped by maxDiscountAmount', async () => {
    mockPrisma.coupon.findUnique.mockResolvedValue({
      code: 'HIMALAYA10',
      isActive: true,
      discountType: DiscountType.PERCENTAGE,
      discountValue: 10,
      minOrderAmount: 400,
      maxDiscountAmount: 100,
      usageLimit: 100,
      usedCount: 2,
      startsAt: null,
      expiresAt: null,
    });

    const res = await service.validateAndCalculate('himalaya10', 1500);
    expect(res.discountAmount).toBe(100);
  });

  it('rejects coupon when subtotal is below minOrderAmount', async () => {
    mockPrisma.coupon.findUnique.mockResolvedValue({
      code: 'BRAHMI50',
      isActive: true,
      discountType: DiscountType.FIXED,
      discountValue: 50,
      minOrderAmount: 450,
      maxDiscountAmount: null,
      usageLimit: 100,
      usedCount: 0,
      startsAt: null,
      expiresAt: null,
    });

    await expect(service.validateAndCalculate('BRAHMI50', 300)).rejects.toThrow(
      BadRequestException,
    );
  });
});
