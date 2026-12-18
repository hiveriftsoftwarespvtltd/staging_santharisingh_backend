import { Body, Controller, Delete, Get, NotFoundException, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsEnum, IsInt, IsOptional, IsString } from 'class-validator';
import { MediaType, UserRole } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { AuditService } from '../../common/services/audit.service';
import { AuthUserPayload, CurrentUser } from '../../common/decorators/current-user.decorator';

class CreateProductImageDto {
  @IsString() productId!: string;
  @IsString() url!: string;
  @IsOptional() @IsString() fallbackUrl?: string;
  @IsOptional() @IsString() posterUrl?: string;
  @IsOptional() @IsEnum(MediaType) mediaType?: MediaType;
  @IsOptional() @IsString() altText?: string;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
}

class UpdateProductImageDto {
  @IsOptional() @IsString() url?: string;
  @IsOptional() @IsString() altText?: string;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
}

class ReorderImagesDto {
  @IsArray()
  items!: Array<{ id: string; sortOrder: number }>;
}

@ApiTags('Product Images')
@Controller()
export class ProductImagesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get('products/:slug/images')
  @ApiOperation({ summary: 'Get ordered product gallery images and video' })
  async getImages(@Param('slug') slug: string) {
    const product = await this.prisma.product.findFirst({
      where: { slug, OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
    });
    if (!product) throw new NotFoundException('Product not found.');
    return [...(product.images || [])].sort((a, b) => a.sortOrder - b.sortOrder);
  }

  @Post('admin/product-images')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Add image/video to product gallery (Admin)' })
  async create(@Body() dto: CreateProductImageDto, @CurrentUser() user: AuthUserPayload) {
    const product = await this.prisma.product.findUnique({ where: { id: dto.productId } });
    if (!product) throw new NotFoundException('Product not found.');

    const img = {
      id: `img-${crypto.randomUUID().slice(0, 8)}`,
      url: dto.url,
      fallbackUrl: dto.fallbackUrl ?? null,
      posterUrl: dto.posterUrl ?? null,
      mediaType: dto.mediaType ?? MediaType.IMAGE,
      altText: dto.altText ?? null,
      sortOrder: dto.sortOrder ?? (product.images?.length ?? 0),
      isPrimary: dto.isPrimary ?? false,
    };

    await this.prisma.product.update({
      where: { id: product.id },
      data: { images: [...(product.images || []), img] },
    });

    await this.audit.log({
      adminId: user.adminId,
      actorEmail: user.email,
      action: 'ADD_PRODUCT_IMAGE',
      entityType: 'ProductImage',
      entityId: img.id,
      details: { url: img.url },
    });
    return img;
  }

  @Patch('admin/product-images/reorder')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Reorder gallery images (Admin)' })
  async reorder(@Body() dto: ReorderImagesDto) {
    const products = await this.prisma.product.findMany({ where: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] } });
    const orderMap = new Map(dto.items.map((i) => [i.id, i.sortOrder]));
    for (const p of products) {
      if ((p.images || []).some((img) => orderMap.has(img.id))) {
        const next = p.images.map((img) =>
          orderMap.has(img.id) ? { ...img, sortOrder: orderMap.get(img.id)! } : img,
        );
        await this.prisma.product.update({ where: { id: p.id }, data: { images: next } });
      }
    }
    return { success: true };
  }

  @Patch('admin/product-images/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update gallery image metadata (Admin)' })
  async update(@Param('id') id: string, @Body() dto: UpdateProductImageDto) {
    const products = await this.prisma.product.findMany({
      where: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
    });
    for (const p of products) {
      const idx = (p.images || []).findIndex((img) => img.id === id);
      if (idx >= 0) {
        const next = p.images.map((img, i) => {
          if (dto.isPrimary && i !== idx) {
            return { ...img, isPrimary: false };
          }
          if (i === idx) {
            return { ...img, ...dto };
          }
          return img;
        });
        await this.prisma.product.update({ where: { id: p.id }, data: { images: next } });
        return next[idx];
      }
    }
    throw new NotFoundException('Product image not found.');
  }

  @Delete('admin/product-images/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete gallery image (Admin)' })
  async remove(@Param('id') id: string, @CurrentUser() user: AuthUserPayload) {
    const products = await this.prisma.product.findMany({ where: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] } });
    for (const p of products) {
      if ((p.images || []).some((img) => img.id === id)) {
        const next = p.images.filter((img) => img.id !== id);
        await this.prisma.product.update({ where: { id: p.id }, data: { images: next } });
        await this.audit.log({
          adminId: user.adminId,
          actorEmail: user.email,
          action: 'DELETE_PRODUCT_IMAGE',
          entityType: 'ProductImage',
          entityId: id,
        });
        return { success: true };
      }
    }
    throw new NotFoundException('Product image not found.');
  }
}
