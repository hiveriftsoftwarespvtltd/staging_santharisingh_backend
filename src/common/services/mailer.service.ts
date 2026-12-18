import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';

@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);
  private transporter: nodemailer.Transporter | null = null;

  constructor(private readonly config: ConfigService) {
    const host = this.config.get<string>('EMAIL_HOST');
    const user = this.config.get<string>('EMAIL_USER');
    const pass = this.config.get<string>('EMAIL_PASS');

    if (host && user && pass) {
      this.transporter = nodemailer.createTransport({
        host,
        port: this.config.get<number>('EMAIL_PORT') ?? 587,
        secure: Boolean(this.config.get<boolean>('EMAIL_SECURE')),
        auth: { user, pass },
      });
    }
  }

  private get fromAddress(): string {
    return (
      this.config.get<string>('MAIL_FROM') ||
      this.config.get<string>('EMAIL_USER') ||
      'no-reply@himalibuti.com'
    );
  }

  private get receiverAddress(): string {
    return (
      this.config.get<string>('CONTACT_RECEIVER_EMAIL') ||
      this.config.get<string>('MAIL_FROM') ||
      'contact@himalibuti.com'
    );
  }

  async sendMailSafe(opts: { to: string; subject: string; html: string; text?: string }) {
    if (!this.transporter) {
      this.logger.warn(`SMTP not configured — skipped email "${opts.subject}" to ${opts.to}`);
      return { sent: false, reason: 'SMTP_NOT_CONFIGURED' };
    }
    try {
      const info = await this.transporter.sendMail({
        from: `"HIMALIBUTI" <${this.fromAddress}>`,
        to: opts.to,
        subject: opts.subject,
        text: opts.text,
        html: opts.html,
      });
      return { sent: true, messageId: info.messageId };
    } catch (err: any) {
      this.logger.warn(`Failed sending email "${opts.subject}" to ${opts.to}: ${err?.message || err}`);
      return { sent: false, reason: err?.message || 'SMTP_ERROR' };
    }
  }

  async sendOrderConfirmation(order: {
    orderNumber: string;
    customerName: string;
    customerEmail: string;
    totalAmount: number;
    paymentMethod: string;
    status: string;
  }) {
    const html = `
      <div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#1d1d1d;">
        <h2 style="font-weight:500;">Thank you, ${order.customerName}</h2>
        <p>Your HIMALIBUTI order <strong>${order.orderNumber}</strong> is confirmed (${order.status}).</p>
        <p><strong>Total:</strong> ₹ ${Number(order.totalAmount).toFixed(2)} INR<br/>
        <strong>Payment Method:</strong> ${order.paymentMethod}</p>
        <p style="font-size:13px;color:#6a6a6a;">Himali Buti Private Limited · Support: ${this.receiverAddress}</p>
      </div>
    `;
    await this.sendMailSafe({
      to: order.customerEmail,
      subject: `HIMALIBUTI Order Confirmed — ${order.orderNumber}`,
      html,
    });
    await this.sendMailSafe({
      to: this.receiverAddress,
      subject: `New Order Received — ${order.orderNumber} (₹${Number(order.totalAmount).toFixed(2)})`,
      html,
    });
  }

  async sendContactInquiry(input: {
    name: string;
    email: string;
    phone?: string;
    message: string;
  }) {
    return this.sendMailSafe({
      to: this.receiverAddress,
      subject: `Website Contact Inquiry from ${input.name}`,
      html: `
        <div style="font-family:sans-serif;">
          <h3>Customer Contact Message</h3>
          <p><strong>Name:</strong> ${input.name}</p>
          <p><strong>Email:</strong> ${input.email}</p>
          <p><strong>Phone:</strong> ${input.phone || 'N/A'}</p>
          <p><strong>Message:</strong><br/>${input.message}</p>
        </div>
      `,
    });
  }

  async sendNewsletterWelcome(email: string) {
    return this.sendMailSafe({
      to: email,
      subject: 'Welcome to HIMALIBUTI — Harvest & Batch Updates',
      html: `<p>Thank you for subscribing to HIMALIBUTI Himalayan botanical harvest updates.</p>`,
    });
  }
}
