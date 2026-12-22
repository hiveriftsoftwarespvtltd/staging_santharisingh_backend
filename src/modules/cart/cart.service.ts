import { Injectable, NotFoundException } from '@nestjs/common';
import { ShippingRegion } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { CouponsService } from '../coupons/coupons.service';
import { InventoryService } from '../inventory/inventory.service';
import { ShippingService } from '../shipping/shipping.service';

@Injectable()
export class CartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly coupons: CouponsService,
    private readonly inventory: InventoryService,
    private readonly shipping: ShippingService,
  ) {}

  private async ensureCart(sessionToken?: string, userId?: string) {
    const token =
      sessionToken && sessionToken.trim().length >= 8 ? sessionToken.trim() : crypto.randomUUID();

    let cart = await this.prisma.cart.findUnique({ where: { sessionToken: token } });
    if (!cart) {
      cart = await this.prisma.cart.create({
        data: { sessionToken: token, userId: userId ?? null, items: [] },
      });
    } else if (userId && !cart.userId) {
      cart = await this.prisma.cart.update({
        where: { id: cart.id },
        data: { userId },
      });
    }
    return cart;
  }

  async getCartSummary(
    sessionToken?: string,
    userId?: string,
    region: ShippingRegion = ShippingRegion.PAN_INDIA,
  ) {
    const cart = await this.ensureCart(sessionToken, userId);
    const rawItems = cart.items || [];

    const variantIds = Array.from(new Set(rawItems.map((i) => i.variantId)));
    const variants = variantIds.length
      ? await this.prisma.productVariant.findMany({
          where: { id: { in: variantIds } },
          include: { product: true },
        })
      : [];

    const items = rawItems
      .map((item) => {
        const variant = variants.find((v) => v.id === item.variantId);
        if (!variant || variant.product.deletedAt) return null;
        const unitPrice = Number(variant.price);
        const lineTotal = Number((unitPrice * item.quantity).toFixed(2));
        const availableStock = Math.max(0, variant.stockQuantity - variant.reservedQuantity);
        const primaryImage =
          [...(variant.product.images || [])]
            .filter((img) => img.mediaType === 'IMAGE')
            .sort((a, b) => a.sortOrder - b.sortOrder)[0]?.url ?? '/assets/reference/IMG_5078.webp';

        return {
          id: item.id,
          productId: variant.productId,
          variantId: variant.id,
          productName: variant.product.name,
          productSlug: variant.product.slug,
          variantTitle: variant.title,
          variantSubtitle: variant.subtitle,
          sku: variant.sku,
          unitPrice,
          compareAtPrice: variant.compareAtPrice ? Number(variant.compareAtPrice) : null,
          quantity: item.quantity,
          lineTotal,
          availableStock,
          imageUrl: primaryImage,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    const subtotal = Number(items.reduce((acc, i) => acc + i.lineTotal, 0).toFixed(2));
    const itemCount = items.reduce((acc, i) => acc + i.quantity, 0);

    let discountAmount = 0;
    let appliedCoupon: string | null = cart.couponCode ?? null;
    let couponError: string | null = null;

    if (appliedCoupon && subtotal > 0) {
      try {
        const res = await this.coupons.validateAndCalculate(appliedCoupon, subtotal);
        discountAmount = res.discountAmount;
      } catch (err: any) {
        couponError = err?.message || 'Coupon is no longer valid for this cart.';
        appliedCoupon = null;
        await this.prisma.cart.update({ where: { id: cart.id }, data: { couponCode: null } });
      }
    } else if (subtotal === 0 && appliedCoupon) {
      appliedCoupon = null;
      await this.prisma.cart.update({ where: { id: cart.id }, data: { couponCode: null } });
    }

    const afterDiscount = Math.max(0, subtotal - discountAmount);
    // Domestic Pan-India Prepaid only
    const shippingEstimate = await this.shipping.calculateShipping(
      ShippingRegion.PAN_INDIA,
      afterDiscount,
    );
    const total = Number((afterDiscount + shippingEstimate.shippingAmount).toFixed(2));

    return {
      sessionToken: cart.sessionToken,
      items,
      itemCount,
      subtotal,
      couponCode: appliedCoupon,
      couponError,
      discountAmount,
      shippingAmount: shippingEstimate.shippingAmount,
      shippingEstimate,
      total,
      currency: 'INR',
    };
  }

  async addItem(sessionToken: string | undefined, variantId: string, quantity: number, userId?: string) {
    const cart = await this.ensureCart(sessionToken, userId);
    const variant = await this.prisma.productVariant.findUnique({
      where: { id: variantId },
      include: { product: true },
    });
    if (!variant || !variant.isActive || variant.product.deletedAt) {
      throw new NotFoundException('Product variant not found.');
    }

    const items = [...(cart.items || [])];
    const idx = items.findIndex((i) => i.variantId === variantId);
    const nextQty = (idx >= 0 ? items[idx].quantity : 0) + quantity;
    await this.inventory.checkAvailability(variantId, nextQty);

    const now = new Date();
    if (idx >= 0) {
      items[idx] = { ...items[idx], quantity: nextQty, updatedAt: now };
    } else {
      items.push({
        id: crypto.randomUUID(),
        productId: variant.productId,
        variantId: variant.id,
        quantity,
        createdAt: now,
        updatedAt: now,
      });
    }

    await this.prisma.cart.update({
      where: { id: cart.id },
      data: { items },
    });
    return this.getCartSummary(cart.sessionToken, userId);
  }

  async updateItem(sessionToken: string, itemId: string, quantity: number, userId?: string) {
    const cart = await this.ensureCart(sessionToken, userId);
    const items = [...(cart.items || [])];
    const idx = items.findIndex((i) => i.id === itemId);
    if (idx < 0) throw new NotFoundException('Cart item not found.');

    if (quantity <= 0) {
      items.splice(idx, 1);
    } else {
      await this.inventory.checkAvailability(items[idx].variantId, quantity);
      items[idx] = { ...items[idx], quantity, updatedAt: new Date() };
    }

    await this.prisma.cart.update({
      where: { id: cart.id },
      data: { items },
    });
    return this.getCartSummary(cart.sessionToken, userId);
  }

  async removeItem(sessionToken: string, itemId: string, userId?: string) {
    const cart = await this.ensureCart(sessionToken, userId);
    const next = (cart.items || []).filter((i) => i.id !== itemId);
    await this.prisma.cart.update({
      where: { id: cart.id },
      data: { items: next },
    });
    return this.getCartSummary(cart.sessionToken, userId);
  }

  async applyCoupon(sessionToken: string, code: string, userId?: string) {
    const summary = await this.getCartSummary(sessionToken, userId);
    await this.coupons.validateAndCalculate(code, summary.subtotal);
    await this.prisma.cart.update({
      where: { sessionToken: summary.sessionToken },
      data: { couponCode: code.trim().toUpperCase() },
    });
    return this.getCartSummary(summary.sessionToken, userId);
  }

  async removeCoupon(sessionToken: string, userId?: string) {
    const cart = await this.ensureCart(sessionToken, userId);
    await this.prisma.cart.update({
      where: { id: cart.id },
      data: { couponCode: null },
    });
    return this.getCartSummary(cart.sessionToken, userId);
  }
}
