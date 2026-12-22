import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { OrderStatus, PaymentStatus, UserRole } from '@prisma/client';
import * as crypto from 'crypto';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { ConfigService } from '@nestjs/config';
import { AuthUserPayload } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class InvoiceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  verifyOrderAccess(
    order: { id: string; orderNumber: string; userId?: string | null; customerEmail: string },
    token?: string,
    user?: AuthUserPayload,
  ) {
    if (user && (user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN)) {
      return;
    }
    if (
      user &&
      ((order.userId && order.userId === user.sub) ||
        order.customerEmail.toLowerCase() === user.email.toLowerCase())
    ) {
      return;
    }
    if (token) {
      const secret = this.config.get<string>('JWT_SECRET') || 'fallback-dev-only-secret';
      const expected = crypto
        .createHmac('sha256', `${secret}:razorpay-order-access`)
        .update(`${order.id}:${order.orderNumber}`)
        .digest('hex')
        .slice(0, 32);
      const a = Buffer.from(expected, 'utf8');
      const b = Buffer.from(token.trim(), 'utf8');
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        return;
      }
    }
    throw new ForbiddenException('You are not authorized to access this order invoice.');
  }

  async getOrGenerateInvoice(orderIdOrNumber: string) {
    const isObjectId = /^[a-f0-9]{24}$/i.test(orderIdOrNumber);
    const order = await this.prisma.order.findFirst({
      where: isObjectId ? { id: orderIdOrNumber } : { orderNumber: orderIdOrNumber },
      include: { payments: { orderBy: { createdAt: 'desc' } } },
    });
    if (!order) throw new NotFoundException('Order not found.');

    if ((order as any).invoice?.invoiceNumber) {
      return {
        order,
        invoice: (order as any).invoice,
      };
    }

    const captured = (order.payments || []).find((p) => p.status === PaymentStatus.CAPTURED);
    const refunded = (order.payments || []).find((p) => p.status === PaymentStatus.REFUNDED);
    const paymentRefDoc = captured || refunded;

    if (
      !paymentRefDoc &&
      (order.status === OrderStatus.PENDING || order.status === OrderStatus.AWAITING_PAYMENT)
    ) {
      throw new BadRequestException(
        'Invoice can only be generated after payment verification.',
      );
    }

    if (!paymentRefDoc && order.status === OrderStatus.CANCELLED) {
      throw new BadRequestException('No verified payment exists on this cancelled order.');
    }

    const productIds = Array.from(new Set((order.items || []).map((i) => i.productId).filter(Boolean)));
    const products = productIds.length
      ? await this.prisma.product.findMany({
          where: { id: { in: productIds } },
          select: { id: true, hsnCode: true, gstRate: true },
        })
      : [];
    const productMap = new Map(products.map((p) => [p.id, p]));

    const settings: any = await this.prisma.adminSettings.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        storeName: 'Santhari Ayurveda',
        supportEmail: 'info@santharisingh.com',
        seoDefaults: {},
      },
      update: {
        invoiceCounter: { increment: 1 },
      },
    });

    const seqNum = Math.max(1, Number(settings.invoiceCounter || 1));
    const prefix = (settings.invoicePrefix || 'SA-INV').trim();
    const year = new Date(order.createdAt).getFullYear();
    const invoiceNumber = `${prefix}-${year}-${String(seqNum).padStart(5, '0')}`;

    const sellerGstin = (settings.businessGstin || '').trim() || null;
    const sellerState = (settings.businessState || 'Delhi').trim();
    const sellerLegalName = (settings.businessLegalName || settings.storeName || 'Santhari Ayurveda').trim();
    const sellerAddress = (
      settings.indiaOfficeAddress ||
      'Kh. No. 522-523 Subhash Mohalla, B-14/44/1, Ground Floor, Subhash Vihar, Gali Number 20, New Delhi - 110053'
    ).trim();

    const taxConfigured = Boolean(sellerGstin);
    const taxConfigBlocker = taxConfigured
      ? null
      : 'Business GSTIN is not configured in Store Settings; issued as retail order receipt without tax split.';

    const addr: any = order.shippingAddress || {};
    const custState = String(addr.state || '').trim();
    const isIntraState = Boolean(
      sellerState && custState && sellerState.toLowerCase() === custState.toLowerCase(),
    );

    const rawSubtotal = Number(order.subtotalAmount || 0);
    const orderDiscount = Number(order.discountAmount || 0);

    let totalTaxable = 0;
    let totalCgst = 0;
    let totalSgst = 0;
    let totalIgst = 0;
    let effectiveRate = 0;

    const invoiceItems = (order.items || []).map((item: any) => {
      const prod = productMap.get(item.productId);
      const lineGross = Number(item.totalPrice || item.unitPrice * item.quantity);
      const lineShare = rawSubtotal > 0 ? lineGross / rawSubtotal : 0;
      const lineDiscount = Number((orderDiscount * lineShare).toFixed(2));
      const lineNet = Math.max(0, Number((lineGross - lineDiscount).toFixed(2)));
      const gstRate = taxConfigured && prod?.gstRate ? Number(prod.gstRate) : 0;
      if (gstRate > 0) effectiveRate = gstRate;

      const taxable =
        gstRate > 0 ? Number((lineNet / (1 + gstRate / 100)).toFixed(2)) : lineNet;
      const taxAmt = Number((lineNet - taxable).toFixed(2));
      const cgst = isIntraState ? Number((taxAmt / 2).toFixed(2)) : 0;
      const sgst = isIntraState ? Number((taxAmt - cgst).toFixed(2)) : 0;
      const igst = isIntraState ? 0 : taxAmt;

      totalTaxable += taxable;
      totalCgst += cgst;
      totalSgst += sgst;
      totalIgst += igst;

      return {
        productId: item.productId,
        variantId: item.variantId,
        productName: item.productName,
        variantTitle: item.variantTitle,
        sku: item.sku,
        hsnCode: prod?.hsnCode || null,
        quantity: Number(item.quantity),
        unitPrice: Number(item.unitPrice),
        discount: lineDiscount,
        taxableAmount: taxable,
        gstRate,
        cgstAmount: cgst,
        sgstAmount: sgst,
        igstAmount: igst,
        totalAmount: lineNet,
      };
    });

    const isRefunded = order.status === OrderStatus.REFUNDED || order.status === OrderStatus.CANCELLED;
    const invoiceSnapshot = {
      invoiceNumber,
      invoiceDate: paymentRefDoc?.verifiedAt || order.createdAt,
      orderNumber: order.orderNumber,
      paymentRef: paymentRefDoc?.providerPaymentId || paymentRefDoc?.providerOrderId || null,
      sellerLegalName,
      sellerAddress,
      sellerPhone: '+91 8814930229',
      sellerEmail: settings.supportEmail || 'info@santharisingh.com',
      sellerGstin,
      sellerState,
      customerName: order.customerName,
      customerEmail: order.customerEmail,
      customerPhone: order.customerPhone,
      billingAddress: addr,
      shippingAddress: addr,
      items: invoiceItems,
      subtotalAmount: Number(order.subtotalAmount),
      discountAmount: Number(order.discountAmount),
      taxableAmount: Number(totalTaxable.toFixed(2)),
      gstRate: effectiveRate,
      cgstAmount: Number(totalCgst.toFixed(2)),
      sgstAmount: Number(totalSgst.toFixed(2)),
      igstAmount: Number(totalIgst.toFixed(2)),
      shippingAmount: Number(order.shippingAmount || 0),
      totalAmount: Number(order.totalAmount),
      paymentStatus: refunded ? 'REFUNDED' : 'PAID',
      amountPaid: Number(order.totalAmount),
      taxConfigured,
      taxConfigBlocker,
      declarations:
        (settings.invoiceDeclarations || '').trim() ||
        'Computer-generated order invoice issued against verified prepaid transaction. Goods sold are Ayurvedic wellness formulations; subject to Delhi jurisdiction.',
      creditNoteNumber: isRefunded ? `SA-CN-${order.orderNumber.replace(/^SA-/, '')}` : null,
      creditNoteDate: isRefunded ? order.cancelledAt || new Date() : null,
      creditNoteReason: isRefunded ? order.cancellationReason || 'Order cancelled / refunded' : null,
      isVoided: isRefunded,
      createdAt: new Date(),
    };

    const updated = await this.prisma.order.update({
      where: { id: order.id },
      data: { invoice: { set: invoiceSnapshot as any } },
      include: { payments: { orderBy: { createdAt: 'desc' } } },
    });

    return { order: updated, invoice: (updated as any).invoice };
  }

  async generateInvoicePdfBuffer(orderIdOrNumber: string): Promise<{ filename: string; buffer: Buffer }> {
    const { invoice } = await this.getOrGenerateInvoice(orderIdOrNumber);

    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage([595.28, 841.89]);
    const fontReg = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    const brandGreen = rgb(2 / 255, 55 / 255, 39 / 255);
    const darkText = rgb(26 / 255, 28 / 255, 27 / 255);
    const mutedText = rgb(90 / 255, 98 / 255, 93 / 255);
    const lightBg = rgb(245 / 255, 246 / 255, 243 / 255);
    const borderGrey = rgb(212 / 255, 219 / 255, 214 / 255);
    const white = rgb(1, 1, 1);

    const safeStr = (v: unknown) =>
      String(v ?? '')
        .replace(/[^\x20-\x7E]/g, '-')
        .trim();

    page.drawRectangle({ x: 40, y: 746, width: 515, height: 58, color: brandGreen });
    page.drawText(safeStr(invoice.sellerLegalName).toUpperCase(), {
      x: 54,
      y: 780,
      size: 16,
      font: fontBold,
      color: white,
    });
    page.drawText(
      safeStr(`${invoice.sellerEmail || 'info@santharisingh.com'}  |  ${invoice.sellerPhone || ''}`),
      { x: 54, y: 760, size: 8.5, font: fontReg, color: white },
    );
    page.drawText(invoice.taxConfigured ? 'TAX INVOICE' : 'ORDER INVOICE', {
      x: 430,
      y: 780,
      size: 13,
      font: fontBold,
      color: white,
    });
    page.drawText(safeStr(`Invoice #: ${invoice.invoiceNumber}`), {
      x: 400,
      y: 760,
      size: 8.5,
      font: fontReg,
      color: white,
    });

    let y = 720;

    if (invoice.isVoided) {
      page.drawRectangle({ x: 40, y: y - 16, width: 515, height: 22, color: rgb(1, 0.94, 0.95) });
      page.drawText(
        safeStr(
          `VOID / CREDIT NOTE (${invoice.creditNoteNumber || 'ADJUSTED'}): ${
            invoice.creditNoteReason || 'Cancelled / Refunded'
          }`,
        ).slice(0, 92),
        { x: 48, y: y - 9, size: 8.5, font: fontBold, color: rgb(0.62, 0.07, 0.22) },
      );
      y -= 34;
    }

    page.drawText('Sold By:', { x: 40, y, size: 9, font: fontBold, color: darkText });
    page.drawText(safeStr(invoice.sellerAddress).slice(0, 62), {
      x: 40,
      y: y - 13,
      size: 8.5,
      font: fontReg,
      color: mutedText,
    });
    if (safeStr(invoice.sellerAddress).length > 62) {
      page.drawText(safeStr(invoice.sellerAddress).slice(62, 124), {
        x: 40,
        y: y - 25,
        size: 8.5,
        font: fontReg,
        color: mutedText,
      });
    }
    if (invoice.sellerGstin) {
      page.drawText(safeStr(`GSTIN: ${invoice.sellerGstin}`), {
        x: 40,
        y: y - 40,
        size: 8.5,
        font: fontBold,
        color: darkText,
      });
    }

    page.drawText('Order & Payment Details:', {
      x: 325,
      y,
      size: 9,
      font: fontBold,
      color: darkText,
    });
    page.drawText(safeStr(`Order Ref: ${invoice.orderNumber}`), {
      x: 325,
      y: y - 13,
      size: 8.5,
      font: fontReg,
      color: mutedText,
    });
    page.drawText(
      safeStr(`Invoice Date: ${new Date(invoice.invoiceDate).toLocaleDateString('en-IN')}`),
      { x: 325, y: y - 25, size: 8.5, font: fontReg, color: mutedText },
    );
    page.drawText(safeStr(`Payment Status: ${invoice.paymentStatus} (Prepaid)`), {
      x: 325,
      y: y - 37,
      size: 8.5,
      font: fontReg,
      color: mutedText,
    });
    page.drawText(safeStr(`Transaction ID: ${invoice.paymentRef || 'Verified'}`), {
      x: 325,
      y: y - 49,
      size: 8.5,
      font: fontReg,
      color: mutedText,
    });

    y -= 68;
    page.drawLine({ start: { x: 40, y }, end: { x: 555, y }, thickness: 0.7, color: borderGrey });
    y -= 16;

    const ship: any = invoice.shippingAddress || {};
    const addrLine = safeStr(
      [ship.line1, ship.line2, ship.city, ship.state, ship.postalCode, ship.country || 'India']
        .filter(Boolean)
        .join(', '),
    );
    page.drawText('Billed & Shipped To:', { x: 40, y, size: 9, font: fontBold, color: darkText });
    page.drawText(safeStr(invoice.customerName), {
      x: 40,
      y: y - 13,
      size: 9,
      font: fontReg,
      color: darkText,
    });
    page.drawText(addrLine.slice(0, 90), {
      x: 40,
      y: y - 26,
      size: 8.5,
      font: fontReg,
      color: mutedText,
    });
    page.drawText(safeStr(`Phone: ${invoice.customerPhone}   Email: ${invoice.customerEmail}`), {
      x: 40,
      y: y - 39,
      size: 8.5,
      font: fontReg,
      color: mutedText,
    });

    y -= 62;

    page.drawRectangle({ x: 40, y: y - 14, width: 515, height: 22, color: lightBg });
    page.drawText('ITEM / VARIANT', { x: 48, y: y - 6, size: 8, font: fontBold, color: darkText });
    page.drawText('SKU', { x: 265, y: y - 6, size: 8, font: fontBold, color: darkText });
    page.drawText('QTY', { x: 345, y: y - 6, size: 8, font: fontBold, color: darkText });
    page.drawText('RATE', { x: 385, y: y - 6, size: 8, font: fontBold, color: darkText });
    page.drawText('TAXABLE', { x: 440, y: y - 6, size: 8, font: fontBold, color: darkText });
    page.drawText('TOTAL', { x: 505, y: y - 6, size: 8, font: fontBold, color: darkText });
    y -= 30;

    for (const it of invoice.items || []) {
      const label = safeStr(`${it.productName} - ${it.variantTitle}`).slice(0, 42);
      const skuText = safeStr(it.hsnCode ? `${it.sku} (${it.hsnCode})` : it.sku).slice(0, 16);
      page.drawText(label, { x: 48, y, size: 8.5, font: fontBold, color: darkText });
      page.drawText(skuText, { x: 265, y, size: 8, font: fontReg, color: mutedText });
      page.drawText(String(it.quantity), { x: 350, y, size: 8.5, font: fontReg, color: mutedText });
      page.drawText(`INR ${Number(it.unitPrice).toFixed(2)}`, {
        x: 382,
        y,
        size: 8.5,
        font: fontReg,
        color: mutedText,
      });
      page.drawText(`INR ${Number(it.taxableAmount).toFixed(2)}`, {
        x: 438,
        y,
        size: 8.5,
        font: fontReg,
        color: mutedText,
      });
      page.drawText(`INR ${Number(it.totalAmount).toFixed(2)}`, {
        x: 500,
        y,
        size: 8.5,
        font: fontBold,
        color: darkText,
      });
      y -= 20;
      page.drawLine({
        start: { x: 40, y: y + 8 },
        end: { x: 555, y: y + 8 },
        thickness: 0.4,
        color: borderGrey,
      });
    }

    y -= 14;
    const drawSummaryRow = (label: string, val: string, bold = false) => {
      page.drawText(label, {
        x: 350,
        y,
        size: bold ? 9.5 : 8.5,
        font: bold ? fontBold : fontReg,
        color: bold ? brandGreen : darkText,
      });
      page.drawText(val, {
        x: 480,
        y,
        size: bold ? 9.5 : 8.5,
        font: bold ? fontBold : fontReg,
        color: bold ? brandGreen : darkText,
      });
      y -= bold ? 18 : 14;
    };

    drawSummaryRow('Subtotal:', `INR ${Number(invoice.subtotalAmount).toFixed(2)}`);
    if (invoice.discountAmount > 0) {
      drawSummaryRow('Discount:', `- INR ${Number(invoice.discountAmount).toFixed(2)}`);
    }
    if (invoice.taxConfigured && (invoice.cgstAmount > 0 || invoice.igstAmount > 0)) {
      drawSummaryRow('Taxable Value:', `INR ${Number(invoice.taxableAmount).toFixed(2)}`);
      if (invoice.cgstAmount > 0) {
        drawSummaryRow(
          `CGST (${invoice.gstRate / 2}%):`,
          `INR ${Number(invoice.cgstAmount).toFixed(2)}`,
        );
        drawSummaryRow(
          `SGST (${invoice.gstRate / 2}%):`,
          `INR ${Number(invoice.sgstAmount).toFixed(2)}`,
        );
      } else {
        drawSummaryRow(`IGST (${invoice.gstRate}%):`, `INR ${Number(invoice.igstAmount).toFixed(2)}`);
      }
    }
    drawSummaryRow(
      'Shipping:',
      invoice.shippingAmount > 0 ? `INR ${Number(invoice.shippingAmount).toFixed(2)}` : 'FREE',
    );
    page.drawLine({ start: { x: 350, y: y + 6 }, end: { x: 555, y: y + 6 }, thickness: 0.9, color: brandGreen });
    y -= 4;
    drawSummaryRow('Grand Total:', `INR ${Number(invoice.totalAmount).toFixed(2)}`, true);
    drawSummaryRow('Amount Paid:', `INR ${Number(invoice.amountPaid).toFixed(2)}`);

    y -= 24;
    page.drawLine({ start: { x: 40, y }, end: { x: 555, y }, thickness: 0.6, color: borderGrey });
    y -= 14;
    page.drawText('Declaration & Notes:', { x: 40, y, size: 8, font: fontBold, color: darkText });
    page.drawText(safeStr(invoice.declarations).slice(0, 110), {
      x: 40,
      y: y - 12,
      size: 7.5,
      font: fontReg,
      color: mutedText,
    });
    if (invoice.taxConfigBlocker) {
      page.drawText(safeStr(`Note: ${invoice.taxConfigBlocker}`).slice(0, 110), {
        x: 40,
        y: y - 24,
        size: 7.5,
        font: fontReg,
        color: mutedText,
      });
    }
    page.drawText(safeStr(`For ${invoice.sellerLegalName}`), {
      x: 410,
      y: y - 42,
      size: 8.5,
      font: fontBold,
      color: brandGreen,
    });

    const bytes = await pdfDoc.save();
    return {
      filename: `${invoice.invoiceNumber}-${invoice.orderNumber}.pdf`,
      buffer: Buffer.from(bytes),
    };
  }
}
