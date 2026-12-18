import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsNumber, IsOptional, IsString } from 'class-validator';
import { UserRole } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { AuditService } from '../../common/services/audit.service';
import { AuthUserPayload, CurrentUser } from '../../common/decorators/current-user.decorator';

class UpdateProductContentDto {
  @IsOptional() @IsString() announcementText?: string;
  @IsOptional() @IsBoolean() promoBannerEnabled?: boolean;
  @IsOptional() @IsString() promoBannerTitle?: string;
  @IsOptional() @IsString() promoBannerSubtitle?: string;
  @IsOptional() @IsString() originEyebrow?: string;
  @IsOptional() @IsString() sanskritWord?: string;
  @IsOptional() @IsString() botanicalSubtitle?: string;
  @IsOptional() @IsString() storyHeadline?: string;
  @IsOptional() @IsString() storyHighlight?: string;
  @IsOptional() @IsArray() storyPillars?: any[];
  @IsOptional() @IsString() brandStoryEyebrow?: string;
  @IsOptional() @IsString() brandStoryTitle?: string;
  @IsOptional() @IsString() brandStoryBody?: string;
  @IsOptional() @IsString() sourcingDetails?: string;
  @IsOptional() @IsString() deliveryCommitment?: string;
  @IsOptional() @IsString() panIndiaShipping?: string;
  @IsOptional() @IsString() intlShipping?: string;
  @IsOptional() @IsString() orderTrackingNote?: string;
  @IsOptional() @IsString() finalCtaEyebrow?: string;
  @IsOptional() @IsString() finalCtaHeadline?: string;
  @IsOptional() @IsString() finalCtaDescription?: string;
  @IsOptional() @IsArray() trustBadges?: any[];
}

class UpdateUsageDto {
  @IsOptional() @IsString() eyebrow?: string;
  @IsOptional() @IsString() headline?: string;
  @IsOptional() @IsString() highlightText?: string;
  @IsOptional() @IsString() dailyDosage?: string;
  @IsOptional() @IsString() recommendedTime?: string;
  @IsOptional() @IsString() waterInstruction?: string;
  @IsOptional() @IsString() closingQuote?: string;
  @IsOptional() @IsArray() purityPills?: string[];
  @IsOptional() @IsArray() steps?: any[];
}

class UpdateSafetyDto {
  @IsOptional() @IsString() suitabilityTitle?: string;
  @IsOptional() @IsArray() suitabilityScenarios?: any[];
  @IsOptional() @IsArray() considerations?: string[];
  @IsOptional() @IsString() warnings?: string;
  @IsOptional() @IsString() contraindications?: string;
  @IsOptional() @IsString() disclaimer?: string;
}

class BenefitDto {
  @IsOptional() @IsString() stepNumber?: string;
  @IsOptional() @IsString() sanskritTerm?: string;
  @IsOptional() @IsString() title?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() supportingLabel?: string;
  @IsOptional() @IsNumber() focalX?: number;
  @IsOptional() @IsNumber() focalY?: number;
}

class IngredientDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() botanicalName?: string;
  @IsOptional() @IsString() source?: string;
  @IsOptional() @IsString() partUsed?: string;
  @IsOptional() @IsString() amountPerCapsule?: string;
  @IsOptional() @IsString() amountPerServing?: string;
  @IsOptional() @IsString() description?: string;
}

class SpecDto {
  @IsOptional() @IsString() specKey?: string;
  @IsOptional() @IsString() specLabel?: string;
  @IsOptional() @IsString() specValue?: string;
  @IsOptional() @IsString() groupName?: string;
}

@ApiTags('Product Content')
@Controller()
export class ProductContentController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get('products/:slug/content')
  @ApiOperation({ summary: 'Get product storytelling, benefits, ingredients, usage, and safety content' })
  async getPublicContent(@Param('slug') slug: string) {
    const product = await this.prisma.product.findFirst({
      where: { slug, OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
    });
    if (!product) throw new NotFoundException('Product not found.');
    return {
      content: product.content,
      ingredients: [...(product.ingredients || [])].sort((a, b) => a.sortOrder - b.sortOrder),
      benefits: [...(product.benefits || [])].sort((a, b) => a.sortOrder - b.sortOrder),
      specifications: [...(product.specifications || [])].sort((a, b) => a.sortOrder - b.sortOrder),
      usage: product.usage,
      safetyInformation: product.safetyInformation,
    };
  }

  @Patch('admin/product-content/:productId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update editorial product content (Admin CMS)' })
  async updateContent(
    @Param('productId') productId: string,
    @Body() dto: UpdateProductContentDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product || !product.content) throw new NotFoundException('Product content not found.');

    const mergedContent = { ...product.content, ...dto };
    await this.prisma.product.update({
      where: { id: productId },
      data: { content: mergedContent as any },
    });
    await this.audit.log({
      adminId: user.adminId,
      actorEmail: user.email,
      action: 'UPDATE_PRODUCT_CONTENT',
      entityType: 'ProductContent',
      entityId: productId,
      details: dto as any,
    });
    return mergedContent;
  }

  @Patch('admin/product-usage/:productId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update dosage and usage instructions (Admin CMS)' })
  async updateUsage(
    @Param('productId') productId: string,
    @Body() dto: UpdateUsageDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product || !product.usage) throw new NotFoundException('Product usage not found.');

    const merged = { ...product.usage, ...dto };
    await this.prisma.product.update({
      where: { id: productId },
      data: { usage: merged as any },
    });
    await this.audit.log({
      adminId: user.adminId,
      actorEmail: user.email,
      action: 'UPDATE_PRODUCT_USAGE',
      entityType: 'ProductUsage',
      entityId: productId,
    });
    return merged;
  }

  @Patch('admin/product-safety/:productId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update product safety & suitability information (Admin CMS)' })
  async updateSafety(
    @Param('productId') productId: string,
    @Body() dto: UpdateSafetyDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product || !product.safetyInformation) throw new NotFoundException('Safety info not found.');

    const merged = { ...product.safetyInformation, ...dto };
    await this.prisma.product.update({
      where: { id: productId },
      data: { safetyInformation: merged as any },
    });
    await this.audit.log({
      adminId: user.adminId,
      actorEmail: user.email,
      action: 'UPDATE_PRODUCT_SAFETY',
      entityType: 'ProductSafetyInformation',
      entityId: productId,
    });
    return merged;
  }

  // --- BENEFITS FULL CRUD ---
  @Post('admin/products/:productId/benefits')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create product benefit item (Admin CRUD)' })
  async createBenefit(@Param('productId') productId: string, @Body() dto: BenefitDto) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product) throw new NotFoundException('Product not found.');
    const list = product.benefits || [];
    const nextItem = {
      id: `ben-${crypto.randomUUID().slice(0, 8)}`,
      stepNumber: dto.stepNumber || String(list.length + 1).padStart(2, '0'),
      sanskritTerm: dto.sanskritTerm || 'स्मृति',
      title: dto.title || 'NEW BENEFIT',
      description: dto.description || '',
      supportingLabel: dto.supportingLabel ?? null,
      focalX: dto.focalX ?? 0.5,
      focalY: dto.focalY ?? 0.45,
      sortOrder: list.length,
    };
    await this.prisma.product.update({
      where: { id: productId },
      data: { benefits: [...list, nextItem] },
    });
    return nextItem;
  }

  @Patch('admin/product-benefits/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update a benefit item (Admin CMS)' })
  async updateBenefit(@Param('id') id: string, @Body() dto: BenefitDto) {
    const products = await this.prisma.product.findMany({
      where: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
    });
    for (const p of products) {
      const idx = (p.benefits || []).findIndex((b) => b.id === id);
      if (idx >= 0) {
        const next = [...p.benefits];
        next[idx] = { ...next[idx], ...dto };
        await this.prisma.product.update({ where: { id: p.id }, data: { benefits: next } });
        return next[idx];
      }
    }
    throw new NotFoundException('Benefit not found.');
  }

  @Delete('admin/product-benefits/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete a benefit item (Admin CRUD)' })
  async deleteBenefit(@Param('id') id: string) {
    const products = await this.prisma.product.findMany({
      where: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
    });
    for (const p of products) {
      if ((p.benefits || []).some((b) => b.id === id)) {
        const next = p.benefits.filter((b) => b.id !== id);
        await this.prisma.product.update({ where: { id: p.id }, data: { benefits: next } });
        return { deleted: true, id };
      }
    }
    throw new NotFoundException('Benefit not found.');
  }

  // --- INGREDIENTS FULL CRUD ---
  @Post('admin/products/:productId/ingredients')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create product ingredient item (Admin CRUD)' })
  async createIngredient(@Param('productId') productId: string, @Body() dto: IngredientDto) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product) throw new NotFoundException('Product not found.');
    const list = product.ingredients || [];
    const nextItem = {
      id: `ing-${crypto.randomUUID().slice(0, 8)}`,
      name: dto.name || 'Botanical Ingredient',
      botanicalName: dto.botanicalName || 'Bacopa monnieri',
      source: dto.source || 'Himalayan Foothills',
      partUsed: dto.partUsed || 'Whole Plant',
      amountPerCapsule: dto.amountPerCapsule || '500 mg',
      amountPerServing: dto.amountPerServing || '1000 mg',
      description: dto.description || '',
      sortOrder: list.length,
    };
    await this.prisma.product.update({
      where: { id: productId },
      data: { ingredients: [...list, nextItem] },
    });
    return nextItem;
  }

  @Patch('admin/product-ingredients/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update an ingredient item (Admin CMS)' })
  async updateIngredient(@Param('id') id: string, @Body() dto: IngredientDto) {
    const products = await this.prisma.product.findMany({
      where: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
    });
    for (const p of products) {
      const idx = (p.ingredients || []).findIndex((i) => i.id === id);
      if (idx >= 0) {
        const next = [...p.ingredients];
        next[idx] = { ...next[idx], ...dto };
        await this.prisma.product.update({ where: { id: p.id }, data: { ingredients: next } });
        return next[idx];
      }
    }
    throw new NotFoundException('Ingredient not found.');
  }

  @Delete('admin/product-ingredients/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete an ingredient item (Admin CRUD)' })
  async deleteIngredient(@Param('id') id: string) {
    const products = await this.prisma.product.findMany({
      where: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
    });
    for (const p of products) {
      if ((p.ingredients || []).some((i) => i.id === id)) {
        const next = p.ingredients.filter((i) => i.id !== id);
        await this.prisma.product.update({ where: { id: p.id }, data: { ingredients: next } });
        return { deleted: true, id };
      }
    }
    throw new NotFoundException('Ingredient not found.');
  }

  // --- SPECIFICATIONS FULL CRUD ---
  @Post('admin/products/:productId/specifications')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create product specification item (Admin CRUD)' })
  async createSpec(@Param('productId') productId: string, @Body() dto: SpecDto) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product) throw new NotFoundException('Product not found.');
    const list = product.specifications || [];
    const nextItem = {
      id: `spec-${crypto.randomUUID().slice(0, 8)}`,
      specKey: dto.specKey || `spec_${list.length + 1}`,
      specLabel: dto.specLabel || 'Specification',
      specValue: dto.specValue || '',
      groupName: dto.groupName || 'Formulation',
      sortOrder: list.length,
    };
    await this.prisma.product.update({
      where: { id: productId },
      data: { specifications: [...list, nextItem] },
    });
    return nextItem;
  }

  @Patch('admin/product-specifications/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update a specification item (Admin CMS)' })
  async updateSpec(@Param('id') id: string, @Body() dto: SpecDto) {
    const products = await this.prisma.product.findMany({
      where: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
    });
    for (const p of products) {
      const idx = (p.specifications || []).findIndex((s) => s.id === id);
      if (idx >= 0) {
        const next = [...p.specifications];
        next[idx] = { ...next[idx], ...dto };
        await this.prisma.product.update({ where: { id: p.id }, data: { specifications: next } });
        return next[idx];
      }
    }
    throw new NotFoundException('Specification not found.');
  }

  @Delete('admin/product-specifications/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete a specification item (Admin CRUD)' })
  async deleteSpec(@Param('id') id: string) {
    const products = await this.prisma.product.findMany({
      where: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
    });
    for (const p of products) {
      if ((p.specifications || []).some((s) => s.id === id)) {
        const next = p.specifications.filter((s) => s.id !== id);
        await this.prisma.product.update({ where: { id: p.id }, data: { specifications: next } });
        return { deleted: true, id };
      }
    }
    throw new NotFoundException('Specification not found.');
  }
}
