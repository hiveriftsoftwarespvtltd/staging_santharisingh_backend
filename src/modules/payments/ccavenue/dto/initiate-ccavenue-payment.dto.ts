import { Type } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ShippingRegion } from '@prisma/client';

export class CcavenueShippingAddressDto {
  @IsString() @MinLength(3) line1!: string;
  @IsOptional() @IsString() line2?: string;
  @IsString() @MinLength(2) city!: string;
  @IsString() @MinLength(2) state!: string;
  @IsString() @MinLength(4) postalCode!: string;
  @IsString() @MinLength(2) country!: string;
}

export class CcavenueBuyNowItemDto {
  @IsString() variantId!: string;
  @IsInt() @Min(1) @Max(20) quantity!: number;
}

export class InitiateCcavenuePaymentDto {
  @IsOptional() @IsString() retryOrderId?: string;
  @IsOptional() @IsString() accessToken?: string;
  @IsOptional() @IsString() productId?: string;
  @IsOptional() @IsString() variantId?: string;
  @IsOptional() @IsInt() @Min(1) @Max(20) quantity?: number;
  @IsOptional() @ValidateNested() @Type(() => CcavenueBuyNowItemDto) buyNowItem?: CcavenueBuyNowItemDto;
  @IsOptional() @IsString() sessionToken?: string;

  @IsOptional() @IsString() @MinLength(2) customerName?: string;
  @IsOptional() @IsEmail() customerEmail?: string;
  @IsOptional() @IsString() @MinLength(7) customerPhone?: string;
  @IsOptional() @ValidateNested() @Type(() => CcavenueShippingAddressDto) shippingAddress?: CcavenueShippingAddressDto;
  @IsOptional() @IsEnum(ShippingRegion) region?: ShippingRegion;
  @IsOptional() @IsString() couponCode?: string;
  @IsOptional() @IsString() idempotencyKey?: string;
}
