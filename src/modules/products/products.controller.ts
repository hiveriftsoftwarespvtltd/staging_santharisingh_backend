import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { ProductsService } from './products.service';
import {
  CreateProductDto,
  CreateVariantDto,
  UpdateProductDto,
  UpdateVariantDto,
} from './dto/product.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { AuthUserPayload, CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('Products')
@Controller()
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get('products')
  @ApiOperation({ summary: 'List active storefront products' })
  findAllPublic() {
    return this.productsService.findAllPublic();
  }

  @Get('products/featured/single')
  @ApiOperation({ summary: 'Get active primary single-product landing page data' })
  findPrimaryPublic() {
    return this.productsService.findPrimaryPublic();
  }

  @Get('products/:slug')
  @ApiOperation({ summary: 'Get full product landing page data by slug' })
  findBySlugPublic(@Param('slug') slug: string) {
    return this.productsService.findBySlugPublic(slug);
  }

  @Get('admin/products')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List all products for Admin CMS' })
  findAllAdmin() {
    return this.productsService.findAllAdmin();
  }

  @Post('admin/products')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create single-product catalog entry (Admin)' })
  createAdmin(@Body() dto: CreateProductDto, @CurrentUser() user: AuthUserPayload) {
    return this.productsService.createAdmin(dto, user);
  }

  @Patch('admin/products/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update product details, pricing, highlights & SEO (Admin)' })
  updateAdmin(
    @Param('id') id: string,
    @Body() dto: UpdateProductDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.productsService.updateAdmin(id, dto, user);
  }

  @Post('admin/products/:productId/variants')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create product pack variant (Admin)' })
  createVariantAdmin(
    @Param('productId') productId: string,
    @Body() dto: CreateVariantDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.productsService.createVariantAdmin(productId, dto, user);
  }

  @Patch('admin/variants/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update variant pricing, labels & default flag (Admin)' })
  updateVariantAdmin(
    @Param('id') id: string,
    @Body() dto: UpdateVariantDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.productsService.updateVariantAdmin(id, dto, user);
  }

  @Delete('admin/variants/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete product variant (Admin)' })
  deleteVariantAdmin(@Param('id') id: string, @CurrentUser() user: AuthUserPayload) {
    return this.productsService.deleteVariantAdmin(id, user);
  }

  @Delete('admin/products/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Archive/soft-delete product (Admin)' })
  softDeleteAdmin(@Param('id') id: string, @CurrentUser() user: AuthUserPayload) {
    return this.productsService.softDeleteAdmin(id, user);
  }
}
