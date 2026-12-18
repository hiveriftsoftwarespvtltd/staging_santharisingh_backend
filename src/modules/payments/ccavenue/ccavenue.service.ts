import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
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
import { AuditService } from '../../../common/services/audit.service';
import { MailerService } from '../../../common/services/mailer.service';
import { AuthUserPayload } from '../../../common/decorators/current-user.decorator';
import { sanitizePlainText } from '../../../common/utils/sanitize.util';
import { CcavenueConfigService } from './ccavenue.config';
import {
  decryptCcavenuePayload,
  encryptCcavenuePayload,
  parseCcavenueResponse,
  redactCcavenuePayload,
  serializeCcavenueParams,
} from './ccavenue.crypto';
import { InitiateCcavenuePaymentDto } from './dto/initiate-ccavenue-payment.dto';
import {
  CcavenueInitiationResult,
  CcavenueRequestParams,
  CcavenueResponseParams,
} from './interfaces/ccavenue.interface';

@Injectable()
export class CcavenueService {
  private readonly logger = new Logger(CcavenueService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ccaConfig: CcavenueConfigService,
    private readonly config: ConfigService,
    private readonly coupons: CouponsService,
    private readonly inventory: InventoryService,
    private readonly shipping: ShippingService,
    private readonly audit: AuditService,
    private readonly mailer: MailerService,
  ) {}

  /**
   * Generates an unguessable HMAC-SHA256 guest order-access token bound to orderId + orderNumber.
   */
  generateOrderAccessToken(orderId: string, orderNumber: string): string {
    const secret = this.config.get<string>('JWT_SECRET') || 'fallback-dev-only-secret';
    return crypto
      .createHmac('sha256', `${secret}:ccav-order-access`)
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

  /**
   * Builds and AES-128-CBC encrypts the CCAvenue Non-Seamless Hosted Checkout payload.
   */
  buildEncryptedInitiation(
    order: any,
    providerOrderId: string,
    paymentAttemptId: string,
    originContext?: { frontendOrigin?: string; backendHost?: string },
  ): CcavenueInitiationResult {
    this.ccaConfig.assertConfigured();
    const addr: any = order.shippingAddress || {};
    const { redirectUrl, cancelUrl } = this.ccaConfig.resolveCallbackUrls(
      originContext?.backendHost,
    );
    const resolvedFrontendOrigin = this.ccaConfig.resolveFrontendBaseUrl(
      originContext?.frontendOrigin,
    );

    const params: CcavenueRequestParams = {
      merchant_id: this.ccaConfig.merchantId,
      order_id: providerOrderId,
      currency: order.currency || 'INR',
      amount: Number(order.totalAmount).toFixed(2),
      redirect_url: redirectUrl,
      cancel_url: cancelUrl,
      language: 'EN',
      billing_name: sanitizePlainText(order.customerName || ''),
      billing_address: sanitizePlainText(addr.line1 || ''),
      billing_city: sanitizePlainText(addr.city || ''),
      billing_state: sanitizePlainText(addr.state || ''),
      billing_zip: sanitizePlainText(addr.postalCode || ''),
      billing_country: sanitizePlainText(addr.country || 'India'),
      billing_tel: sanitizePlainText(order.customerPhone || ''),
      billing_email: String(order.customerEmail || '').trim(),
      delivery_name: sanitizePlainText(order.customerName || ''),
      delivery_address: sanitizePlainText([addr.line1, addr.line2].filter(Boolean).join(', ')),
      delivery_city: sanitizePlainText(addr.city || ''),
      delivery_state: sanitizePlainText(addr.state || ''),
      delivery_zip: sanitizePlainText(addr.postalCode || ''),
      delivery_country: sanitizePlainText(addr.country || 'India'),
      delivery_tel: sanitizePlainText(order.customerPhone || ''),
      merchant_param1: order.orderNumber,
      merchant_param2: order.id,
      merchant_param3: resolvedFrontendOrigin,
    };

    const serialized = serializeCcavenueParams(params);
    const encRequest = encryptCcavenuePayload(serialized, this.ccaConfig.workingKey);
    const accessToken = this.generateOrderAccessToken(order.id, order.orderNumber);

    return {
      success: true,
      orderId: order.id,
      orderNumber: order.orderNumber,
      accessToken,
      paymentAttemptId,
      paymentUrl: this.ccaConfig.transactionUrl,
      encRequest,
      accessCode: this.ccaConfig.accessCode,
      mode: this.ccaConfig.mode,
      amount: Number(order.totalAmount),
      currency: order.currency || 'INR',
    };
  }

  /**
   * POST /api/payments/ccavenue/initiate
   * Validates product/variant, stock, pricing, coupon & shipping server-side,
   * creates or reuses an eligible pending order + unique payment attempt, and encrypts CCAvenue request.
   */
  async initiatePayment(
    dto: InitiateCcavenuePaymentDto,
    user?: AuthUserPayload,
    headerSessionToken?: string,
    headerIdempotencyKey?: string,
    originContext?: { frontendOrigin?: string; backendHost?: string },
  ): Promise<CcavenueInitiationResult> {
    this.ccaConfig.assertConfigured();

    // Case 1: Retry payment for an existing eligible unpaid order
    if (dto.retryOrderId) {
      return this.retryOrderPayment(dto.retryOrderId, dto.accessToken, user, originContext);
    }

    const idempotencyKey =
      (dto.idempotencyKey || headerIdempotencyKey || '').trim().length >= 8
        ? (dto.idempotencyKey || headerIdempotencyKey || '').trim()
        : crypto.randomUUID();

    // Case 2: Idempotency replay protection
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
        throw new BadRequestException('This order has already been paid and confirmed.');
      }
      const openAttempt = existingOrder.payments.find(
        (p) => p.provider === PaymentMethod.CCAVENUE && p.status === PaymentStatus.CREATED,
      );
      if (openAttempt && openAttempt.providerOrderId) {
        return this.buildEncryptedInitiation(
          existingOrder,
          openAttempt.providerOrderId,
          openAttempt.id,
          originContext,
        );
      }
      return this.createRetryAttemptForOrder(existingOrder, originContext);
    }

    // Case 3: New order creation with server-side validation
    if (
      !dto.customerName ||
      !dto.customerEmail ||
      !dto.customerPhone ||
      !dto.shippingAddress
    ) {
      throw new BadRequestException(
        'Customer name, email, mobile number, and full shipping address are required.',
      );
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
        throw new BadRequestException('Your cart is empty.');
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
    const couponToUse = dto.couponCode || cartCoupon;
    const { coupon, discountAmount } = await this.coupons.validateAndCalculate(
      couponToUse,
      subtotalAmount,
    );

    const afterDiscount = Math.max(0, subtotalAmount - discountAmount);
    const shippingQuote = await this.shipping.calculateShipping(
      region,
      afterDiscount,
      dto.shippingAddress.postalCode,
    );
    const shippingAmount = Number(shippingQuote.shippingAmount || 0);
    const totalAmount = Number((afterDiscount + shippingAmount).toFixed(2));

    if (totalAmount <= 0) {
      throw new BadRequestException('Payable order amount must be greater than zero.');
    }

    const orderNumber = `SA-${Date.now().toString().slice(-6)}-${crypto
      .randomBytes(2)
      .toString('hex')
      .toUpperCase()}`;

    const { order, payment } = await this.prisma.$transaction(async (tx) => {
      const createdOrder = await tx.order.create({
        data: {
          orderNumber,
          userId: user?.sub ?? null,
          customerName: sanitizePlainText(dto.customerName!),
          customerEmail: dto.customerEmail!.toLowerCase().trim(),
          customerPhone: sanitizePlainText(dto.customerPhone!),
          shippingAddress: {
            line1: sanitizePlainText(dto.shippingAddress!.line1),
            line2: dto.shippingAddress!.line2 ? sanitizePlainText(dto.shippingAddress!.line2) : '',
            city: sanitizePlainText(dto.shippingAddress!.city),
            state: sanitizePlainText(dto.shippingAddress!.state),
            postalCode: sanitizePlainText(dto.shippingAddress!.postalCode),
            country: sanitizePlainText(dto.shippingAddress!.country || 'India'),
          },
          region,
          status: OrderStatus.AWAITING_PAYMENT,
          paymentMethod: PaymentMethod.CCAVENUE,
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
            region,
            estimatedDeliveryDays: shippingQuote.estimatedDeliveryDays,
            status: ShipmentStatus.PENDING,
          },
        },
      });

      for (const item of itemsPayload) {
        await this.inventory.reserveStockTx(tx, item.variantId, item.quantity, createdOrder.id);
      }

      const createdPayment = await tx.payment.create({
        data: {
          orderId: createdOrder.id,
          provider: PaymentMethod.CCAVENUE,
          providerOrderId: orderNumber,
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

    this.logger.log(`CCAvenue initiation created: order=${order.orderNumber} attempt=1`);
    return this.buildEncryptedInitiation(order, payment.providerOrderId!, payment.id, originContext);
  }

  private async retryOrderPayment(
    orderIdOrNumber: string,
    accessToken: string | undefined,
    user?: AuthUserPayload,
    originContext?: { frontendOrigin?: string; backendHost?: string },
  ): Promise<CcavenueInitiationResult> {
    const isObjectId = /^[a-f0-9]{24}$/i.test(orderIdOrNumber);
    const order = await this.prisma.order.findFirst({
      where: isObjectId ? { id: orderIdOrNumber } : { orderNumber: orderIdOrNumber },
      include: { payments: { orderBy: { createdAt: 'desc' } } },
    });
    if (!order) throw new NotFoundException('Order not found for payment retry.');

    this.assertOrderReadAccess(order, accessToken, user);

    if (
      order.status === OrderStatus.PAID ||
      order.status === OrderStatus.PROCESSING ||
      order.status === OrderStatus.SHIPPED ||
      order.status === OrderStatus.DELIVERED ||
      order.status === OrderStatus.REFUNDED
    ) {
      throw new BadRequestException('Order is already confirmed or settled and cannot be retried.');
    }

    const hasCaptured = order.payments.some((p) => p.status === PaymentStatus.CAPTURED);
    if (hasCaptured) {
      throw new BadRequestException('A verified payment already exists for this order.');
    }

    const hasInFlight = order.payments.some((p) => p.status === PaymentStatus.AUTHORIZED);
    if (hasInFlight) {
      throw new BadRequestException(
        'An earlier payment attempt is still awaiting bank confirmation. Please check pending status before retrying.',
      );
    }

    return this.createRetryAttemptForOrder(order, originContext);
  }

  private async createRetryAttemptForOrder(
    order: any,
    originContext?: { frontendOrigin?: string; backendHost?: string },
  ): Promise<CcavenueInitiationResult> {
    const attemptNumber = (order.payments?.length || 0) + 1;
    const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
    const providerOrderId = `${order.orderNumber}-R${attemptNumber}${suffix}`;

    const payment = await this.prisma.$transaction(async (tx) => {
      // If order was marked CANCELLED by an earlier failed/aborted attempt, re-reserve stock cleanly
      if (order.status === OrderStatus.CANCELLED) {
        for (const item of order.items) {
          await this.inventory.reserveStockTx(tx, item.variantId, item.quantity, order.id);
        }
        await tx.order.update({
          where: { id: order.id },
          data: { status: OrderStatus.AWAITING_PAYMENT, paymentMethod: PaymentMethod.CCAVENUE },
        });
      }

      return tx.payment.create({
        data: {
          orderId: order.id,
          provider: PaymentMethod.CCAVENUE,
          providerOrderId,
          attemptNumber,
          amount: Number(order.totalAmount),
          currency: order.currency || 'INR',
          status: PaymentStatus.CREATED,
        },
      });
    });

    this.logger.log(
      `CCAvenue retry attempt created: order=${order.orderNumber} attempt=${attemptNumber}`,
    );
    return this.buildEncryptedInitiation(order, providerOrderId, payment.id, originContext);
  }

  /**
   * POST /api/payments/ccavenue/callback & /cancel
   * Decrypts encResp, validates merchant, order, amount & currency, prevents replay/downgrades,
   * and returns safe frontend redirect URL.
   */
  async handleCallback(
    encResp: string | undefined,
    source: 'callback' | 'cancel' = 'callback',
  ): Promise<{ outcome: string; redirectUrl: string; orderNumber?: string }> {
    const frontendBase = this.ccaConfig.frontendBaseUrl;

    if (!encResp || !this.ccaConfig.isConfigured) {
      this.logger.warn(`CCAvenue ${source} received missing encResp or unconfigured gateway.`);
      return {
        outcome: 'FAILED',
        redirectUrl: `${frontendBase}/payment/failed?reason=invalid_callback`,
      };
    }

    let parsed: CcavenueResponseParams;
    try {
      const decrypted = decryptCcavenuePayload(encResp, this.ccaConfig.workingKey);
      parsed = parseCcavenueResponse(decrypted);
    } catch {
      this.logger.warn(`CCAvenue ${source} payload decryption failed (possible tampering).`);
      return {
        outcome: 'FAILED',
        redirectUrl: `${frontendBase}/payment/failed?reason=decryption_failed`,
      };
    }

    const providerOrderId = (parsed.order_id || '').trim();
    if (!providerOrderId) {
      this.logger.warn(`CCAvenue ${source} missing order_id in decrypted response.`);
      return {
        outcome: 'FAILED',
        redirectUrl: `${frontendBase}/payment/failed?reason=missing_order_id`,
      };
    }

    const payment = await this.prisma.payment.findFirst({
      where: { providerOrderId },
      include: { order: true },
    });

    const targetFrontendBase = this.ccaConfig.resolveFrontendBaseUrl(parsed.merchant_param3);

    if (!payment || !payment.order) {
      this.logger.warn(`CCAvenue ${source} unknown payment order_id=${providerOrderId}`);
      return {
        outcome: 'FAILED',
        redirectUrl: `${targetFrontendBase}/payment/failed?reason=unknown_order`,
      };
    }

    const accessToken = this.generateOrderAccessToken(payment.order.id, payment.order.orderNumber);
    const tokenQuery = `orderId=${encodeURIComponent(payment.order.id)}&token=${encodeURIComponent(
      accessToken,
    )}`;

    // Never allow a late/stale failure or cancel callback to downgrade a confirmed order
    if (
      payment.status === PaymentStatus.CAPTURED ||
      payment.order.status === OrderStatus.PAID ||
      payment.order.status === OrderStatus.PROCESSING ||
      payment.order.status === OrderStatus.SHIPPED ||
      payment.order.status === OrderStatus.DELIVERED
    ) {
      this.logger.log(
        `CCAvenue idempotent callback ignored for already paid order=${payment.order.orderNumber}`,
      );
      return {
        outcome: 'SUCCESS',
        orderNumber: payment.order.orderNumber,
        redirectUrl: `${targetFrontendBase}/payment/success?${tokenQuery}`,
      };
    }

    // Validate optional merchant_id & currency if provided in CCAvenue response
    if (parsed.merchant_id && parsed.merchant_id.trim() !== this.ccaConfig.merchantId) {
      this.logger.error(`CCAvenue merchant_id mismatch on order=${payment.order.orderNumber}`);
      await this.markAttemptFailed(payment, 'Gateway merchant_id mismatch.', parsed);
      return {
        outcome: 'FAILED',
        orderNumber: payment.order.orderNumber,
        redirectUrl: `${targetFrontendBase}/payment/failed?${tokenQuery}`,
      };
    }

    if (
      parsed.currency &&
      parsed.currency.trim().toUpperCase() !== (payment.currency || 'INR').toUpperCase()
    ) {
      this.logger.error(`CCAvenue currency mismatch on order=${payment.order.orderNumber}`);
      await this.markAttemptFailed(payment, 'Gateway currency mismatch.', parsed);
      return {
        outcome: 'FAILED',
        orderNumber: payment.order.orderNumber,
        redirectUrl: `${targetFrontendBase}/payment/failed?${tokenQuery}`,
      };
    }

    const rawGatewayStatus = (parsed.order_status || '').trim();
    const safePayload = redactCcavenuePayload(parsed);

    if (rawGatewayStatus === 'Success') {
      const paidAmount = Number(parsed.amount || parsed.mer_amount || 0);
      if (Number.isNaN(paidAmount) || Math.abs(paidAmount - Number(payment.amount)) > 0.01) {
        this.logger.error(
          `CCAvenue amount mismatch on order=${payment.order.orderNumber}: expected=${payment.amount} got=${paidAmount}`,
        );
        await this.markAttemptFailed(
          payment,
          `Amount mismatch: expected ${payment.amount}, received ${paidAmount}`,
          safePayload,
        );
        return {
          outcome: 'FAILED',
          orderNumber: payment.order.orderNumber,
          redirectUrl: `${targetFrontendBase}/payment/failed?${tokenQuery}`,
        };
      }

      const trackingId =
        parsed.tracking_id?.trim() || `ccav_${crypto.randomBytes(6).toString('hex')}`;
      await this.captureVerifiedPayment(payment, trackingId, parsed, safePayload);

      return {
        outcome: 'SUCCESS',
        orderNumber: payment.order.orderNumber,
        redirectUrl: `${targetFrontendBase}/payment/success?${tokenQuery}`,
      };
    }

    if (rawGatewayStatus === 'Aborted' || (source === 'cancel' && !rawGatewayStatus)) {
      await this.markAttemptCancelled(
        payment,
        parsed.failure_message || parsed.status_message || 'Payment cancelled by customer.',
        safePayload,
      );
      return {
        outcome: 'CANCELLED',
        orderNumber: payment.order.orderNumber,
        redirectUrl: `${targetFrontendBase}/payment/cancelled?${tokenQuery}`,
      };
    }

    if (
      rawGatewayStatus === 'Timeout' ||
      rawGatewayStatus === 'Pending' ||
      rawGatewayStatus === 'Awaited' ||
      rawGatewayStatus === 'Initiated'
    ) {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: PaymentStatus.AUTHORIZED,
          providerPaymentId: parsed.tracking_id?.trim() || payment.providerPaymentId,
          bankRefNo: parsed.bank_ref_no?.trim() || payment.bankRefNo,
          paymentMode: parsed.payment_mode?.trim() || payment.paymentMode,
          rawPayload: safePayload as any,
        },
      });
      return {
        outcome: 'PENDING',
        orderNumber: payment.order.orderNumber,
        redirectUrl: `${targetFrontendBase}/payment/pending?${tokenQuery}`,
      };
    }

    await this.markAttemptFailed(
      payment,
      parsed.failure_message ||
        parsed.status_message ||
        `Gateway returned ${rawGatewayStatus || 'Failure'}`,
      safePayload,
    );

    return {
      outcome: 'FAILED',
      orderNumber: payment.order.orderNumber,
      redirectUrl: `${targetFrontendBase}/payment/failed?${tokenQuery}`,
    };
  }

  private async captureVerifiedPayment(
    payment: any,
    trackingId: string,
    parsed: CcavenueResponseParams,
    safePayload: Record<string, any>,
  ) {
    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      // Check current payment status inside transaction to enforce idempotency
      const fresh = await tx.payment.findUnique({ where: { id: payment.id } });
      if (fresh?.status === PaymentStatus.CAPTURED) {
        return payment.order;
      }

      await tx.payment.update({
        where: { id: payment.id },
        data: {
          providerPaymentId: trackingId,
          bankRefNo: parsed.bank_ref_no?.trim() || null,
          paymentMode: parsed.payment_mode?.trim() || null,
          status: PaymentStatus.CAPTURED,
          failureReason: null,
          verifiedAt: new Date(),
          rawPayload: safePayload as any,
        },
      });

      const orderBefore = await tx.order.findUnique({ where: { id: payment.orderId } });
      if (orderBefore && orderBefore.status !== OrderStatus.PAID) {
        for (const item of payment.order.items) {
          await this.inventory.commitReservedStockTx(
            tx,
            item.variantId,
            item.quantity,
            payment.orderId,
          );
        }
        if (payment.order.couponCode) {
          await tx.coupon.updateMany({
            where: { code: payment.order.couponCode },
            data: { usedCount: { increment: 1 } },
          });
        }
      }

      return tx.order.update({
        where: { id: payment.orderId },
        data: { status: OrderStatus.PAID },
      });
    });

    this.logger.log(
      `CCAvenue payment CAPTURED: order=${updatedOrder.orderNumber} trackingId=${trackingId}`,
    );

    void this.mailer.sendOrderConfirmation({
      orderNumber: updatedOrder.orderNumber,
      customerName: updatedOrder.customerName,
      customerEmail: updatedOrder.customerEmail,
      totalAmount: Number(updatedOrder.totalAmount),
      paymentMethod: updatedOrder.paymentMethod,
      status: updatedOrder.status,
    });
  }

  private async markAttemptCancelled(payment: any, reason: string, safePayload: Record<string, any>) {
    if (payment.status === PaymentStatus.CAPTURED || payment.status === PaymentStatus.CANCELLED) {
      return;
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.payment.update({
        where: { id: payment.id },
        data: {
          status: PaymentStatus.CANCELLED,
          failureReason: reason,
          rawPayload: safePayload as any,
        },
      });
      if (payment.order.status === OrderStatus.AWAITING_PAYMENT) {
        for (const item of payment.order.items) {
          await this.inventory.releaseReservedStockTx(
            tx,
            item.variantId,
            item.quantity,
            payment.orderId,
            'PAYMENT_CANCELLED_RELEASE',
          );
        }
        await tx.order.update({
          where: { id: payment.orderId },
          data: { status: OrderStatus.CANCELLED },
        });
      }
    });
  }

  private async markAttemptFailed(payment: any, reason: string, safePayload: Record<string, any>) {
    if (payment.status === PaymentStatus.CAPTURED || payment.status === PaymentStatus.FAILED) {
      return;
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.payment.update({
        where: { id: payment.id },
        data: {
          status: PaymentStatus.FAILED,
          failureReason: reason,
          rawPayload: safePayload as any,
        },
      });
      if (payment.order.status === OrderStatus.AWAITING_PAYMENT) {
        for (const item of payment.order.items) {
          await this.inventory.releaseReservedStockTx(
            tx,
            item.variantId,
            item.quantity,
            payment.orderId,
            'PAYMENT_FAILED_RELEASE',
          );
        }
        await tx.order.update({
          where: { id: payment.orderId },
          data: { status: OrderStatus.CANCELLED },
        });
      }
    });
  }

  /**
   * GET /api/payments/status/:orderId
   * Authoritative payment & order status lookup protected by guest HMAC token or user/admin JWT.
   */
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

  /**
   * POST /api/admin/payments/:id/reconcile
   * Queries CCAvenue's official orderStatusTracker API (when enabled on merchant account)
   * and safely reconciles payment & order state.
   */
  async reconcilePaymentWithCcavenue(paymentId: string, actor: AuthUserPayload) {
    if (actor.role !== UserRole.ADMIN && actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException();
    }
    this.ccaConfig.assertConfigured();

    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: { order: true },
    });
    if (!payment || !payment.order) {
      throw new NotFoundException('Payment transaction not found.');
    }
    if (payment.provider !== PaymentMethod.CCAVENUE) {
      throw new BadRequestException('Reconciliation is only supported for CCAvenue transactions.');
    }
    if (!payment.providerOrderId) {
      throw new BadRequestException('Missing CCAvenue order reference on payment record.');
    }

    const requestJson = JSON.stringify({
      order_no: payment.providerOrderId,
      ...(payment.providerPaymentId ? { reference_no: payment.providerPaymentId } : {}),
    });

    const encRequest = encryptCcavenuePayload(requestJson, this.ccaConfig.workingKey);
    const body = new URLSearchParams({
      enc_request: encRequest,
      access_code: this.ccaConfig.accessCode,
      command: 'orderStatusTracker',
      request_type: 'JSON',
      response_type: 'JSON',
      version: '1.2',
    }).toString();

    let rawText = '';
    try {
      const response = await fetch(this.ccaConfig.statusApiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      rawText = await response.text();
    } catch (err: any) {
      throw new BadRequestException(
        `Unable to reach CCAvenue Status API: ${err?.message || 'Network error'}`,
      );
    }

    const parsedResp = Object.fromEntries(new URLSearchParams(rawText).entries());
    if (parsedResp.status === '1' || !parsedResp.enc_response) {
      throw new BadRequestException(
        parsedResp.enc_error_code
          ? `CCAvenue Status API returned error (${parsedResp.enc_error_code}). Ensure orderStatusTracker API & server IP are whitelisted in CCAvenue Merchant Dashboard.`
          : 'CCAvenue Status API is not enabled or rejected the status check for this merchant account.',
      );
    }

    let statusData: any;
    try {
      const decrypted = decryptCcavenuePayload(parsedResp.enc_response, this.ccaConfig.workingKey);
      statusData = JSON.parse(decrypted);
    } catch {
      throw new BadRequestException('Unable to decrypt or parse CCAvenue Status API response.');
    }

    const orderResult = statusData?.Order_Status_Result || statusData;
    const remoteStatus = String(orderResult?.order_status || '').trim();
    const safePayload = redactCcavenuePayload(orderResult || {});

    if (remoteStatus === 'Success') {
      const trackingId =
        String(orderResult?.reference_no || orderResult?.order_bank_ref_no || '').trim() ||
        payment.providerPaymentId ||
        `ccav_rec_${crypto.randomBytes(4).toString('hex')}`;
      await this.captureVerifiedPayment(
        payment,
        trackingId,
        {
          bank_ref_no: orderResult?.order_bank_ref_no,
          payment_mode: orderResult?.order_card_name,
        },
        safePayload,
      );
    } else if (remoteStatus === 'Failure' || remoteStatus === 'Unsuccessful') {
      await this.markAttemptFailed(
        payment,
        orderResult?.order_bank_response || 'Reconciled as Failed from CCAvenue',
        safePayload,
      );
    } else if (remoteStatus === 'Aborted') {
      await this.markAttemptCancelled(payment, 'Reconciled as Aborted from CCAvenue', safePayload);
    }

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'RECONCILE_CCAVENUE_PAYMENT',
      entityType: 'Payment',
      entityId: payment.id,
      details: { orderNumber: payment.order.orderNumber, remoteStatus },
    });

    return {
      reconciled: true,
      remoteStatus,
      orderNumber: payment.order.orderNumber,
    };
  }
}
