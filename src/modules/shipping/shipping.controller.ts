import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { ShippingRegion, UserRole } from '@prisma/client';
import * as crypto from 'crypto';
import { AuthUserPayload, CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../common/guards/optional-jwt-auth.guard';
import { CreateReturnDto, EstimateRatesDto } from './dto/shipping.dto';
import { ShippingRepository } from './repositories/shipping.repository';
import { RatesService } from './services/rates.service';
import { ReturnsService } from './services/returns.service';
import { ServiceabilityService } from './services/serviceability.service';
import { TrackingService } from './services/tracking.service';
import { ShippingService } from './shipping.service';

@ApiTags('Shipping')
@Controller()
export class ShippingController {
  constructor(
    private readonly shippingService: ShippingService,
    private readonly serviceability: ServiceabilityService,
    private readonly rates: RatesService,
    private readonly tracking: TrackingService,
    private readonly returns: ReturnsService,
    private readonly repo: ShippingRepository,
    private readonly config: ConfigService,
  ) {}

  private verifyOrderToken(orderId: string, orderNumber: string, token?: string): boolean {
    if (!token || typeof token !== 'string') return false;
    const secret = this.config.get<string>('JWT_SECRET') || 'fallback-dev-only-secret';
    const expected = crypto
      .createHmac('sha256', `${secret}:razorpay-order-access`)
      .update(`${orderId}:${orderNumber}`)
      .digest('hex')
      .slice(0, 32);
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(token.trim(), 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  @Get('shipping/estimate')
  @ApiOperation({ summary: 'Calculate Pan-India Prepaid customer shipping fee' })
  @ApiQuery({ name: 'region', enum: ShippingRegion, required: false })
  @ApiQuery({ name: 'subtotal', required: false })
  @ApiQuery({ name: 'postalCode', required: false })
  estimate(
    @Query('region') region: ShippingRegion = ShippingRegion.PAN_INDIA,
    @Query('subtotal') subtotalStr = '0',
    @Query('postalCode') postalCode?: string,
  ) {
    const subtotal = Math.max(0, Number(subtotalStr) || 0);
    return this.shippingService.calculateShipping(region, subtotal, postalCode);
  }

  @Get('shipping/serviceability/:pincode')
  @ApiOperation({ summary: 'Check Delhivery Prepaid Pan-India delivery serviceability for pincode' })
  checkPincode(@Param('pincode') pincode: string) {
    return this.serviceability.checkPincode(pincode);
  }

  @Post('shipping/rates')
  @ApiOperation({ summary: 'Calculate shipping rates and optional courier freight estimate' })
  calculateRates(@Body() dto: EstimateRatesDto) {
    return this.rates.estimateCourierCost(dto);
  }

  @Get('orders/:id/tracking')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Get sanitized customer shipment tracking timeline for an order' })
  async getOrderTracking(
    @Param('id') id: string,
    @Query('token') queryToken: string | undefined,
    @Query('email') queryEmail: string | undefined,
    @Headers('x-order-token') headerToken: string | undefined,
    @CurrentUser() user?: AuthUserPayload,
  ) {
    const order = await this.repo.getOrderWithDetails(id);
    if (!order) throw new NotFoundException('Order not found.');

    const isAdmin = user && (user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN);
    const isOwner = user && (order.userId === user.sub || order.customerEmail === user.email);
    const hasEmailMatch =
      Boolean(queryEmail) &&
      order.customerEmail.toLowerCase() === String(queryEmail).trim().toLowerCase();
    const hasToken = this.verifyOrderToken(order.id, order.orderNumber, queryToken || headerToken);

    if (!isAdmin && !isOwner && !hasEmailMatch && !hasToken) {
      throw new ForbiddenException('Order ownership verification or tracking token is required.');
    }

    return this.tracking.buildCustomerTrackingView(order);
  }

  @Post('orders/:id/returns')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Submit customer return or exchange request for a delivered order' })
  requestReturn(
    @Param('id') id: string,
    @Body() dto: CreateReturnDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.returns.createCustomerReturnRequest(id, dto, user);
  }
}
