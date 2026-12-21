import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  ShipmentStatus,
  ShippingRegion,
} from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { CouponsService } from '../coupons/coupons.service';
import { InventoryService } from '../inventory/inventory.service';
import { ShippingService } from '../shipping/shipping.service';
import { PaymentsService } from '../payments/payments.service';
import { MailerService } from '../../common/services/mailer.service';
import { sanitizePlainText } from '../../common/utils/sanitize.util';

export interface CheckoutInput {
  sessionToken?: string;
  buyNowItem?: { variantId: string; quantity: number };
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  shippingAddress: {
    line1: string;
    line2?: string;
    city: string;
    state: string;
    postalCode: string;
    country: string;
  };
  region: ShippingRegion;
  paymentMethod: PaymentMethod;
  couponCode?: string;
  idempotencyKey?: string;
  userId?: string;
}

@Injectable()
export class CheckoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly coupons: CouponsService,
    private readonly inventory: InventoryService,
    private readonly shipping: ShippingService,
    private readonly payments: PaymentsService,
    private readonly mailer: MailerService,
  ) {}

  async createOrder(input: CheckoutInput) {
    const idempotencyKey =
      input.idempotencyKey && input.idempotencyKey.trim().length >= 8
        ? input.idempotencyKey.trim()
        : crypto.randomUUID();

    const existingOrder = await this.prisma.order.findUnique({
      where: { idempotencyKey },
      include: { payments: true },
    });
    if (existingOrder) {
      let paymentOrder: any = null;
      if (
        existingOrder.paymentMethod === PaymentMethod.RAZORPAY &&
        existingOrder.status === OrderStatus.AWAITING_PAYMENT
      ) {
        paymentOrder = await this.payments.createPaymentOrder(existingOrder.id);
      }
      return { order: existingOrder, paymentOrder, deduplicated: true };
    }

    const settings = await this.prisma.adminSettings.findUnique({ where: { id: 'default' } });
    if (input.paymentMethod === PaymentMethod.CCAVENUE) {
      throw new BadRequestException('CCAvenue is retired. Please use Razorpay Magic Checkout or COD.');
    }
    if (input.paymentMethod === PaymentMethod.COD) {
      if (settings && !settings.codEnabled) {
        throw new BadRequestException('Cash on Delivery is currently disabled.');
      }
      if (input.region === ShippingRegion.INTERNATIONAL) {
        throw new BadRequestException('Cash on Delivery is available for Pan-India orders only.');
      }
    }

    let lineSpecs: Array<{ variantId: string; quantity: number }> = [];
    let cartIdToClear: string | null = null;
    let cartCoupon: string | null = null;

    if (input.buyNowItem) {
      lineSpecs = [{ variantId: input.buyNowItem.variantId, quantity: input.buyNowItem.quantity }];
    } else if (input.sessionToken) {
      const cart = await this.prisma.cart.findUnique({
        where: { sessionToken: input.sessionToken },
      });
      if (!cart || !cart.items || cart.items.length === 0) {
        throw new BadRequestException('Your shopping cart is empty.');
      }
      lineSpecs = cart.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity }));
      cartIdToClear = cart.id;
      cartCoupon = cart.couponCode;
    } else {
      throw new BadRequestException('No cart session or item provided for checkout.');
    }

    const variants = await this.prisma.productVariant.findMany({
      where: { id: { in: lineSpecs.map((l) => l.variantId) }, isActive: true },
      include: { product: true },
    });

    const itemsPayload = lineSpecs.map((spec) => {
      const variant = variants.find((v) => v.id === spec.variantId);
      if (!variant || variant.product.deletedAt) {
        throw new NotFoundException('One or more selected products are no longer available.');
      }
      const unitPrice = Number(variant.price);
      const totalPrice = Number((unitPrice * spec.quantity).toFixed(2));
      return {
        id: crypto.randomUUID(),
        productId: variant.productId,
        variantId: variant.id,
        productName: variant.product.name,
        variantTitle: variant.title,
        sku: variant.sku,
        unitPrice,
        quantity: spec.quantity,
        totalPrice,
      };
    });

    const subtotalAmount = Number(
      itemsPayload.reduce((acc, i) => acc + i.totalPrice, 0).toFixed(2),
    );
    const couponToUse = input.couponCode || cartCoupon;
    const { coupon, discountAmount } = await this.coupons.validateAndCalculate(
      couponToUse,
      subtotalAmount,
    );

    const afterDiscount = Math.max(0, subtotalAmount - discountAmount);
    const shippingQuote = await this.shipping.calculateShipping(
      input.region,
      afterDiscount,
      input.shippingAddress?.postalCode,
    );
    const codSurcharge =
      input.paymentMethod === PaymentMethod.COD && settings ? Number(settings.codFee) : 0;
    const shippingAmount = Number((shippingQuote.shippingAmount + codSurcharge).toFixed(2));
    const totalAmount = Number((afterDiscount + shippingAmount).toFixed(2));

    const orderNumber = `HB-${Date.now().toString().slice(-6)}-${crypto
      .randomBytes(2)
      .toString('hex')
      .toUpperCase()}`;

    const createdOrder = await this.prisma.$transaction(async (tx) => {
      const initialStatus =
        input.paymentMethod === PaymentMethod.COD ? OrderStatus.PROCESSING : OrderStatus.AWAITING_PAYMENT;

      const order = await tx.order.create({
        data: {
          orderNumber,
          userId: input.userId ?? null,
          customerName: sanitizePlainText(input.customerName),
          customerEmail: input.customerEmail.toLowerCase().trim(),
          customerPhone: sanitizePlainText(input.customerPhone),
          shippingAddress: {
            line1: sanitizePlainText(input.shippingAddress.line1),
            line2: input.shippingAddress.line2 ? sanitizePlainText(input.shippingAddress.line2) : '',
            city: sanitizePlainText(input.shippingAddress.city),
            state: sanitizePlainText(input.shippingAddress.state),
            postalCode: sanitizePlainText(input.shippingAddress.postalCode),
            country: sanitizePlainText(input.shippingAddress.country),
          },
          region: input.region,
          status: initialStatus,
          paymentMethod: input.paymentMethod,
          subtotalAmount,
          discountAmount,
          shippingAmount,
          totalAmount,
          currency: 'INR',
          couponCode: coupon?.code ?? null,
          idempotencyKey,
          items: itemsPayload,
          shipment: {
            carrier: shippingQuote.carrier,
            region: input.region,
            estimatedDeliveryDays: shippingQuote.estimatedDeliveryDays,
            status: ShipmentStatus.PENDING,
          },
        },
      });

      for (const item of itemsPayload) {
        await this.inventory.reserveStockTx(tx, item.variantId, item.quantity, order.id);
        if (input.paymentMethod === PaymentMethod.COD) {
          await this.inventory.commitReservedStockTx(tx, item.variantId, item.quantity, order.id);
        }
      }

      if (input.paymentMethod === PaymentMethod.COD) {
        await tx.payment.create({
          data: {
            orderId: order.id,
            provider: PaymentMethod.COD,
            amount: totalAmount,
            currency: 'INR',
            status: PaymentStatus.AUTHORIZED,
          },
        });
        if (coupon) {
          await tx.coupon.update({
            where: { id: coupon.id },
            data: { usedCount: { increment: 1 } },
          });
        }
      }

      if (cartIdToClear) {
        await tx.cart.update({
          where: { id: cartIdToClear },
          data: { items: [], couponCode: null },
        });
      }

      return order;
    });

    let paymentOrder: any = null;
    if (input.paymentMethod === PaymentMethod.RAZORPAY) {
      paymentOrder = await this.payments.createPaymentOrder(createdOrder.id);
    } else if (input.paymentMethod === PaymentMethod.COD) {
      void this.mailer.sendOrderConfirmation({
        orderNumber: createdOrder.orderNumber,
        customerName: createdOrder.customerName,
        customerEmail: createdOrder.customerEmail,
        subtotalAmount: Number(createdOrder.subtotalAmount),
        discountAmount: Number(createdOrder.discountAmount),
        shippingAmount: Number(createdOrder.shippingAmount),
        totalAmount: Number(createdOrder.totalAmount),
        paymentMethod: createdOrder.paymentMethod,
        status: createdOrder.status,
        items: createdOrder.items as any,
      });
    }

    return {
      order: createdOrder,
      paymentOrder,
      deduplicated: false,
    };
  }
}
