import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class InventoryService {
  constructor(private readonly prisma: PrismaService) {}

  async checkAvailability(variantId: string, requestedQty: number) {
    const variant = await this.prisma.productVariant.findUnique({ where: { id: variantId } });
    if (!variant) {
      throw new NotFoundException('Inventory record not found for variant.');
    }
    const available = variant.stockQuantity - variant.reservedQuantity;
    if (!variant.allowBackorder && available < requestedQty) {
      throw new BadRequestException(
        available <= 0
          ? 'This option is currently out of stock.'
          : `Only ${available} unit(s) available in stock.`,
      );
    }
    return { inv: variant, available };
  }

  async reserveStockTx(
    tx: Prisma.TransactionClient,
    variantId: string,
    quantity: number,
    orderId: string,
  ) {
    const variant = await tx.productVariant.findUnique({ where: { id: variantId } });
    if (!variant) throw new NotFoundException('Inventory not found.');
    const available = variant.stockQuantity - variant.reservedQuantity;
    if (!variant.allowBackorder && available < quantity) {
      throw new BadRequestException(
        available <= 0
          ? 'Selected item is out of stock.'
          : `Only ${available} unit(s) remaining in stock.`,
      );
    }

    const movement = {
      id: crypto.randomUUID(),
      delta: -quantity,
      reason: 'ORDER_RESERVED',
      referenceId: orderId,
      createdBy: null,
      createdAt: new Date(),
    };

    return tx.productVariant.update({
      where: { id: variant.id },
      data: {
        reservedQuantity: { increment: quantity },
        movements: { push: movement },
      },
    });
  }

  async commitReservedStockTx(
    tx: Prisma.TransactionClient,
    variantId: string,
    quantity: number,
    orderId: string,
  ) {
    const variant = await tx.productVariant.findUnique({ where: { id: variantId } });
    if (!variant) return;

    const releaseQty = Math.min(variant.reservedQuantity, quantity);
    const movement = {
      id: crypto.randomUUID(),
      delta: -quantity,
      reason: 'ORDER_CONFIRMED_DEDUCTED',
      referenceId: orderId,
      createdBy: null,
      createdAt: new Date(),
    };

    await tx.productVariant.update({
      where: { id: variant.id },
      data: {
        stockQuantity: { decrement: quantity },
        reservedQuantity: { decrement: releaseQty },
        movements: { push: movement },
      },
    });
  }

  async releaseReservedStockTx(
    tx: Prisma.TransactionClient,
    variantId: string,
    quantity: number,
    orderId: string,
    reason = 'ORDER_CANCELLED_RELEASE',
  ) {
    const variant = await tx.productVariant.findUnique({ where: { id: variantId } });
    if (!variant) return;
    const releaseQty = Math.min(variant.reservedQuantity, quantity);
    if (releaseQty <= 0) return;

    const movement = {
      id: crypto.randomUUID(),
      delta: releaseQty,
      reason,
      referenceId: orderId,
      createdBy: null,
      createdAt: new Date(),
    };

    await tx.productVariant.update({
      where: { id: variant.id },
      data: {
        reservedQuantity: { decrement: releaseQty },
        movements: { push: movement },
      },
    });
  }

  async restockCommittedTx(
    tx: Prisma.TransactionClient,
    variantId: string,
    quantity: number,
    orderId: string,
    reason = 'ORDER_REFUNDED_RESTOCK',
  ) {
    const variant = await tx.productVariant.findUnique({ where: { id: variantId } });
    if (!variant) return;

    const movement = {
      id: crypto.randomUUID(),
      delta: quantity,
      reason,
      referenceId: orderId,
      createdBy: null,
      createdAt: new Date(),
    };

    await tx.productVariant.update({
      where: { id: variant.id },
      data: {
        stockQuantity: { increment: quantity },
        movements: { push: movement },
      },
    });
  }

  async listAdmin() {
    const variants = await this.prisma.productVariant.findMany({
      include: { product: { select: { name: true, slug: true } } },
      orderBy: { sortOrder: 'asc' },
    });
    return variants.map((v) => ({
      id: v.id,
      productId: v.productId,
      variantId: v.id,
      stockQuantity: v.stockQuantity,
      reservedQuantity: v.reservedQuantity,
      lowStockThreshold: v.lowStockThreshold,
      allowBackorder: v.allowBackorder,
      movements: [...(v.movements || [])].slice(-10).reverse(),
      variant: {
        id: v.id,
        title: v.title,
        sku: v.sku,
        product: v.product,
      },
    }));
  }

  async adjustAdmin(
    variantId: string,
    stockQuantity: number,
    lowStockThreshold?: number,
    allowBackorder?: boolean,
    actorEmail?: string,
  ) {
    const variant = await this.prisma.productVariant.findUnique({ where: { id: variantId } });
    if (!variant) throw new NotFoundException('Inventory not found.');
    const delta = stockQuantity - variant.stockQuantity;
    return this.prisma.productVariant.update({
      where: { id: variant.id },
      data: {
        stockQuantity,
        ...(lowStockThreshold !== undefined ? { lowStockThreshold } : {}),
        ...(allowBackorder !== undefined ? { allowBackorder } : {}),
        movements: {
          push: {
            id: crypto.randomUUID(),
            delta,
            reason: 'ADMIN_ADJUSTMENT',
            referenceId: null,
            createdBy: actorEmail ?? null,
            createdAt: new Date(),
          },
        },
      },
    });
  }
}
