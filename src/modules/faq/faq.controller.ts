import { Body, Controller, Delete, Get, NotFoundException, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, MinLength } from 'class-validator';
import { UserRole } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';

class CreateFaqDto {
  @IsString() productId!: string;
  @IsString() category!: string;
  @IsString() @MinLength(5) question!: string;
  @IsString() @MinLength(5) answer!: string;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsBoolean() isPublished?: boolean;
}

class UpdateFaqDto {
  @IsOptional() @IsString() category?: string;
  @IsOptional() @IsString() question?: string;
  @IsOptional() @IsString() answer?: string;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsBoolean() isPublished?: boolean;
}

@ApiTags('FAQ')
@Controller()
export class FaqController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('products/:slug/faqs')
  @ApiOperation({ summary: 'Get published FAQs for a product' })
  async getPublicFaqs(@Param('slug') slug: string) {
    const product = await this.prisma.product.findFirst({
      where: { slug, OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
    });
    if (!product) throw new NotFoundException('Product not found.');
    return [...(product.faqs || [])]
      .filter((f) => f.isPublished)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }

  @Get('admin/faqs')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List all FAQs (Admin)' })
  async listAdmin() {
    const products = await this.prisma.product.findMany({ where: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] } });
    return products
      .flatMap((p) => (p.faqs || []).map((f) => ({ ...f, productId: p.id })))
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }

  @Post('admin/faqs')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create FAQ item (Admin)' })
  async create(@Body() dto: CreateFaqDto) {
    const product = await this.prisma.product.findUnique({ where: { id: dto.productId } });
    if (!product) throw new NotFoundException('Product not found.');

    const faq = {
      id: `faq-${crypto.randomUUID().slice(0, 8)}`,
      category: dto.category,
      question: dto.question,
      answer: dto.answer,
      sortOrder: dto.sortOrder ?? (product.faqs?.length ?? 0),
      isPublished: dto.isPublished ?? true,
    };
    await this.prisma.product.update({
      where: { id: product.id },
      data: { faqs: [...(product.faqs || []), faq] },
    });
    return { ...faq, productId: product.id };
  }

  @Patch('admin/faqs/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update FAQ item (Admin)' })
  async update(@Param('id') id: string, @Body() dto: UpdateFaqDto) {
    const products = await this.prisma.product.findMany({ where: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] } });
    for (const p of products) {
      const idx = (p.faqs || []).findIndex((f) => f.id === id);
      if (idx >= 0) {
        const next = [...p.faqs];
        next[idx] = { ...next[idx], ...dto };
        await this.prisma.product.update({ where: { id: p.id }, data: { faqs: next } });
        return { ...next[idx], productId: p.id };
      }
    }
    throw new NotFoundException('FAQ item not found.');
  }

  @Delete('admin/faqs/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete FAQ item (Admin)' })
  async delete(@Param('id') id: string) {
    const products = await this.prisma.product.findMany({ where: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] } });
    for (const p of products) {
      if ((p.faqs || []).some((f) => f.id === id)) {
        const next = p.faqs.filter((f) => f.id !== id);
        await this.prisma.product.update({ where: { id: p.id }, data: { faqs: next } });
        return { deleted: true, id };
      }
    }
    throw new NotFoundException('FAQ item not found.');
  }
}
