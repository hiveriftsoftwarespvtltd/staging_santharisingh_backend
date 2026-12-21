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

export class MagicShippingAddressDto {
  @IsOptional() @IsString() line1?: string;
  @IsOptional() @IsString() line2?: string;
  @IsOptional() @IsString() city?: string;
  @IsOptional() @IsString() state?: string;
  @IsOptional() @IsString() postalCode?: string;
  @IsOptional() @IsString() country?: string;
}

export class MagicBuyNowItemDto {
  @IsString() variantId!: string;
  @IsInt() @Min(1) @Max(20) quantity!: number;
}

export class InitiateMagicCheckoutDto {
  @IsOptional() @IsString() retryOrderId?: string;
  @IsOptional() @IsString() accessToken?: string;
  @IsOptional() @IsString() productId?: string;
  @IsOptional() @IsString() variantId?: string;
  @IsOptional() @IsInt() @Min(1) @Max(20) quantity?: number;
  @IsOptional() @ValidateNested() @Type(() => MagicBuyNowItemDto) buyNowItem?: MagicBuyNowItemDto;
  @IsOptional() @IsString() sessionToken?: string;

  @IsOptional() @IsString() @MinLength(2) customerName?: string;
  @IsOptional() @IsEmail() customerEmail?: string;
  @IsOptional() @IsString() @MinLength(7) customerPhone?: string;
  @IsOptional() @ValidateNested() @Type(() => MagicShippingAddressDto) shippingAddress?: MagicShippingAddressDto;
  @IsOptional() @IsEnum(ShippingRegion) region?: ShippingRegion;
  @IsOptional() @IsString() couponCode?: string;
  @IsOptional() @IsString() idempotencyKey?: string;
}

export class VerifyMagicCheckoutDto {
  @IsString() orderId!: string;
  @IsString() razorpay_order_id!: string;
  @IsOptional() @IsString() razorpay_payment_id?: string;
  @IsOptional() @IsString() razorpay_signature?: string;
  @IsOptional() @IsString() accessToken?: string;
  @IsOptional() @IsString() payment_mode?: string;
}

export class FailMagicCheckoutDto {
  @IsString() orderId!: string;
  @IsString() razorpay_order_id!: string;
  @IsOptional() @IsString() reason?: string;
}
