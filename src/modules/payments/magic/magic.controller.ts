import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUserPayload, CurrentUser } from '../../../common/decorators/current-user.decorator';
import { OptionalJwtAuthGuard } from '../../../common/guards/optional-jwt-auth.guard';
import {
  FailMagicCheckoutDto,
  InitiateMagicCheckoutDto,
  VerifyMagicCheckoutDto,
} from './magic.dto';
import { MagicCheckoutService } from './magic.service';

@ApiTags('Payments - Razorpay Magic Checkout')
@Controller()
export class MagicCheckoutController {
  constructor(private readonly magicService: MagicCheckoutService) {}

  @Post('payments/razorpay/magic/initiate')
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle({ default: { limit: 25, ttl: 60000 } })
  @ApiOperation({ summary: 'Create Razorpay Magic Checkout order with line_items & line_items_total' })
  initiate(
    @Headers('x-cart-session') headerSession: string | undefined,
    @Headers('idempotency-key') headerIdempotency: string | undefined,
    @Body() dto: InitiateMagicCheckoutDto,
    @CurrentUser() user?: AuthUserPayload,
  ) {
    return this.magicService.initiateMagicCheckout(dto, user, headerSession, headerIdempotency);
  }

  @Post('payments/razorpay/magic/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @ApiOperation({ summary: 'Verify Razorpay Magic Checkout Prepaid signature or COD order state' })
  verify(@Body() dto: VerifyMagicCheckoutDto) {
    return this.magicService.verifyMagicCheckout(dto);
  }

  @Post('payments/razorpay/magic/fail')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Release reserved stock when Magic Checkout fails or cancels' })
  fail(@Body() dto: FailMagicCheckoutDto) {
    return this.magicService.failMagicCheckout(dto);
  }

  @Get('payments/status/:orderId')
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @ApiOperation({
    summary: 'Fetch authoritative payment and order status protected by signed access token or JWT',
  })
  getStatus(
    @Param('orderId') orderId: string,
    @Query('token') queryToken: string | undefined,
    @Headers('x-order-token') headerToken: string | undefined,
    @CurrentUser() user?: AuthUserPayload,
  ) {
    return this.magicService.getPaymentStatus(orderId, queryToken || headerToken, user);
  }

  @Post('payments/razorpay/magic/shipping-info')
  @HttpCode(HttpStatus.OK)
  @UsePipes(new ValidationPipe({ whitelist: false, forbidNonWhitelisted: false, transform: false }))
  @ApiOperation({ summary: 'Razorpay Magic Checkout Shipping Info & COD Serviceability API' })
  shippingInfo(@Body() body: Record<string, any>) {
    return this.magicService.handleMagicShippingInfo(body);
  }

  @Post('payments/razorpay/magic/promotions')
  @HttpCode(HttpStatus.OK)
  @UsePipes(new ValidationPipe({ whitelist: false, forbidNonWhitelisted: false, transform: false }))
  @ApiOperation({ summary: 'Razorpay Magic Checkout Get Promotions API' })
  promotions(@Body() body: Record<string, any>) {
    return this.magicService.handleMagicPromotions(body);
  }

  @Post('payments/razorpay/magic/apply-promotion')
  @HttpCode(HttpStatus.OK)
  @UsePipes(new ValidationPipe({ whitelist: false, forbidNonWhitelisted: false, transform: false }))
  @ApiOperation({ summary: 'Razorpay Magic Checkout Apply Promotion API' })
  applyPromotion(@Body() body: Record<string, any>) {
    return this.magicService.handleMagicApplyPromotion(body);
  }

  @Post('payments/razorpay/magic/abandoned')
  @HttpCode(HttpStatus.OK)
  @UsePipes(new ValidationPipe({ whitelist: false, forbidNonWhitelisted: false, transform: false }))
  @ApiOperation({ summary: 'Razorpay Magic Checkout Abandoned Checkout Webhook' })
  abandoned(@Body() body: Record<string, any>) {
    return this.magicService.handleMagicAbandoned(body);
  }
}
