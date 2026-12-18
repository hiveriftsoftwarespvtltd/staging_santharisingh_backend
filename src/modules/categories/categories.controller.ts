import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, MinLength } from 'class-validator';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';

class CreateCategoryDto {
  @IsString()
  @MinLength(2)
  name!: string;

  @IsString()
  @MinLength(2)
  slug!: string;

  @IsOptional()
  @IsString()
  description?: string;
}

@ApiTags('Categories')
@Controller()
export class CategoriesController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('categories')
  @ApiOperation({ summary: 'List active categories' })
  async findAll() {
    const products = await this.prisma.product.findMany({
      where: { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
      select: { categoryName: true, categorySlug: true },
    });
    const map = new Map<string, { id: string; name: string; slug: string }>();
    for (const p of products) {
      if (!map.has(p.categorySlug)) {
        map.set(p.categorySlug, { id: p.categorySlug, name: p.categoryName, slug: p.categorySlug });
      }
    }
    if (map.size === 0) {
      map.set('herbal-capsules', {
        id: 'herbal-capsules',
        name: 'Herbal Capsules',
        slug: 'herbal-capsules',
      });
    }
    return Array.from(map.values());
  }

  @Post('admin/categories')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a category metadata entry' })
  create(@Body() dto: CreateCategoryDto) {
    return { id: dto.slug, name: dto.name, slug: dto.slug, description: dto.description ?? null };
  }
}
