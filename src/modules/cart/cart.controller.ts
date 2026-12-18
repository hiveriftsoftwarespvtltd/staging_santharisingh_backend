import { Body, Controller, Delete, Get, Headers, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { ShippingRegion } from '@prisma/client';
import { CartService } from './cart.service';
import { OptionalJwtAuthGuard } from '../../common/guards/optional-jwt-auth.guard';
import { AuthUserPayload, CurrentUser } from '../../common/decorators/current-user.decorator';

class AddCartItemDto {
  @IsString() variantId!: string;
  @IsInt() @Min(1) @Max(20) quantity!: number;
  @IsOptional() @IsString() sessionToken?: string;
}

class UpdateCartItemDto {
  @IsInt() @Min(0) @Max(20) quantity!: number;
}

class ApplyCouponDto {
  @IsString() code!: string;
}

@ApiTags('Cart')
@Controller('cart')
@UseGuards(OptionalJwtAuthGuard)
export class CartController {
  constructor(private readonly cartService: CartService) {}

  @Get()
  @ApiOperation({ summary: 'Get or initialize shopping cart with server-validated pricing' })
  getCart(
    @Headers('x-cart-session') headerSession?: string,
    @Query('sessionToken') querySession?: string,
    @Query('region') region: ShippingRegion = ShippingRegion.PAN_INDIA,
    @CurrentUser() user?: AuthUserPayload,
  ) {
    return this.cartService.getCartSummary(headerSession || querySession, user?.sub, region);
  }

  @Post('items')
  @ApiOperation({ summary: 'Add item to cart' })
  addItem(
    @Headers('x-cart-session') headerSession: string | undefined,
    @Body() dto: AddCartItemDto,
    @CurrentUser() user?: AuthUserPayload,
  ) {
    return this.cartService.addItem(
      headerSession || dto.sessionToken,
      dto.variantId,
      dto.quantity,
      user?.sub,
    );
  }

  @Patch('items/:id')
  @ApiOperation({ summary: 'Update cart item quantity' })
  updateItem(
    @Headers('x-cart-session') headerSession: string,
    @Param('id') id: string,
    @Body() dto: UpdateCartItemDto,
    @CurrentUser() user?: AuthUserPayload,
  ) {
    return this.cartService.updateItem(headerSession, id, dto.quantity, user?.sub);
  }

  @Delete('items/:id')
  @ApiOperation({ summary: 'Remove cart item' })
  removeItem(
    @Headers('x-cart-session') headerSession: string,
    @Param('id') id: string,
    @CurrentUser() user?: AuthUserPayload,
  ) {
    return this.cartService.removeItem(headerSession, id, user?.sub);
  }

  @Post('coupon')
  @ApiOperation({ summary: 'Apply and validate coupon on cart' })
  applyCoupon(
    @Headers('x-cart-session') headerSession: string,
    @Body() dto: ApplyCouponDto,
    @CurrentUser() user?: AuthUserPayload,
  ) {
    return this.cartService.applyCoupon(headerSession, dto.code, user?.sub);
  }

  @Delete('coupon')
  @ApiOperation({ summary: 'Remove coupon from cart' })
  removeCoupon(
    @Headers('x-cart-session') headerSession: string,
    @CurrentUser() user?: AuthUserPayload,
  ) {
    return this.cartService.removeCoupon(headerSession, user?.sub);
  }
}
