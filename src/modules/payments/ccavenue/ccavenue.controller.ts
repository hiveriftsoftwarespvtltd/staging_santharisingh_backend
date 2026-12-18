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
  Res,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { Response } from 'express';
import { AuthUserPayload, CurrentUser } from '../../../common/decorators/current-user.decorator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../../common/guards/optional-jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { CcavenueService } from './ccavenue.service';
import { InitiateCcavenuePaymentDto } from './dto/initiate-ccavenue-payment.dto';

@ApiTags('Payments - CCAvenue')
@Controller()
export class CcavenueController {
  constructor(private readonly ccavenueService: CcavenueService) {}

  @Post('payments/ccavenue/initiate')
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({
    summary: 'Validate order server-side and generate encrypted CCAvenue Hosted Checkout payload',
  })
  initiate(
    @Headers('x-cart-session') headerSession: string | undefined,
    @Headers('idempotency-key') headerIdempotency: string | undefined,
    @Headers('origin') originHeader: string | undefined,
    @Headers('referer') refererHeader: string | undefined,
    @Headers('x-forwarded-host') forwardedHost: string | undefined,
    @Headers('host') hostHeader: string | undefined,
    @Body() dto: InitiateCcavenuePaymentDto,
    @CurrentUser() user?: AuthUserPayload,
  ) {
    return this.ccavenueService.initiatePayment(
      dto,
      user,
      headerSession,
      headerIdempotency,
      {
        frontendOrigin: originHeader || refererHeader,
        backendHost: forwardedHost || hostHeader,
      },
    );
  }

  @Post('payments/ccavenue/callback')
  @HttpCode(HttpStatus.OK)
  @UsePipes(new ValidationPipe({ whitelist: false, forbidNonWhitelisted: false, transform: false }))
  @ApiOperation({
    summary: 'Process encrypted CCAvenue form-POST callback and redirect to verified status page',
  })
  async callback(@Body() body: Record<string, any>, @Res() res: Response) {
    const result = await this.ccavenueService.handleCallback(body?.encResp, 'callback');
    return res.redirect(302, result.redirectUrl);
  }

  @Post('payments/ccavenue/cancel')
  @HttpCode(HttpStatus.OK)
  @UsePipes(new ValidationPipe({ whitelist: false, forbidNonWhitelisted: false, transform: false }))
  @ApiOperation({
    summary: 'Process encrypted CCAvenue cancellation form-POST and redirect safely',
  })
  async cancel(@Body() body: Record<string, any>, @Res() res: Response) {
    const result = await this.ccavenueService.handleCallback(body?.encResp, 'cancel');
    return res.redirect(302, result.redirectUrl);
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
    return this.ccavenueService.getPaymentStatus(orderId, queryToken || headerToken, user);
  }

  @Post('admin/payments/:id/reconcile')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Reconcile CCAvenue transaction with official orderStatusTracker API (Admin)',
  })
  reconcile(@Param('id') id: string, @CurrentUser() user: AuthUserPayload) {
    return this.ccavenueService.reconcilePaymentWithCcavenue(id, user);
  }
}
