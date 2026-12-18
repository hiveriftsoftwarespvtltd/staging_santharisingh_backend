import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DiscountType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class CouponsService {
  constructor(private readonly prisma: PrismaService) {}

  async validateAndCalculate(code: string | null | undefined, subtotal: number) {
    if (!code || !code.trim()) {
      return { coupon: null, discountAmount: 0 };
    }
    const normalized = code.trim().toUpperCase();
    const coupon = await this.prisma.coupon.findUnique({ where: { code: normalized } });
    if (!coupon || !coupon.isActive) {
      throw new BadRequestException(`Coupon '${normalized}' is invalid or inactive.`);
    }
    const now = new Date();
    if (coupon.startsAt && coupon.startsAt > now) {
      throw new BadRequestException(`Coupon '${normalized}' is not active yet.`);
    }
    if (coupon.expiresAt && coupon.expiresAt < now) {
      throw new BadRequestException(`Coupon '${normalized}' has expired.`);
    }
    if (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit) {
      throw new BadRequestException(`Coupon '${normalized}' has reached its usage limit.`);
    }
    const minOrder = coupon.minOrderAmount ? Number(coupon.minOrderAmount) : 0;
    if (subtotal < minOrder) {
      throw new BadRequestException(
        `Coupon '${normalized}' requires a minimum subtotal of ₹${minOrder.toFixed(2)}.`,
      );
    }

    let discountAmount = 0;
    if (coupon.discountType === DiscountType.PERCENTAGE) {
      discountAmount = (subtotal * Number(coupon.discountValue)) / 100;
      if (coupon.maxDiscountAmount) {
        discountAmount = Math.min(discountAmount, Number(coupon.maxDiscountAmount));
      }
    } else {
      discountAmount = Number(coupon.discountValue);
    }
    discountAmount = Number(Math.min(subtotal, Math.max(0, discountAmount)).toFixed(2));

    return { coupon, discountAmount };
  }

  listAdmin() {
    return this.prisma.coupon.findMany({ orderBy: { createdAt: 'desc' } });
  }

  async createAdmin(data: {
    code: string;
    description?: string;
    discountType: DiscountType;
    discountValue: number;
    minOrderAmount?: number;
    maxDiscountAmount?: number;
    usageLimit?: number;
    isActive?: boolean;
  }) {
    return this.prisma.coupon.create({
      data: {
        ...data,
        code: data.code.trim().toUpperCase(),
      },
    });
  }

  async updateAdmin(id: string, data: Record<string, unknown>) {
    const existing = await this.prisma.coupon.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Coupon not found.');
    return this.prisma.coupon.update({ where: { id }, data: data as any });
  }

  deleteAdmin(id: string) {
    return this.prisma.coupon.delete({ where: { id } });
  }
}
