import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrderStatus, PaymentMethod, PaymentStatus, UserRole } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { AuditService } from '../../common/services/audit.service';
import { MailerService } from '../../common/services/mailer.service';
import { AuthUserPayload } from '../../common/decorators/current-user.decorator';

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly inventory: InventoryService,
    private readonly audit: AuditService,
    private readonly mailer: MailerService,
  ) {}

  get isTestMode(): boolean {
    return this.config.get<boolean>('RAZORPAY_TEST_MODE') ?? false;
  }

  get ccavenueMode(): 'production' | 'test' {
    return this.config.get<'production' | 'test'>('CCAVENUE_MODE') || 'production';
  }

  private get ccavenueMerchantId(): string {
    return this.config.get<string>('CCAVENUE_MERCHANT_ID') || '';
  }

  private get ccavenueAccessCode(): string {
    return this.config.get<string>('CCAVENUE_ACCESS_CODE') || '';
  }

  private get ccavenueWorkingKey(): string {
    return this.config.get<string>('CCAVENUE_WORKING_KEY') || '';
  }

  private get ccavenueGatewayUrl(): string {
    return this.ccavenueMode === 'production'
      ? 'https://secure.ccavenue.com/transaction/transaction.do?command=initiateTransaction'
      : 'https://test.ccavenue.com/transaction/transaction.do?command=initiateTransaction';
  }

  private get keyId(): string {
    return this.config.get<string>('RAZORPAY_KEY_ID') || 'rzp_test_himalibuti_demo';
  }

  private get keySecret(): string {
    return this.config.get<string>('RAZORPAY_KEY_SECRET') || 'rzp_test_secret_himalibuti_demo_key';
  }

  private get webhookSecret(): string {
    return this.config.get<string>('RAZORPAY_WEBHOOK_SECRET') || 'rzp_webhook_secret_himalibuti_demo';
  }

  // Official CCAvenue AES-128-CBC encryption using MD5(workingKey) + IV 0x00..0x0f
  encryptCcavenue(plainText: string, workingKey = this.ccavenueWorkingKey): string {
    const key = crypto.createHash('md5').update(workingKey).digest();
    const iv = Buffer.from([
      0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
      0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
    ]);
    const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
    let encoded = cipher.update(plainText, 'utf8', 'hex');
    encoded += cipher.final('hex');
    return encoded;
  }

  decryptCcavenue(encText: string, workingKey = this.ccavenueWorkingKey): string {
    const key = crypto.createHash('md5').update(workingKey).digest();
    const iv = Buffer.from([
      0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
      0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
    ]);
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    let decoded = decipher.update(encText, 'hex', 'utf8');
    decoded += decipher.final('utf8');
    return decoded;
  }

  computeRazorpaySignature(orderId: string, paymentId: string): string {
    return crypto.createHmac('sha256', this.keySecret).update(`${orderId}|${paymentId}`).digest('hex');
  }

  verifyRazorpaySignature(orderId: string, paymentId: string, signature: string): boolean {
    const expected = this.computeRazorpaySignature(orderId, paymentId);
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(signature || '', 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  verifyWebhookSignature(rawBody: string, signatureHeader: string): boolean {
    const expected = crypto.createHmac('sha256', this.webhookSecret).update(rawBody).digest('hex');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(signatureHeader || '', 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  async createPaymentOrder(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { payments: true },
    });
    if (!order) throw new NotFoundException('Order not found.');
    if (order.paymentMethod === PaymentMethod.COD) {
      throw new BadRequestException('Online payment order is not required for COD orders.');
    }
    if (order.status === OrderStatus.PAID) {
      throw new BadRequestException('Order is already paid.');
    }

    if (order.paymentMethod === PaymentMethod.CCAVENUE) {
      if (!this.ccavenueMerchantId || !this.ccavenueAccessCode || !this.ccavenueWorkingKey) {
        throw new BadRequestException('CCAvenue merchant credentials are not configured.');
      }

      let payment = order.payments.find(
        (p) => p.status === PaymentStatus.CREATED && p.provider === PaymentMethod.CCAVENUE,
      );
      const providerOrderId = payment?.providerOrderId || order.orderNumber;

      if (!payment) {
        payment = await this.prisma.payment.create({
          data: {
            orderId: order.id,
            provider: PaymentMethod.CCAVENUE,
            providerOrderId,
            amount: order.totalAmount,
            currency: order.currency,
            status: PaymentStatus.CREATED,
          },
        });
      }

      const backendBase =
        this.config.get<string>('BACKEND_PUBLIC_URL') ||
        `http://localhost:${this.config.get<number>('PORT') || 9008}`;
      const callbackUrl = `${backendBase.replace(/\/$/, '')}/api/payments/ccavenue/callback`;
      const addr: any = order.shippingAddress || {};

      const params = new URLSearchParams({
        merchant_id: this.ccavenueMerchantId,
        order_id: providerOrderId,
        currency: order.currency || 'INR',
        amount: Number(order.totalAmount).toFixed(2),
        redirect_url: callbackUrl,
        cancel_url: callbackUrl,
        language: 'EN',
        billing_name: order.customerName,
        billing_address: addr.line1 || '',
        billing_city: addr.city || '',
        billing_state: addr.state || '',
        billing_zip: addr.postalCode || '',
        billing_country: addr.country || 'India',
        billing_tel: order.customerPhone,
        billing_email: order.customerEmail,
        delivery_name: order.customerName,
        delivery_address: [addr.line1, addr.line2].filter(Boolean).join(', '),
        delivery_city: addr.city || '',
        delivery_state: addr.state || '',
        delivery_zip: addr.postalCode || '',
        delivery_country: addr.country || 'India',
        delivery_tel: order.customerPhone,
        merchant_param1: order.orderNumber,
        merchant_param2: order.customerEmail,
      });

      const encRequest = this.encryptCcavenue(params.toString());

      return {
        gateway: 'CCAVENUE',
        mode: this.ccavenueMode,
        actionUrl: this.ccavenueGatewayUrl,
        accessCode: this.ccavenueAccessCode,
        encRequest,
        paymentId: payment.id,
        orderId: order.id,
        orderNumber: order.orderNumber,
        providerOrderId,
        amount: Number(order.totalAmount),
        currency: order.currency,
      };
    }

    // Razorpay fallback adapter
    const existing = order.payments.find(
      (p) => p.status === PaymentStatus.CREATED && p.providerOrderId,
    );
    if (existing) {
      return {
        gateway: 'RAZORPAY',
        paymentId: existing.id,
        orderId: order.id,
        orderNumber: order.orderNumber,
        providerOrderId: existing.providerOrderId,
        amountPaise: Math.round(Number(order.totalAmount) * 100),
        currency: order.currency,
        keyId: this.keyId,
        testMode: this.isTestMode,
      };
    }

    const providerOrderId = `order_hb_${crypto.randomBytes(8).toString('hex')}`;
    const payment = await this.prisma.payment.create({
      data: {
        orderId: order.id,
        provider: PaymentMethod.RAZORPAY,
        providerOrderId,
        amount: order.totalAmount,
        currency: order.currency,
        status: PaymentStatus.CREATED,
      },
    });

    return {
      gateway: 'RAZORPAY',
      paymentId: payment.id,
      orderId: order.id,
      orderNumber: order.orderNumber,
      providerOrderId,
      amountPaise: Math.round(Number(order.totalAmount) * 100),
      currency: order.currency,
      keyId: this.keyId,
      testMode: this.isTestMode,
    };
  }

  async handleCcavenueCallback(encResp: string) {
    if (!encResp) {
      throw new BadRequestException('Missing encResp from CCAvenue.');
    }

    let decrypted = '';
    try {
      decrypted = this.decryptCcavenue(encResp);
    } catch {
      throw new BadRequestException('Unable to decrypt CCAvenue response payload.');
    }

    const parsed = Object.fromEntries(new URLSearchParams(decrypted).entries());
    const providerOrderId = parsed.order_id;
    const trackingId = parsed.tracking_id || `ccav_${crypto.randomBytes(6).toString('hex')}`;
    const orderStatus = parsed.order_status;
    const paidAmount = Number(parsed.amount || 0);

    if (!providerOrderId) {
      throw new BadRequestException('Invalid CCAvenue payload: order_id missing.');
    }

    const payment = await this.prisma.payment.findFirst({
      where: { providerOrderId },
      include: { order: true },
    });
    if (!payment) {
      throw new NotFoundException('Matching CCAvenue payment order not found.');
    }

    const frontendBase = (this.config.get<string>('FRONTEND_URL') || 'http://localhost:5173')
      .split(',')[0]
      .trim()
      .replace(/\/$/, '');

    if (orderStatus === 'Success') {
      if (Math.abs(paidAmount - Number(payment.amount)) > 0.01) {
        await this.markPaymentFailed(
          providerOrderId,
          `Amount mismatch: expected ${payment.amount}, received ${paidAmount}`,
        );
        return {
          status: 'FAILED',
          orderNumber: payment.order.orderNumber,
          redirectUrl: `${frontendBase}/track-order?orderNumber=${encodeURIComponent(
            payment.order.orderNumber,
          )}&email=${encodeURIComponent(payment.order.customerEmail)}&payment=failed`,
        };
      }

      if (payment.status !== PaymentStatus.CAPTURED) {
        const updatedOrder = await this.prisma.$transaction(async (tx) => {
          await tx.payment.update({
            where: { id: payment.id },
            data: {
              providerPaymentId: trackingId,
              providerSignature: encResp.slice(0, 64),
              status: PaymentStatus.CAPTURED,
              verifiedAt: new Date(),
              rawPayload: parsed as any,
            },
          });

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

          return tx.order.update({
            where: { id: payment.orderId },
            data: { status: OrderStatus.PAID },
          });
        });

        void this.mailer.sendOrderConfirmation({
          orderNumber: updatedOrder.orderNumber,
          customerName: updatedOrder.customerName,
          customerEmail: updatedOrder.customerEmail,
          totalAmount: Number(updatedOrder.totalAmount),
          paymentMethod: updatedOrder.paymentMethod,
          status: updatedOrder.status,
        });
      }

      return {
        status: 'SUCCESS',
        orderNumber: payment.order.orderNumber,
        redirectUrl: `${frontendBase}/track-order?orderNumber=${encodeURIComponent(
          payment.order.orderNumber,
        )}&email=${encodeURIComponent(payment.order.customerEmail)}&payment=success`,
      };
    }

    await this.markPaymentFailed(
      providerOrderId,
      parsed.failure_message || parsed.status_message || `CCAvenue ${orderStatus || 'Failed'}`,
    );

    return {
      status: 'FAILED',
      orderNumber: payment.order.orderNumber,
      redirectUrl: `${frontendBase}/track-order?orderNumber=${encodeURIComponent(
        payment.order.orderNumber,
      )}&email=${encodeURIComponent(payment.order.customerEmail)}&payment=failed`,
    };
  }

  async authorizeTestGateway(providerOrderId: string, simulateFailure = false) {
    if (!this.isTestMode) {
      throw new ForbiddenException('Test payment simulator is disabled in live mode.');
    }
    const payment = await this.prisma.payment.findFirst({ where: { providerOrderId } });
    if (!payment) throw new NotFoundException('Payment order not found.');

    if (simulateFailure) {
      await this.markPaymentFailed(providerOrderId, 'User cancelled or card declined in test mode.');
      return {
        status: 'FAILED',
        reason: 'Payment authorization declined in test gateway.',
      };
    }

    const razorpayPaymentId = `pay_test_${crypto.randomBytes(8).toString('hex')}`;
    const razorpaySignature = this.computeRazorpaySignature(providerOrderId, razorpayPaymentId);

    return {
      status: 'AUTHORIZED',
      razorpay_order_id: providerOrderId,
      razorpay_payment_id: razorpayPaymentId,
      razorpay_signature: razorpaySignature,
    };
  }

  async verifyPayment(dto: {
    orderId: string;
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  }) {
    const payment = await this.prisma.payment.findFirst({
      where: { providerOrderId: dto.razorpay_order_id },
      include: { order: true },
    });
    if (!payment || payment.orderId !== dto.orderId) {
      throw new NotFoundException('Matching payment order not found.');
    }

    if (payment.status === PaymentStatus.CAPTURED) {
      return { verified: true, alreadyCaptured: true, order: payment.order };
    }

    const validSig = this.verifyRazorpaySignature(
      dto.razorpay_order_id,
      dto.razorpay_payment_id,
      dto.razorpay_signature,
    );

    if (!validSig) {
      await this.markPaymentFailed(dto.razorpay_order_id, 'Invalid cryptographic payment signature.');
      throw new BadRequestException('Payment signature verification failed.');
    }

    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      await tx.payment.update({
        where: { id: payment.id },
        data: {
          providerPaymentId: dto.razorpay_payment_id,
          providerSignature: dto.razorpay_signature,
          status: PaymentStatus.CAPTURED,
          verifiedAt: new Date(),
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
        data: { status: OrderStatus.PAID },
        include: { payments: true },
      });
    });

    void this.mailer.sendOrderConfirmation({
      orderNumber: updatedOrder.orderNumber,
      customerName: updatedOrder.customerName,
      customerEmail: updatedOrder.customerEmail,
      totalAmount: Number(updatedOrder.totalAmount),
      paymentMethod: updatedOrder.paymentMethod,
      status: updatedOrder.status,
    });

    return { verified: true, order: updatedOrder };
  }

  async markPaymentFailed(providerOrderId: string, reason: string) {
    const payment = await this.prisma.payment.findFirst({
      where: { providerOrderId },
      include: { order: true },
    });
    if (!payment || payment.status === PaymentStatus.CAPTURED || payment.status === PaymentStatus.FAILED) {
      return payment;
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.payment.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.FAILED, failureReason: reason },
      });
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
    });
    return payment;
  }

  async handleWebhook(rawBody: string, signatureHeader: string, payload: any) {
    if (!this.verifyWebhookSignature(rawBody, signatureHeader)) {
      throw new ForbiddenException('Invalid webhook signature.');
    }

    const eventId = payload?.event_id || payload?.id;
    if (eventId) {
      const alreadyProcessed = await this.prisma.payment.findFirst({
        where: { webhookEventId: String(eventId) },
      });
      if (alreadyProcessed) {
        return { received: true, duplicate: true };
      }
    }

    const event = payload?.event;
    const entity = payload?.payload?.payment?.entity;
    const providerOrderId = entity?.order_id;
    const providerPaymentId = entity?.id;

    if (!providerOrderId) {
      return { received: true, ignored: true };
    }

    const payment = await this.prisma.payment.findFirst({
      where: { providerOrderId },
      include: { order: true },
    });
    if (!payment) return { received: true, ignored: true };

    if (event === 'payment.captured' && payment.status !== PaymentStatus.CAPTURED) {
      await this.prisma.$transaction(async (tx) => {
        await tx.payment.update({
          where: { id: payment.id },
          data: {
            providerPaymentId: providerPaymentId || payment.providerPaymentId,
            status: PaymentStatus.CAPTURED,
            webhookEventId: eventId ? String(eventId) : null,
            verifiedAt: new Date(),
            rawPayload: payload,
          },
        });
        for (const item of payment.order.items) {
          await this.inventory.commitReservedStockTx(tx, item.variantId, item.quantity, payment.orderId);
        }
        await tx.order.update({
          where: { id: payment.orderId },
          data: { status: OrderStatus.PAID },
        });
      });
    } else if (event === 'payment.failed') {
      await this.markPaymentFailed(providerOrderId, entity?.error_description || 'Webhook payment.failed');
    }

    return { received: true };
  }

  listAdmin() {
    return this.prisma.payment.findMany({
      include: {
        order: {
          select: {
            id: true,
            orderNumber: true,
            customerName: true,
            customerEmail: true,
            customerPhone: true,
            paymentMethod: true,
            status: true,
            totalAmount: true,
            subtotalAmount: true,
            discountAmount: true,
            shippingAmount: true,
            couponCode: true,
            items: true,
            createdAt: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async updateStatusAdmin(
    paymentId: string,
    nextStatus: PaymentStatus,
    note: string | undefined,
    actor: AuthUserPayload,
  ) {
    if (actor.role !== UserRole.ADMIN && actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException();
    }

    if (nextStatus === PaymentStatus.REFUNDED) {
      return this.refundAdmin(paymentId, actor);
    }

    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: { order: true },
    });
    if (!payment) throw new NotFoundException('Payment transaction not found.');

    if (payment.status === nextStatus) {
      return payment;
    }

    if (payment.status === PaymentStatus.REFUNDED) {
      throw new BadRequestException('Refunded transactions cannot change status.');
    }

    if (payment.provider !== PaymentMethod.COD && nextStatus === PaymentStatus.CAPTURED) {
      throw new BadRequestException(
        'Online payments cannot be arbitrarily marked CAPTURED. Use CCAvenue gateway reconciliation instead.',
      );
    }

    const prevStatus = payment.status;
    const trimmedNote = note?.trim();

    const updated = await this.prisma.$transaction(async (tx) => {
      const paymentData: any = { status: nextStatus };

      if (nextStatus === PaymentStatus.CAPTURED) {
        paymentData.verifiedAt = payment.verifiedAt || new Date();
        paymentData.failureReason = null;

        // Commit reserved stock if transitioning an unpaid online order directly to CAPTURED
        if (
          payment.order.status === OrderStatus.AWAITING_PAYMENT ||
          payment.order.status === OrderStatus.PENDING
        ) {
          for (const item of payment.order.items) {
            await this.inventory.commitReservedStockTx(tx, item.variantId, item.quantity, payment.orderId);
          }
          await tx.order.update({
            where: { id: payment.orderId },
            data: { status: OrderStatus.PAID },
          });
        }
      } else if (nextStatus === PaymentStatus.FAILED) {
        paymentData.failureReason = trimmedNote || payment.failureReason || 'Marked FAILED by Admin';

        if (
          (prevStatus === PaymentStatus.CREATED || prevStatus === PaymentStatus.AUTHORIZED) &&
          (payment.order.status === OrderStatus.AWAITING_PAYMENT ||
            payment.order.status === OrderStatus.PENDING)
        ) {
          for (const item of payment.order.items) {
            await this.inventory.releaseReservedStockTx(
              tx,
              item.variantId,
              item.quantity,
              payment.orderId,
              'ADMIN_PAYMENT_FAILED_RELEASE',
            );
          }
          await tx.order.update({
            where: { id: payment.orderId },
            data: { status: OrderStatus.CANCELLED },
          });
        }
      }

      return tx.payment.update({
        where: { id: payment.id },
        data: paymentData,
        include: {
          order: {
            select: {
              id: true,
              orderNumber: true,
              customerName: true,
              customerEmail: true,
              customerPhone: true,
              paymentMethod: true,
              status: true,
              totalAmount: true,
              subtotalAmount: true,
              discountAmount: true,
              shippingAmount: true,
              couponCode: true,
              items: true,
              createdAt: true,
            },
          },
        },
      });
    });

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'UPDATE_PAYMENT_STATUS',
      entityType: 'Payment',
      entityId: payment.id,
      details: {
        orderId: payment.orderId,
        orderNumber: payment.order.orderNumber,
        from: prevStatus,
        to: nextStatus,
        note: trimmedNote || null,
      },
    });

    return updated;
  }

  async refundAdmin(paymentId: string, actor: AuthUserPayload) {
    if (actor.role !== UserRole.ADMIN && actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException();
    }
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: { order: true },
    });
    if (!payment) throw new NotFoundException('Payment not found.');
    if (payment.status !== PaymentStatus.CAPTURED) {
      throw new BadRequestException('Only captured payments can be refunded.');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const p = await tx.payment.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.REFUNDED, refundedAt: new Date() },
      });
      await tx.order.update({
        where: { id: payment.orderId },
        data: { status: OrderStatus.REFUNDED },
      });
      for (const item of payment.order.items) {
        await this.inventory.restockCommittedTx(tx, item.variantId, item.quantity, payment.orderId);
      }
      return p;
    });

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'REFUND_PAYMENT',
      entityType: 'Payment',
      entityId: payment.id,
      details: { orderId: payment.orderId, amount: Number(payment.amount) },
    });

    return updated;
  }
}
