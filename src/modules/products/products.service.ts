import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { MediaType, ProductStatus, ReviewStatus } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/services/audit.service';
import { AuthUserPayload } from '../../common/decorators/current-user.decorator';
import {
  CreateProductDto,
  CreateVariantDto,
  UpdateProductDto,
  UpdateVariantDto,
} from './dto/product.dto';

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private formatProductResponse(product: any, extra?: { reviewSummary?: any }) {
    const sortedImages = [...(product.images || [])].sort((a, b) => a.sortOrder - b.sortOrder);
    const sortedIngredients = [...(product.ingredients || [])].sort((a, b) => a.sortOrder - b.sortOrder);
    const sortedBenefits = [...(product.benefits || [])].sort((a, b) => a.sortOrder - b.sortOrder);
    const sortedSpecs = [...(product.specifications || [])].sort((a, b) => a.sortOrder - b.sortOrder);
    const publishedFaqs = [...(product.faqs || [])]
      .filter((f) => f.isPublished !== false)
      .sort((a, b) => a.sortOrder - b.sortOrder);

    return {
      ...product,
      price: Number(product.price),
      compareAtPrice: product.compareAtPrice ? Number(product.compareAtPrice) : null,
      category: {
        name: product.categoryName || 'Herbal Capsules',
        slug: product.categorySlug || 'herbal-capsules',
      },
      images: sortedImages,
      ingredients: sortedIngredients,
      benefits: sortedBenefits,
      specifications: sortedSpecs,
      faqs: publishedFaqs,
      variants: (product.variants || []).map((v: any) => {
        const availableStock = Math.max(0, (v.stockQuantity ?? 0) - (v.reservedQuantity ?? 0));
        return {
          ...v,
          price: Number(v.price),
          compareAtPrice: v.compareAtPrice ? Number(v.compareAtPrice) : null,
          availableStock,
          inStock: Boolean(v.allowBackorder) || availableStock > 0,
        };
      }),
      ...(extra ?? {}),
    };
  }

  async findAllPublic() {
    const products = await this.prisma.product.findMany({
      where: {
        status: ProductStatus.ACTIVE,
        OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }],
      },
      include: {
        variants: { where: { isActive: true }, orderBy: { sortOrder: 'asc' } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return products.map((p) => this.formatProductResponse(p));
  }

  async findPrimaryPublic() {
    const active = await this.prisma.product.findMany({
      where: {
        status: ProductStatus.ACTIVE,
        OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }],
      },
      include: {
        variants: { where: { isActive: true }, orderBy: { sortOrder: 'asc' } },
      },
      orderBy: { updatedAt: 'desc' },
    });
    const product = active[0];
    if (!product) {
      throw new NotFoundException('No active storefront product configured.');
    }
    return this.attachReviewSummary(product);
  }

  async findBySlugPublic(slug: string) {
    const product = await this.prisma.product.findFirst({
      where: {
        slug,
        status: ProductStatus.ACTIVE,
        OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }],
      },
      include: {
        variants: {
          where: { isActive: true },
          orderBy: { sortOrder: 'asc' },
        },
      },
    });

    if (!product) {
      throw new NotFoundException(`Product '${slug}' not found.`);
    }

    return this.attachReviewSummary(product);
  }

  private async attachReviewSummary(product: any) {
    const approvedReviews = await this.prisma.review.findMany({
      where: { productId: product.id, status: ReviewStatus.APPROVED },
      select: { rating: true },
    });
    const totalReviews = approvedReviews.length;
    const averageRating =
      totalReviews > 0
        ? Number((approvedReviews.reduce((acc, r) => acc + r.rating, 0) / totalReviews).toFixed(2))
        : 5.0;

    return this.formatProductResponse(product, {
      reviewSummary: { averageRating, totalReviews },
    });
  }

  async findAllAdmin() {
    const products = await this.prisma.product.findMany({
      where: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
      include: {
        variants: { orderBy: { sortOrder: 'asc' } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return products.map((p) => this.formatProductResponse(p));
  }

  async createAdmin(dto: CreateProductDto, actor: AuthUserPayload) {
    if (dto.replaceActiveProduct) {
      await this.prisma.product.updateMany({
        where: {
          status: ProductStatus.ACTIVE,
          OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }],
        },
        data: { status: ProductStatus.ARCHIVED },
      });
    }

    const primaryUrl =
      dto.images?.find((im) => im.isPrimary)?.url ||
      dto.images?.[0]?.url ||
      dto.ogImageUrl ||
      '/assets/reference/IMG_5078.webp';

    const embeddedImages =
      dto.images && dto.images.length > 0
        ? dto.images.map((im, idx) => ({
            id: `img-${crypto.randomUUID().slice(0, 8)}`,
            url: im.url,
            fallbackUrl: im.url,
            posterUrl: null,
            mediaType: im.mediaType === 'VIDEO' ? MediaType.VIDEO : MediaType.IMAGE,
            altText: im.altText || dto.name,
            sortOrder: idx,
            isPrimary: im.isPrimary ?? idx === 0,
          }))
        : [
            {
              id: `img-${crypto.randomUUID().slice(0, 8)}`,
              url: primaryUrl,
              fallbackUrl: primaryUrl,
              posterUrl: null,
              mediaType: MediaType.IMAGE,
              altText: dto.name,
              sortOrder: 0,
              isPrimary: true,
            },
          ];

    const product = await this.prisma.product.create({
      data: {
        name: dto.name,
        slug: dto.slug,
        subtitle: dto.subtitle || 'FROM NEPAL’S MOUNTAINS | NOT FACTORY-MADE | NO MACHINE TOUCHED',
        description: dto.description,
        highlights: dto.highlights ?? ['500 mg per capsule', '100% Vegetarian Capsules'],
        price: dto.price,
        compareAtPrice: dto.compareAtPrice ?? null,
        sku: dto.sku,
        status: dto.status ?? ProductStatus.ACTIVE,
        seoTitle: dto.seoTitle ?? dto.name,
        metaDescription: dto.metaDescription ?? dto.description.slice(0, 155),
        ogImageUrl: primaryUrl,
        deletedAt: null,
        images: embeddedImages,
        content: {
          announcementText: 'GIFT MONTH - ONCE A YEAR, WE GIVE A LITTLE MORE GIFTS',
          promoBannerEnabled: false,
          promoBannerTitle: 'HARVEST BATCH OFFER',
          promoBannerSubtitle: 'EXCLUSIVE FOR WEBSITE VISITORS',
          originEyebrow: 'BRAHMI · FROM NEPAL’S MOUNTAINS',
          sanskritWord: 'ब्राह्मी',
          botanicalSubtitle: 'AYURVEDA’S TIME-HONOURED THINKING HERB',
          storyHeadline: 'IT GROWS WHERE WATER IS STILL.',
          storyHighlight: 'SO DOES A CLEAR MIND.',
          storyPillars: [
            { title: 'WHOLE PLANT', subtitle: 'EXTRACT & POWDER' },
            { title: '500 MG', subtitle: 'PER VEG CAPSULE' },
            { title: 'ZERO', subtitle: 'CAFFEINE · COLOUR · SWEETENER' },
          ],
          brandStoryEyebrow: 'FROM NEPAL’S WETLANDS TO YOUR DAILY TABLE',
          brandStoryTitle: 'NOT FACTORY-MADE. HANDLED WITH QUIET PRECISION.',
          brandStoryBody: dto.description,
          sourcingDetails: 'Single-origin mountain harvest, minimally processed.',
          deliveryCommitment: 'Dispatched within 24–48 business hours with tracking.',
          panIndiaShipping: 'Pan-India Express Dispatch: 3–5 business days.',
          intlShipping: 'International Dispatch: 7–12 business days.',
          orderTrackingNote: 'Live tracking link issued automatically upon dispatch.',
          finalCtaEyebrow: 'THE DAILY PRACTICE',
          finalCtaHeadline: 'A CLEAR MIND IS NOT BOUGHT IN A DAY.',
          finalCtaDescription: dto.description,
          trustBadges: [],
        },
        ingredients: [],
        benefits: [],
        specifications: [],
        usage: {
          eyebrow: 'FROM MARSH TO CAPSULE',
          headline: 'THE WHOLE PLANT.',
          highlightText: 'NOTHING ADDED.',
          dailyDosage: '1–2 CAPSULES A DAY',
          recommendedTime: 'AFTER YOUR MAIN MEAL',
          waterInstruction: '250 ML+ WATER, EVERY DAY',
          steps: [],
          purityPills: ['NO CAFFEINE', 'NO STIMULANTS', 'PLANT-BASED'],
          closingQuote: 'A CLEAR MIND IS NOT BOUGHT IN A DAY. IT IS GROWN, LIKE BRAHMI.',
        },
        safetyInformation: {
          suitabilityTitle: 'WHO SHOULD CONSIDER THIS PRODUCT',
          suitabilityScenarios: [],
          considerations: ['Intended for adults 18+ only.'],
          warnings: 'Discontinue use if you feel unwell.',
          contraindications: 'Consult your physician if pregnant, nursing, or on medication.',
          disclaimer:
            'ADULTS 18+ ONLY. A FOOD SUPPLEMENT, NOT A MEDICINE: NOT INTENDED TO DIAGNOSE, TREAT, CURE OR PREVENT ANY DISEASE.',
        },
        faqs: [],
      },
    });

    const stockQty = dto.initialStock ?? 100;
    await this.prisma.productVariant.create({
      data: {
        productId: product.id,
        title: dto.variantTitle || '1 BOX',
        subtitle: dto.variantSubtitle || '100 VEG CAPSULES',
        sku: `${dto.sku}-1BOX`,
        price: dto.price,
        compareAtPrice: dto.compareAtPrice ?? null,
        packCount: 1,
        capsuleCount: 100,
        netWeightGrams: 50,
        isDefault: true,
        sortOrder: 0,
        stockQuantity: stockQty,
        reservedQuantity: 0,
        lowStockThreshold: 15,
        allowBackorder: false,
        movements: [
          {
            id: crypto.randomUUID(),
            delta: stockQty,
            reason: 'INITIAL_STOCK',
            createdBy: actor.email,
            createdAt: new Date(),
          },
        ],
      },
    });

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'CREATE_PRODUCT',
      entityType: 'Product',
      entityId: product.id,
      details: { slug: product.slug, sku: product.sku },
    });
    return this.findAllAdmin().then((list) => list.find((p) => p.id === product.id) || product);
  }

  async updateAdmin(id: string, dto: UpdateProductDto, actor: AuthUserPayload) {
    const existing = await this.prisma.product.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Product not found.');

    const updated = await this.prisma.product.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.slug !== undefined ? { slug: dto.slug } : {}),
        ...(dto.subtitle !== undefined ? { subtitle: dto.subtitle } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.highlights !== undefined ? { highlights: dto.highlights } : {}),
        ...(dto.price !== undefined ? { price: dto.price } : {}),
        ...(dto.compareAtPrice !== undefined ? { compareAtPrice: dto.compareAtPrice } : {}),
        ...(dto.sku !== undefined ? { sku: dto.sku } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.seoTitle !== undefined ? { seoTitle: dto.seoTitle } : {}),
        ...(dto.metaDescription !== undefined ? { metaDescription: dto.metaDescription } : {}),
        ...(dto.ogImageUrl !== undefined ? { ogImageUrl: dto.ogImageUrl } : {}),
      },
    });

    if (dto.price !== undefined) {
      await this.prisma.productVariant.updateMany({
        where: { productId: id, isDefault: true },
        data: {
          price: dto.price,
          ...(dto.compareAtPrice !== undefined ? { compareAtPrice: dto.compareAtPrice } : {}),
        },
      });
    }

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'UPDATE_PRODUCT',
      entityType: 'Product',
      entityId: id,
      details: dto as unknown as Record<string, unknown>,
    });

    return updated;
  }

  async createVariantAdmin(productId: string, dto: CreateVariantDto, actor: AuthUserPayload) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { variants: true },
    });
    if (!product) throw new NotFoundException('Product not found.');

    if (dto.isDefault) {
      await this.prisma.productVariant.updateMany({
        where: { productId },
        data: { isDefault: false },
      });
    }

    const stockQty = dto.stockQuantity ?? 100;
    const variant = await this.prisma.productVariant.create({
      data: {
        productId,
        title: dto.title,
        subtitle: dto.subtitle ?? '100 VEG CAPSULES',
        badgeText: dto.badgeText ?? null,
        sku: dto.sku,
        price: dto.price,
        compareAtPrice: dto.compareAtPrice ?? null,
        packCount: dto.packCount ?? 1,
        capsuleCount: dto.capsuleCount ?? 100,
        netWeightGrams: dto.netWeightGrams ?? 50,
        isDefault: dto.isDefault ?? product.variants.length === 0,
        sortOrder: product.variants.length,
        stockQuantity: stockQty,
        reservedQuantity: 0,
        lowStockThreshold: 15,
        allowBackorder: false,
        movements: [
          {
            id: crypto.randomUUID(),
            delta: stockQty,
            reason: 'VARIANT_CREATED',
            createdBy: actor.email,
            createdAt: new Date(),
          },
        ],
      },
    });

    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'CREATE_VARIANT',
      entityType: 'ProductVariant',
      entityId: variant.id,
      details: { title: variant.title, price: variant.price },
    });
    return variant;
  }

  async updateVariantAdmin(variantId: string, dto: UpdateVariantDto, actor: AuthUserPayload) {
    const existing = await this.prisma.productVariant.findUnique({ where: { id: variantId } });
    if (!existing) throw new NotFoundException('Variant not found.');

    if (dto.isDefault) {
      await this.prisma.productVariant.updateMany({
        where: { productId: existing.productId },
        data: { isDefault: false },
      });
    }

    const updated = await this.prisma.productVariant.update({
      where: { id: variantId },
      data: dto,
    });
    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'UPDATE_VARIANT',
      entityType: 'ProductVariant',
      entityId: variantId,
      details: dto as unknown as Record<string, unknown>,
    });
    return updated;
  }

  async deleteVariantAdmin(variantId: string, actor: AuthUserPayload) {
    const existing = await this.prisma.productVariant.findUnique({ where: { id: variantId } });
    if (!existing) throw new NotFoundException('Variant not found.');

    const siblingCount = await this.prisma.productVariant.count({
      where: { productId: existing.productId },
    });
    if (siblingCount <= 1) {
      throw new BadRequestException('Cannot delete the only remaining variant of the product.');
    }

    await this.prisma.productVariant.delete({ where: { id: variantId } });
    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'DELETE_VARIANT',
      entityType: 'ProductVariant',
      entityId: variantId,
    });
    return { deleted: true, id: variantId };
  }

  async softDeleteAdmin(id: string, actor: AuthUserPayload) {
    const totalActive = await this.prisma.product.count({
      where: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
    });
    if (totalActive <= 1) {
      throw new BadRequestException('Cannot delete the only active storefront product.');
    }
    const updated = await this.prisma.product.update({
      where: { id },
      data: { deletedAt: new Date(), status: ProductStatus.ARCHIVED },
    });
    await this.audit.log({
      adminId: actor.adminId,
      actorEmail: actor.email,
      action: 'ARCHIVE_PRODUCT',
      entityType: 'Product',
      entityId: id,
    });
    return updated;
  }
}
