import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsOptional, IsString } from 'class-validator';
import { PaymentStatus, UserRole } from '@prisma/client';
import { Request } from 'express';
import { PaymentsService } from './payments.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { AuthUserPayload, CurrentUser } from '../../common/decorators/current-user.decorator';

class CreatePaymentOrderDto {
  @IsString() orderId!: string;
}

class VerifyPaymentDto {
  @IsString() orderId!: string;
  @IsString() razorpay_order_id!: string;
  @IsString() razorpay_payment_id!: string;
  @IsString() razorpay_signature!: string;
}

class TestGatewayAuthorizeDto {
  @IsString() providerOrderId!: string;
  @IsOptional() @IsBoolean() simulateFailure?: boolean;
}

class UpdatePaymentStatusDto {
  @IsEnum(PaymentStatus) status!: PaymentStatus;
  @IsOptional() @IsString() note?: string;
}

@ApiTags('Payments')
@Controller()
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post('payments/create-order')
  @ApiOperation({ summary: 'Create server-side payment order (CCAvenue or Razorpay)' })
  createOrder(@Body() dto: CreatePaymentOrderDto) {
    return this.paymentsService.createPaymentOrder(dto.orderId);
  }

  @Post('payments/test-gateway/authorize')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Test-mode Razorpay gateway simulator (active only when RAZORPAY_TEST_MODE=true)' })
  authorizeTest(@Body() dto: TestGatewayAuthorizeDto) {
    return this.paymentsService.authorizeTestGateway(dto.providerOrderId, Boolean(dto.simulateFailure));
  }

  @Post('payments/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify Razorpay payment signature server-side and capture order' })
  verify(@Body() dto: VerifyPaymentDto) {
    return this.paymentsService.verifyPayment(dto);
  }

  @Post('payments/webhook')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Process idempotent webhook with HMAC signature verification' })
  webhook(
    @Headers('x-razorpay-signature') signature: string,
    @Req() req: Request & { rawBody?: Buffer },
    @Body() body: any,
  ) {
    const raw = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(body);
    return this.paymentsService.handleWebhook(raw, signature || '', body);
  }

  @Get('admin/payments')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List all payment transactions (Admin)' })
  listAdmin() {
    return this.paymentsService.listAdmin();
  }

  @Patch('admin/payments/:id/status')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update payment transaction status (Admin)' })
  updateStatusAdmin(
    @Param('id') id: string,
    @Body() dto: UpdatePaymentStatusDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.paymentsService.updateStatusAdmin(id, dto.status, dto.note, user);
  }

  @Post('admin/payments/:id/refund')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Process refund and restock inventory (Admin)' })
  refund(@Param('id') id: string, @CurrentUser() user: AuthUserPayload) {
    return this.paymentsService.refundAdmin(id, user);
  }
}
