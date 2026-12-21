import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DiscountType,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  ShippingRegion,
  ShipmentStatus,
  UserRole,
} from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { CouponsService } from '../../coupons/coupons.service';
import { InventoryService } from '../../inventory/inventory.service';
import { ShippingService } from '../../shipping/shipping.service';
import { MailerService } from '../../../common/services/mailer.service';
import { AuthUserPayload } from '../../../common/decorators/current-user.decorator';
import { sanitizePlainText } from '../../../common/utils/sanitize.util';
import {
  FailMagicCheckoutDto,
  InitiateMagicCheckoutDto,
  VerifyMagicCheckoutDto,
} from './magic.dto';

@Injectable()
export class MagicCheckoutService {
  private readonly logger = new Logger(MagicCheckoutService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly coupons: CouponsService,
    private readonly inventory: InventoryService,
    private readonly shipping: ShippingService,
    private readonly mailer: MailerService,
  ) {}

  private get keyId(): string {
    return (this.config.get<string>('RAZORPAY_KEY_ID') || '').trim();
  }

  private get keySecret(): string {
    return (this.config.get<string>('RAZORPAY_KEY_SECRET') || '').trim();
  }

  private get frontendBaseUrl(): string {
    const raw = this.config.get<string>('FRONTEND_URL') || 'https://yakritmedh.santharisingh.com';
    const entries = raw
      .split(',')
      .map((s) => s.trim().replace(/\/$/, ''))
      .filter(Boolean);
    return entries.find((u) => u.startsWith('https://')) || entries[0] || 'http://localhost:5173';
  }

  private get basicAuthHeader(): string {
    if (!this.keyId || !this.keySecret) {
      throw new BadRequestException('Razorpay Live/Test API credentials are not configured.');
    }
    return `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`, 'utf8').toString('base64')}`;
  }

  generateOrderAccessToken(orderId: string, orderNumber: string): string {
    const secret = this.config.get<string>('JWT_SECRET') || 'fallback-dev-only-secret';
    return crypto
      .createHmac('sha256', `${secret}:razorpay-order-access`)
      .update(`${orderId}:${orderNumber}`)
      .digest('hex')
      .slice(0, 32);
  }

  verifyOrderAccessToken(orderId: string, orderNumber: string, token?: string): boolean {
    if (!token || typeof token !== 'string') return false;
    const expected = this.generateOrderAccessToken(orderId, orderNumber);
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(token.trim(), 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  private assertOrderReadAccess(
    order: { id: string; orderNumber: string; userId?: string | null },
    token: string | undefined,
    user?: AuthUserPayload,
  ) {
    if (user && (user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN)) {
      return;
    }
    if (user && order.userId && order.userId === user.sub) {
      return;
    }
    if (this.verifyOrderAccessToken(order.id, order.orderNumber, token)) {
      return;
    }
    throw new ForbiddenException('Valid order access token or authentication is required.');
  }

  async getPaymentStatus(
    orderIdOrNumber: string,
    accessToken: string | undefined,
    user?: AuthUserPayload,
  ) {
    const isObjectId = /^[a-f0-9]{24}$/i.test(orderIdOrNumber);
    const order = await this.prisma.order.findFirst({
      where: isObjectId ? { id: orderIdOrNumber } : { orderNumber: orderIdOrNumber },
      include: { payments: { orderBy: { createdAt: 'desc' } } },
    });
    if (!order) throw new NotFoundException('Order not found.');

    this.assertOrderReadAccess(order, accessToken, user);

    const latestPayment = order.payments?.[0] || null;
    const capturedPayment = order.payments?.find((p) => p.status === PaymentStatus.CAPTURED);
    const activePayment = capturedPayment || latestPayment;
    const addr: any = order.shippingAddress || {};

    const canRetry =
      order.status !== OrderStatus.PAID &&
      order.status !== OrderStatus.PROCESSING &&
      order.status !== OrderStatus.SHIPPED &&
      order.status !== OrderStatus.DELIVERED &&
      order.status !== OrderStatus.REFUNDED &&
      !capturedPayment &&
      activePayment?.status !== PaymentStatus.AUTHORIZED;

    return {
      orderId: order.id,
      orderNumber: order.orderNumber,
      orderStatus: order.status,
      paymentStatus: activePayment?.status || 'CREATED',
      paymentMethod: order.paymentMethod,
      amount: Number(order.totalAmount),
      subtotalAmount: Number(order.subtotalAmount),
      discountAmount: Number(order.discountAmount),
      shippingAmount: Number(order.shippingAmount),
      currency: order.currency || 'INR',
      trackingId: activePayment?.providerPaymentId || null,
      bankRefNo: activePayment?.bankRefNo || null,
      paymentMode: activePayment?.paymentMode || null,
      failureReason: activePayment?.failureReason || null,
      attemptsCount: order.payments?.length || 0,
      canRetry,
      customerName: order.customerName,
      deliverySummary: {
        city: addr.city || '',
        state: addr.state || '',
        postalCode: addr.postalCode || '',
        country: addr.country || 'India',
      },
      items: (order.items || []).map((it: any) => ({
        productName: it.productName,
        variantTitle: it.variantTitle,
        sku: it.sku,
        quantity: it.quantity,
        totalPrice: Number(it.totalPrice),
      })),
      verifiedAt: activePayment?.verifiedAt || null,
      createdAt: order.createdAt,
    };
  }

  computeSignature(razorpayOrderId: string, razorpayPaymentId: string): string {
    return crypto
      .createHmac('sha256', this.keySecret)
      .update(`${razorpayOrderId}|${razorpayPaymentId}`)
      .digest('hex');
  }

  verifySignature(razorpayOrderId: string, razorpayPaymentId: string, signature: string): boolean {
    const expected = this.computeSignature(razorpayOrderId, razorpayPaymentId);
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from((signature || '').trim(), 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  private resolveAbsoluteProductImage(rawUrl?: string | null): string {
    if (!rawUrl) return `${this.frontendBaseUrl}/assets/santhari/oooo.png`;
    if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
    return `${this.frontendBaseUrl}${rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`}`;
  }

  private async createRemoteRazorpayOrder(payload: Record<string, any>) {
    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: this.basicAuthHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data: any = await response.json().catch(() => ({}));
    if (!response.ok || !data?.id) {
      const desc = data?.error?.description || data?.error?.code || 'Razorpay order creation failed.';
      this.logger.error(`Razorpay /v1/orders failed (${response.status}): ${desc}`);
      throw new BadRequestException(`Razorpay Magic Checkout error: ${desc}`);
    }
    return data;
  }

  private async fetchRemoteRazorpayOrder(razorpayOrderId: string): Promise<any | null> {
    try {
      const res = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(razorpayOrderId)}`, {
        headers: { Authorization: this.basicAuthHeader },
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  /**
   * POST /api/payments/razorpay/magic/initiate
   * Validates product/variant/stock server-side, creates local pending Order & Payment,
   * calls Razorpay /v1/orders with Magic Checkout `line_items` + `line_items_total`,
   * and returns the public parameters required by `magic-checkout.js`.
   */
  async initiateMagicCheckout(
    dto: InitiateMagicCheckoutDto,
    user?: AuthUserPayload,
    headerSessionToken?: string,
    headerIdempotencyKey?: string,
  ) {
    if (!this.keyId || !this.keySecret) {
      throw new BadRequestException('Razorpay API credentials are not configured on the server.');
    }

    // Retry flow for an existing unpaid order
    if (dto.retryOrderId) {
      return this.retryOrderMagic(dto.retryOrderId, dto.accessToken, user);
    }

    const idempotencyKey =
      (dto.idempotencyKey || headerIdempotencyKey || '').trim().length >= 8
        ? (dto.idempotencyKey || headerIdempotencyKey || '').trim()
        : crypto.randomUUID();

    // Idempotent replay protection
    const existingOrder = await this.prisma.order.findUnique({
      where: { idempotencyKey },
      include: { payments: { orderBy: { createdAt: 'desc' } } },
    });

    if (existingOrder) {
      if (
        existingOrder.status === OrderStatus.PAID ||
        existingOrder.status === OrderStatus.PROCESSING ||
        existingOrder.status === OrderStatus.SHIPPED ||
        existingOrder.status === OrderStatus.DELIVERED
      ) {
        throw new BadRequestException('This order has already been confirmed.');
      }
      const openAttempt = existingOrder.payments.find(
        (p) =>
          p.provider === PaymentMethod.RAZORPAY &&
          p.status === PaymentStatus.CREATED &&
          p.providerOrderId,
      );
      if (openAttempt?.providerOrderId) {
        return {
          success: true,
          orderId: existingOrder.id,
          orderNumber: existingOrder.orderNumber,
          accessToken: this.generateOrderAccessToken(existingOrder.id, existingOrder.orderNumber),
          keyId: this.keyId,
          razorpayOrderId: openAttempt.providerOrderId,
          amountPaise: Math.round(Number(existingOrder.totalAmount) * 100),
          amount: Number(existingOrder.totalAmount),
          currency: existingOrder.currency || 'INR',
          lineItemsTotalPaise: Math.round(Number(existingOrder.subtotalAmount) * 100),
          customerPrefill: {
            name: existingOrder.customerName === 'Magic Checkout Customer' ? '' : existingOrder.customerName,
            email:
              existingOrder.customerEmail === 'magic-pending@santharisingh.com'
                ? ''
                : existingOrder.customerEmail,
            contact: existingOrder.customerPhone || '',
          },
          items: existingOrder.items,
        };
      }
      return this.createRetryMagicOrder(existingOrder);
    }

    const region = dto.region || ShippingRegion.PAN_INDIA;
    const sessionToken = dto.sessionToken || headerSessionToken;
    let lineSpecs: Array<{ variantId: string; quantity: number }> = [];
    let cartIdToClear: string | null = null;
    let cartCoupon: string | null = null;

    if (dto.buyNowItem) {
      lineSpecs = [{ variantId: dto.buyNowItem.variantId, quantity: dto.buyNowItem.quantity }];
    } else if (dto.variantId) {
      lineSpecs = [{ variantId: dto.variantId, quantity: dto.quantity || 1 }];
    } else if (sessionToken) {
      const cart = await this.prisma.cart.findUnique({ where: { sessionToken } });
      if (!cart || !cart.items || cart.items.length === 0) {
        throw new BadRequestException('Your shopping cart is empty.');
      }
      lineSpecs = cart.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity }));
      cartIdToClear = cart.id;
      cartCoupon = cart.couponCode;
    } else {
      throw new BadRequestException('Selected product variant or active cart is required.');
    }

    const variants = await this.prisma.productVariant.findMany({
      where: { id: { in: lineSpecs.map((l) => l.variantId) }, isActive: true },
      include: { product: true },
    });

    const itemsPayload = lineSpecs.map((spec) => {
      const variant = variants.find((v) => v.id === spec.variantId);
      if (!variant || variant.product.deletedAt || variant.product.status !== 'ACTIVE') {
        throw new NotFoundException('Selected product or pack is currently unavailable.');
      }
      if (dto.productId && variant.productId !== dto.productId) {
        throw new BadRequestException('Variant does not belong to the requested product.');
      }
      const unitPrice = Number(variant.price);
      const compareAtPrice = Number(variant.compareAtPrice || variant.price);
      const totalPrice = Number((unitPrice * spec.quantity).toFixed(2));
      const primaryImg =
        variant.product.images?.find((img) => img.isPrimary)?.url ||
        variant.product.images?.[0]?.url;

      return {
        id: crypto.randomUUID(),
        productId: variant.productId,
        variantId: variant.id,
        productName: variant.product.name,
        variantTitle: variant.title,
        sku: variant.sku,
        unitPrice,
        compareAtPrice,
        quantity: spec.quantity,
        totalPrice,
        imageUrl: this.resolveAbsoluteProductImage(primaryImg),
      };
    });

    const subtotalAmount = Number(
      itemsPayload.reduce((acc, i) => acc + i.totalPrice, 0).toFixed(2),
    );
    const couponToUse = dto.couponCode || cartCoupon;
    const { coupon, discountAmount } = await this.coupons.validateAndCalculate(
      couponToUse,
      subtotalAmount,
    );

    const afterDiscount = Math.max(0, subtotalAmount - discountAmount);
    const shippingQuote = await this.shipping.calculateShipping(
      region,
      afterDiscount,
      dto.shippingAddress?.postalCode,
    );
    const shippingAmount = Number(shippingQuote.shippingAmount || 0);
    const totalAmount = Number((afterDiscount + shippingAmount).toFixed(2));

    if (totalAmount <= 0) {
      throw new BadRequestException('Order payable amount must be greater than zero.');
    }

    const orderNumber = `SA-${Date.now().toString().slice(-6)}-${crypto
      .randomBytes(2)
      .toString('hex')
      .toUpperCase()}`;

    const cleanItemsForDb = itemsPayload.map(({ compareAtPrice: _c, imageUrl: _img, ...rest }) => rest);

    const { order, payment } = await this.prisma.$transaction(async (tx) => {
      const createdOrder = await tx.order.create({
        data: {
          orderNumber,
          userId: user?.sub ?? null,
          customerName: dto.customerName ? sanitizePlainText(dto.customerName) : 'Magic Checkout Customer',
          customerEmail: dto.customerEmail ? dto.customerEmail.toLowerCase().trim() : 'magic-pending@santharisingh.com',
          customerPhone: dto.customerPhone ? sanitizePlainText(dto.customerPhone) : '',
          shippingAddress: {
            line1: dto.shippingAddress?.line1 ? sanitizePlainText(dto.shippingAddress.line1) : '',
            line2: dto.shippingAddress?.line2 ? sanitizePlainText(dto.shippingAddress.line2) : '',
            city: dto.shippingAddress?.city ? sanitizePlainText(dto.shippingAddress.city) : '',
            state: dto.shippingAddress?.state ? sanitizePlainText(dto.shippingAddress.state) : '',
            postalCode: dto.shippingAddress?.postalCode ? sanitizePlainText(dto.shippingAddress.postalCode) : '',
            country: dto.shippingAddress?.country ? sanitizePlainText(dto.shippingAddress.country) : 'India',
          },
          region,
          status: OrderStatus.AWAITING_PAYMENT,
          paymentMethod: PaymentMethod.RAZORPAY,
          subtotalAmount,
          discountAmount,
          shippingAmount,
          totalAmount,
          currency: 'INR',
          couponCode: coupon?.code ?? null,
          idempotencyKey,
          items: cleanItemsForDb,
          shipment: {
            carrier: shippingQuote.carrier,
            region,
            estimatedDeliveryDays: shippingQuote.estimatedDeliveryDays,
            status: ShipmentStatus.PENDING,
          },
        },
      });

      for (const item of cleanItemsForDb) {
        await this.inventory.reserveStockTx(tx, item.variantId, item.quantity, createdOrder.id);
      }

      const createdPayment = await tx.payment.create({
        data: {
          orderId: createdOrder.id,
          provider: PaymentMethod.RAZORPAY,
          attemptNumber: 1,
          amount: totalAmount,
          currency: 'INR',
          status: PaymentStatus.CREATED,
        },
      });

      if (cartIdToClear) {
        await tx.cart.update({
          where: { id: cartIdToClear },
          data: { items: [], couponCode: null },
        });
      }

      return { order: createdOrder, payment: createdPayment };
    });

    const amountPaise = Math.round(totalAmount * 100);
    const rzpLineItems = itemsPayload.map((item) => ({
      sku: item.sku,
      variant_id: item.variantId,
      name: item.productName,
      description: item.variantTitle,
      image_url: item.imageUrl,
      price: Math.round(item.compareAtPrice * 100),
      offer_price: Math.round(item.unitPrice * 100),
      quantity: item.quantity,
      tax_amount: 0,
    }));
    const lineItemsTotalPaise = rzpLineItems.reduce(
      (sum, li) => sum + li.offer_price * li.quantity,
      0,
    );

    try {
      const rzpOrder = await this.createRemoteRazorpayOrder({
        amount: amountPaise,
        currency: 'INR',
        receipt: order.orderNumber,
        line_items_total: lineItemsTotalPaise,
        line_items: rzpLineItems,
        notes: {
          local_order_id: order.id,
          local_order_number: order.orderNumber,
          coupon_code: coupon?.code || '',
        },
      });

      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { providerOrderId: rzpOrder.id },
      });

      this.logger.log(
        `Razorpay Magic Order created: order=${order.orderNumber} rzpOrderId=${rzpOrder.id}`,
      );

      return {
        success: true,
        orderId: order.id,
        orderNumber: order.orderNumber,
        accessToken: this.generateOrderAccessToken(order.id, order.orderNumber),
        keyId: this.keyId,
        razorpayOrderId: rzpOrder.id,
        amountPaise,
        amount: totalAmount,
        currency: 'INR',
        lineItemsTotalPaise,
        customerPrefill: {
          name: dto.customerName || '',
          email: dto.customerEmail || '',
          contact: dto.customerPhone || '',
        },
        items: cleanItemsForDb,
      };
    } catch (err) {
      // Release reserved stock if Razorpay API rejects order creation
      await this.prisma.$transaction(async (tx) => {
        for (const item of cleanItemsForDb) {
          await this.inventory.releaseReservedStockTx(
            tx,
            item.variantId,
            item.quantity,
            order.id,
            'RAZORPAY_INIT_FAILED_RELEASE',
          );
        }
        await tx.payment.update({
          where: { id: payment.id },
          data: {
            status: PaymentStatus.FAILED,
            failureReason: err instanceof Error ? err.message : 'Razorpay order initiation failed',
          },
        });
        await tx.order.update({
          where: { id: order.id },
          data: { status: OrderStatus.CANCELLED },
        });
      });
      throw err;
    }
  }

  private async retryOrderMagic(
    orderIdOrNumber: string,
    accessToken: string | undefined,
    user?: AuthUserPayload,
  ) {
    const isObjectId = /^[a-f0-9]{24}$/i.test(orderIdOrNumber);
    const order = await this.prisma.order.findFirst({
      where: isObjectId ? { id: orderIdOrNumber } : { orderNumber: orderIdOrNumber },
      include: { payments: { orderBy: { createdAt: 'desc' } } },
    });
    if (!order) throw new NotFoundException('Order not found.');

    const isAdmin = user && (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN');
    const isOwner = user && order.userId && order.userId === user.sub;
    const validToken = this.verifyOrderAccessToken(order.id, order.orderNumber, accessToken);
    if (!isAdmin && !isOwner && !validToken) {
      throw new ForbiddenException('Valid order access token is required.');
    }

    if (
      order.status === OrderStatus.PAID ||
      order.status === OrderStatus.PROCESSING ||
      order.status === OrderStatus.SHIPPED ||
      order.status === OrderStatus.DELIVERED ||
      order.status === OrderStatus.REFUNDED
    ) {
      throw new BadRequestException('Order is already confirmed and cannot be retried.');
    }

    return this.createRetryMagicOrder(order);
  }

  private async createRetryMagicOrder(order: any) {
    const attemptNumber = (order.payments?.length || 0) + 1;
    const amountPaise = Math.round(Number(order.totalAmount) * 100);
    const rzpLineItems = (order.items || []).map((item: any) => ({
      sku: item.sku,
      variant_id: item.variantId,
      name: item.productName,
      description: item.variantTitle,
      image_url: this.resolveAbsoluteProductImage(null),
      price: Math.round(Number(item.unitPrice) * 100),
      offer_price: Math.round(Number(item.unitPrice) * 100),
      quantity: item.quantity,
      tax_amount: 0,
    }));
    const lineItemsTotalPaise = rzpLineItems.reduce(
      (sum: number, li: any) => sum + li.offer_price * li.quantity,
      0,
    );

    const rzpOrder = await this.createRemoteRazorpayOrder({
      amount: amountPaise,
      currency: order.currency || 'INR',
      receipt: `${order.orderNumber}-R${attemptNumber}`,
      line_items_total: lineItemsTotalPaise,
      line_items: rzpLineItems,
      notes: { local_order_id: order.id, local_order_number: order.orderNumber },
    });

    await this.prisma.$transaction(async (tx) => {
      if (order.status === OrderStatus.CANCELLED) {
        for (const item of order.items) {
          await this.inventory.reserveStockTx(tx, item.variantId, item.quantity, order.id);
        }
        await tx.order.update({
          where: { id: order.id },
          data: { status: OrderStatus.AWAITING_PAYMENT, paymentMethod: PaymentMethod.RAZORPAY },
        });
      }
      await tx.payment.create({
        data: {
          orderId: order.id,
          provider: PaymentMethod.RAZORPAY,
          providerOrderId: rzpOrder.id,
          attemptNumber,
          amount: Number(order.totalAmount),
          currency: order.currency || 'INR',
          status: PaymentStatus.CREATED,
        },
      });
    });

    return {
      success: true,
      orderId: order.id,
      orderNumber: order.orderNumber,
      accessToken: this.generateOrderAccessToken(order.id, order.orderNumber),
      keyId: this.keyId,
      razorpayOrderId: rzpOrder.id,
      amountPaise,
      amount: Number(order.totalAmount),
      currency: order.currency || 'INR',
      lineItemsTotalPaise,
      customerPrefill: {
        name: order.customerName === 'Magic Checkout Customer' ? '' : order.customerName,
        email: order.customerEmail === 'magic-pending@santharisingh.com' ? '' : order.customerEmail,
        contact: order.customerPhone || '',
      },
      items: order.items,
    };
  }

  /**
   * POST /api/payments/razorpay/magic/verify
   * Verifies Razorpay signature (Prepaid) OR fetches authoritative COD order state from Razorpay,
   * syncs Magic Checkout's captured customer name/phone/email/shipping address, and commits stock.
   */
  async verifyMagicCheckout(dto: VerifyMagicCheckoutDto) {
    const payment = await this.prisma.payment.findFirst({
      where: { providerOrderId: dto.razorpay_order_id },
      include: { order: true },
    });
    if (!payment || payment.orderId !== dto.orderId) {
      throw new NotFoundException('Matching Razorpay Magic order not found.');
    }

    const accessToken = this.generateOrderAccessToken(payment.order.id, payment.order.orderNumber);

    if (
      payment.status === PaymentStatus.CAPTURED ||
      payment.order.status === OrderStatus.PAID
    ) {
      return {
        verified: true,
        alreadyCaptured: true,
        orderId: payment.order.id,
        orderNumber: payment.order.orderNumber,
        accessToken,
      };
    }

    const remoteOrder = await this.fetchRemoteRazorpayOrder(dto.razorpay_order_id);
    const remoteCust = remoteOrder?.customer_details || {};
    const remoteAddr = remoteCust?.shipping_address || remoteCust?.billing_address || {};

    const syncedCustomerUpdates: Record<string, any> = {};
    if (remoteCust?.name) syncedCustomerUpdates.customerName = sanitizePlainText(remoteCust.name);
    if (remoteCust?.email) syncedCustomerUpdates.customerEmail = String(remoteCust.email).toLowerCase().trim();
    if (remoteCust?.contact) syncedCustomerUpdates.customerPhone = sanitizePlainText(remoteCust.contact);
    if (remoteAddr?.line1 || remoteAddr?.zipcode) {
      syncedCustomerUpdates.shippingAddress = {
        line1: sanitizePlainText(remoteAddr.line1 || ''),
        line2: sanitizePlainText(remoteAddr.line2 || ''),
        city: sanitizePlainText(remoteAddr.city || ''),
        state: sanitizePlainText(remoteAddr.state || ''),
        postalCode: sanitizePlainText(remoteAddr.zipcode || ''),
        country: sanitizePlainText(remoteAddr.country === 'in' ? 'India' : remoteAddr.country || 'India'),
      };
    }

    // Prepaid flow: verify cryptographic HMAC-SHA256 signature
    if (dto.razorpay_payment_id && dto.razorpay_signature) {
      const valid = this.verifySignature(
        dto.razorpay_order_id,
        dto.razorpay_payment_id,
        dto.razorpay_signature,
      );
      if (!valid) {
        await this.prisma.payment.update({
          where: { id: payment.id },
          data: { status: PaymentStatus.FAILED, failureReason: 'Invalid Razorpay signature.' },
        });
        throw new BadRequestException('Payment signature verification failed.');
      }

      const finalAmount =
        remoteOrder?.amount && Number(remoteOrder.amount) > 0
          ? Number((Number(remoteOrder.amount) / 100).toFixed(2))
          : Number(payment.amount);

      const updatedOrder = await this.prisma.$transaction(async (tx) => {
        await tx.payment.update({
          where: { id: payment.id },
          data: {
            providerPaymentId: dto.razorpay_payment_id,
            providerSignature: dto.razorpay_signature,
            paymentMode: dto.payment_mode || 'RAZORPAY_MAGIC',
            amount: finalAmount,
            status: PaymentStatus.CAPTURED,
            verifiedAt: new Date(),
            rawPayload: remoteOrder ? { status: remoteOrder.status, method: dto.payment_mode || 'prepaid' } : undefined,
          },
        });

        for (const item of payment.order.items) {
          await this.inventory.commitReservedStockTx(tx, item.variantId, item.quantity, payment.orderId);
        }

        if (payment.order.couponCode) {
          await tx.coupon.updateMany({
            where: { code: payment.order.couponCode },
            data: { usedCount: { increment: 1 } },
          });
        }

        return tx.order.update({
          where: { id: payment.orderId },
          data: {
            ...syncedCustomerUpdates,
            totalAmount: finalAmount,
            status: OrderStatus.PAID,
          },
        });
      });

      void this.mailer.sendOrderConfirmation({
        orderNumber: updatedOrder.orderNumber,
        customerName: updatedOrder.customerName,
        customerEmail: updatedOrder.customerEmail,
        subtotalAmount: Number(updatedOrder.subtotalAmount),
        discountAmount: Number(updatedOrder.discountAmount),
        shippingAmount: Number(updatedOrder.shippingAmount),
        totalAmount: Number(updatedOrder.totalAmount),
        paymentMethod: updatedOrder.paymentMethod,
        status: updatedOrder.status,
        items: updatedOrder.items as any,
      });

      return {
        verified: true,
        mode: 'PREPAID',
        orderId: updatedOrder.id,
        orderNumber: updatedOrder.orderNumber,
        accessToken,
      };
    }

    // Magic Checkout COD flow: confirm against authoritative Razorpay order record
    if (!remoteOrder) {
      throw new BadRequestException('Unable to confirm Magic Checkout COD order with Razorpay.');
    }

    const codFeeInr = remoteOrder.cod_fee ? Number(remoteOrder.cod_fee) / 100 : 0;
    const shipFeeInr = remoteOrder.shipping_fee ? Number(remoteOrder.shipping_fee) / 100 : 0;
    const finalCodAmount = Number(
      (
        Math.max(0, Number(payment.order.subtotalAmount) - Number(payment.order.discountAmount || 0)) +
        codFeeInr +
        shipFeeInr
      ).toFixed(2),
    );

    const updatedCodOrder = await this.prisma.$transaction(async (tx) => {
      await tx.payment.update({
        where: { id: payment.id },
        data: {
          provider: PaymentMethod.COD,
          paymentMode: 'MAGIC_COD',
          amount: finalCodAmount,
          status: PaymentStatus.AUTHORIZED,
          rawPayload: { cod_fee: codFeeInr, shipping_fee: shipFeeInr, rzp_status: remoteOrder.status },
        },
      });

      for (const item of payment.order.items) {
        await this.inventory.commitReservedStockTx(tx, item.variantId, item.quantity, payment.orderId);
      }

      if (payment.order.couponCode) {
        await tx.coupon.updateMany({
          where: { code: payment.order.couponCode },
          data: { usedCount: { increment: 1 } },
        });
      }

      return tx.order.update({
        where: { id: payment.orderId },
        data: {
          ...syncedCustomerUpdates,
          paymentMethod: PaymentMethod.COD,
          shippingAmount: Number((shipFeeInr + codFeeInr).toFixed(2)),
          totalAmount: finalCodAmount,
          status: OrderStatus.PROCESSING,
        },
      });
    });

    void this.mailer.sendOrderConfirmation({
      orderNumber: updatedCodOrder.orderNumber,
      customerName: updatedCodOrder.customerName,
      customerEmail: updatedCodOrder.customerEmail,
      subtotalAmount: Number(updatedCodOrder.subtotalAmount),
      discountAmount: Number(updatedCodOrder.discountAmount),
      shippingAmount: Number(updatedCodOrder.shippingAmount),
      totalAmount: Number(updatedCodOrder.totalAmount),
      paymentMethod: updatedCodOrder.paymentMethod,
      status: updatedCodOrder.status,
      items: updatedCodOrder.items as any,
    });

    return {
      verified: true,
      mode: 'COD',
      orderId: updatedCodOrder.id,
      orderNumber: updatedCodOrder.orderNumber,
      accessToken,
    };
  }

  /**
   * POST /api/payments/razorpay/magic/fail
   */
  async failMagicCheckout(dto: FailMagicCheckoutDto) {
    const payment = await this.prisma.payment.findFirst({
      where: { providerOrderId: dto.razorpay_order_id },
      include: { order: true },
    });
    if (!payment || payment.orderId !== dto.orderId) return { ok: true };
    if (payment.status === PaymentStatus.CAPTURED || payment.status === PaymentStatus.FAILED) {
      return { ok: true };
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.payment.update({
        where: { id: payment.id },
        data: {
          status: PaymentStatus.FAILED,
          failureReason: dto.reason || 'Payment cancelled or failed in Magic Checkout.',
        },
      });
      for (const item of payment.order.items) {
        await this.inventory.releaseReservedStockTx(
          tx,
          item.variantId,
          item.quantity,
          payment.orderId,
          'MAGIC_FAILED_RELEASE',
        );
      }
      await tx.order.update({
        where: { id: payment.orderId },
        data: { status: OrderStatus.CANCELLED },
      });
    });

    return {
      ok: true,
      orderId: payment.order.id,
      accessToken: this.generateOrderAccessToken(payment.order.id, payment.order.orderNumber),
    };
  }

  /**
   * POST /api/payments/razorpay/magic/shipping-info
   * Public Razorpay Magic Checkout Shipping Serviceability & COD API.
   */
  async handleMagicShippingInfo(body: any) {
    const settings = await this.prisma.adminSettings.findUnique({ where: { id: 'default' } });
    const codEnabled = settings?.codEnabled ?? true;
    const codFeePaise = codEnabled && settings ? Math.round(Number(settings.codFee || 0) * 100) : 0;
    const panIndiaFeePaise = settings ? Math.round(Number(settings.panIndiaShippingFee || 0) * 100) : 0;
    const intlFeePaise = settings ? Math.round(Number(settings.internationalShippingFee || 1490) * 100) : 149000;

    let orderSubtotal = 0;
    if (body?.razorpay_order_id) {
      const payment = await this.prisma.payment.findFirst({
        where: { providerOrderId: String(body.razorpay_order_id) },
        include: { order: true },
      });
      orderSubtotal = payment?.order ? Number(payment.order.subtotalAmount) : 0;
    }

    const freeThreshold = settings ? Number(settings.freeShippingThreshold || 0) : 0;
    const isFreeEligible = orderSubtotal === 0 || orderSubtotal >= freeThreshold;

    const inputAddresses: any[] = Array.isArray(body?.addresses) ? body.addresses : [];
    const addresses = inputAddresses.map((addr, idx) => {
      const countryRaw = String(addr?.country || 'IN').toUpperCase();
      const isIndia = countryRaw === 'IN' || countryRaw === 'IND' || countryRaw === 'INDIA';

      const shippingFee = isIndia ? (isFreeEligible ? 0 : panIndiaFeePaise) : intlFeePaise;
      const allowCod = isIndia && codEnabled;

      return {
        id: String(addr?.id ?? idx),
        zipcode: String(addr?.zipcode || ''),
        state_code: String(addr?.state_code || ''),
        country: String(addr?.country || 'IN'),
        shipping_methods: [
          {
            id: isIndia ? 'santhari-pan-india' : 'santhari-intl-air',
            name: isIndia ? 'Pan-India Express Delivery (3–5 days)' : 'International Air Express (7–12 days)',
            description:
              shippingFee === 0
                ? 'Free shipping from Santhari Ayurveda GMP facility'
                : 'Tracked insured dispatch',
            serviceable: true,
            shipping_fee: shippingFee,
            cod: allowCod,
            cod_fee: allowCod ? codFeePaise : 0,
          },
        ],
      };
    });

    return { addresses };
  }

  /**
   * POST /api/payments/razorpay/magic/promotions
   * Public Razorpay Magic Checkout Get Promotions API.
   */
  async handleMagicPromotions(body: any) {
    const cartAmountPaise = Number(body?.cart?.cart_amount || body?.amount || 0);
    const now = new Date();
    const coupons = await this.prisma.coupon.findMany({
      where: { isActive: true },
      orderBy: { discountValue: 'desc' },
    });

    const promotions = coupons
      .filter((c) => (!c.startsAt || c.startsAt <= now) && (!c.expiresAt || c.expiresAt >= now))
      .filter((c) => !c.usageLimit || c.usedCount < c.usageLimit)
      .filter((c) => !c.minOrderAmount || cartAmountPaise === 0 || cartAmountPaise >= Math.round(Number(c.minOrderAmount) * 100))
      .map((c) => ({
        code: c.code,
        title:
          c.discountType === DiscountType.PERCENTAGE
            ? `${c.discountValue}% Off with ${c.code}`
            : `₹${c.discountValue} Off with ${c.code}`,
        description: c.description || 'Applicable on Yakrit Medh Mukti Tablets',
        discount_type: c.discountType === DiscountType.PERCENTAGE ? 'percentage' : 'fixed_amount',
        discount_value:
          c.discountType === DiscountType.PERCENTAGE
            ? Number(c.discountValue)
            : Math.round(Number(c.discountValue) * 100),
        minimum_order_value: c.minOrderAmount ? Math.round(Number(c.minOrderAmount) * 100) : 0,
      }));

    return { promotions };
  }

  /**
   * POST /api/payments/razorpay/magic/apply-promotion
   * Public Razorpay Magic Checkout Apply Promotion API.
   */
  async handleMagicApplyPromotion(body: any) {
    const code = String(body?.code || '').trim().toUpperCase();
    const cartAmountPaise = Number(body?.cart_amount || body?.amount || 0);
    const subtotalInr = cartAmountPaise > 0 ? cartAmountPaise / 100 : 0;

    if (!code) {
      return { success: false, message: 'Coupon code is required.' };
    }

    try {
      const { coupon, discountAmount } = await this.coupons.validateAndCalculate(code, subtotalInr);
      return {
        success: true,
        code: coupon?.code || code,
        discount_amount: Math.round(Number(discountAmount) * 100),
        message: `Coupon ${coupon?.code || code} applied`,
      };
    } catch (err: any) {
      return {
        success: false,
        message: err?.message || 'Invalid or ineligible coupon code.',
      };
    }
  }

  /**
   * POST /api/payments/razorpay/magic/abandoned
   * Public Razorpay Magic Checkout Abandoned Checkout Webhook.
   * Captures abandoned cart/contact/UTM signals for recovery & analytics.
   */
  async handleMagicAbandoned(body: any) {
    const clean = (val: unknown, max: number) => sanitizePlainText(String(val ?? '').trim()).slice(0, max);
    const email = clean(body?.email, 160).toLowerCase();
    const phone = clean(body?.phone, 32);
    const cartToken = clean(body?.cart_token, 128);
    const sessionToken = clean(body?.token, 128);
    const razorpayOrderId = clean(body?.razorpay_order_id || body?.order_id, 128);
    const abandonedUrl = clean(body?.abandoned_checkout_url, 500);
    const currency = clean(body?.currency || 'INR', 10);

    try {
      await this.prisma.auditLog.create({
        data: {
          actorEmail: email || 'abandoned-guest@razorpay.magic',
          action: 'MAGIC_CHECKOUT_ABANDONED',
          entityType: 'AbandonedCheckout',
          entityId: razorpayOrderId || cartToken || sessionToken || null,
          details: {
            email: email || null,
            phone: phone || null,
            cartToken: cartToken || null,
            token: sessionToken || null,
            razorpayOrderId: razorpayOrderId || null,
            abandonedCheckoutUrl: abandonedUrl || null,
            currency,
            utmParameters:
              body?.utm_parameters && typeof body.utm_parameters === 'object'
                ? body.utm_parameters
                : null,
            lineItems: Array.isArray(body?.line_items) ? body.line_items.slice(0, 20) : [],
          } as any,
        },
      });
    } catch (err: any) {
      this.logger.warn(`Failed to log abandoned Magic Checkout webhook: ${err?.message || err}`);
    }

    this.logger.log(
      `Magic Abandoned Checkout captured: email=${email || 'n/a'} phone=${phone || 'n/a'} token=${cartToken || sessionToken || 'n/a'}`,
    );

    return {
      ok: true,
      status: 'received',
    };
  }
}
