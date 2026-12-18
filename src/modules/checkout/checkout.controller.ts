import { Body, Controller, Headers, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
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
import { PaymentMethod, ShippingRegion } from '@prisma/client';
import { CheckoutService } from './checkout.service';
import { OptionalJwtAuthGuard } from '../../common/guards/optional-jwt-auth.guard';
import { AuthUserPayload, CurrentUser } from '../../common/decorators/current-user.decorator';

class ShippingAddressDto {
  @IsString() @MinLength(3) line1!: string;
  @IsOptional() @IsString() line2?: string;
  @IsString() @MinLength(2) city!: string;
  @IsString() @MinLength(2) state!: string;
  @IsString() @MinLength(4) postalCode!: string;
  @IsString() @MinLength(2) country!: string;
}

class BuyNowItemDto {
  @IsString() variantId!: string;
  @IsInt() @Min(1) @Max(20) quantity!: number;
}

class CheckoutDto {
  @IsOptional() @IsString() sessionToken?: string;
  @IsOptional() @ValidateNested() @Type(() => BuyNowItemDto) buyNowItem?: BuyNowItemDto;
  @IsString() @MinLength(2) customerName!: string;
  @IsEmail() customerEmail!: string;
  @IsString() @MinLength(7) customerPhone!: string;
  @ValidateNested() @Type(() => ShippingAddressDto) shippingAddress!: ShippingAddressDto;
  @IsEnum(ShippingRegion) region!: ShippingRegion;
  @IsEnum(PaymentMethod) paymentMethod!: PaymentMethod;
  @IsOptional() @IsString() couponCode?: string;
  @IsOptional() @IsString() idempotencyKey?: string;
}

@ApiTags('Checkout')
@Controller('checkout')
@UseGuards(OptionalJwtAuthGuard)
export class CheckoutController {
  constructor(private readonly checkoutService: CheckoutService) {}

  @Post()
  @ApiOperation({ summary: 'Validate pricing/stock/coupons on server and create checkout order' })
  checkout(
    @Headers('x-cart-session') headerSession: string | undefined,
    @Headers('idempotency-key') headerIdempotency: string | undefined,
    @Body() dto: CheckoutDto,
    @CurrentUser() user?: AuthUserPayload,
  ) {
    return this.checkoutService.createOrder({
      ...dto,
      sessionToken: dto.sessionToken || headerSession,
      idempotencyKey: dto.idempotencyKey || headerIdempotency,
      userId: user?.sub,
    });
  }
}
