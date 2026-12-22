import { Body, Controller, Headers, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { WebhooksService } from './services/webhooks.service';

@ApiTags('Shipping Webhooks')
@Controller('webhooks')
export class ShippingWebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Post('delhivery')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Ingest Delhivery Scan Push webhook events idempotently' })
  handleDelhiveryScanPush(
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Body() body: any,
  ) {
    return this.webhooks.ingestDelhiveryWebhook(headers, body);
  }
}
