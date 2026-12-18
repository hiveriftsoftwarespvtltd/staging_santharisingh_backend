import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  MinLength,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { ProductStatus } from '@prisma/client';

export class UpdateProductDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  slug?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  subtitle?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsArray()
  highlights?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  price?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  compareAtPrice?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  sku?: string;

  @ApiPropertyOptional({ enum: ProductStatus })
  @IsOptional()
  @IsEnum(ProductStatus)
  status?: ProductStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  seoTitle?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  metaDescription?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  ogImageUrl?: string;
}

export class CreateProductDto extends UpdateProductDto {
  @IsString()
  @MinLength(2)
  declare name: string;

  @IsString()
  @MinLength(2)
  declare slug: string;

  @IsString()
  declare description: string;

  @IsNumber()
  @Min(0)
  declare price: number;

  @IsString()
  declare sku: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  initialStock?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  variantTitle?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  variantSubtitle?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsArray()
  images?: Array<{
    url: string;
    mediaType?: 'IMAGE' | 'VIDEO';
    altText?: string;
    isPrimary?: boolean;
  }>;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  replaceActiveProduct?: boolean;
}

export class CreateVariantDto {
  @IsString() @MinLength(1) title!: string;
  @IsOptional() @IsString() subtitle?: string;
  @IsOptional() @IsString() badgeText?: string;
  @IsString() @MinLength(2) sku!: string;
  @IsNumber() @Min(0) price!: number;
  @IsOptional() @IsNumber() @Min(0) compareAtPrice?: number | null;
  @IsOptional() @IsInt() @Min(1) packCount?: number;
  @IsOptional() @IsInt() @Min(1) capsuleCount?: number;
  @IsOptional() @IsInt() @Min(1) netWeightGrams?: number;
  @IsOptional() @IsBoolean() isDefault?: boolean;
  @IsOptional() @IsInt() @Min(0) stockQuantity?: number;
}

export class UpdateVariantDto {
  @IsOptional() @IsString() title?: string;
  @IsOptional() @IsString() subtitle?: string;
  @IsOptional() @IsString() badgeText?: string | null;
  @IsOptional() @IsString() sku?: string;
  @IsOptional() @IsNumber() @Min(0) price?: number;
  @IsOptional() @IsNumber() @Min(0) compareAtPrice?: number | null;
  @IsOptional() @IsInt() @Min(1) packCount?: number;
  @IsOptional() @IsInt() @Min(1) capsuleCount?: number;
  @IsOptional() @IsInt() @Min(1) netWeightGrams?: number;
  @IsOptional() @IsBoolean() isDefault?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
