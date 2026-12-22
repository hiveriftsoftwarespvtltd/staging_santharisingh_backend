import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { mapDelhiveryScanToStatus, maskSensitiveShippingData } from '../providers/delhivery/delhivery.mapper';
import { ShippingRepository } from '../repositories/shipping.repository';
import { TrackingService } from './tracking.service';

@Injectable()
export class WebhooksService {
  private readonly logger = new Logger(WebhooksService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly repo: ShippingRepository,
    private readonly tracking: TrackingService,
  ) {}

  verifyWebhookAuth(headers: Record<string, string | string[] | undefined>) {
    const enabled = this.config.get<boolean>('DELHIVERY_WEBHOOK_ENABLED') ?? false;
    const expected = (this.config.get<string>('DELHIVERY_WEBHOOK_SECRET') || '').trim();

    if (!enabled) {
      throw new ForbiddenException('Delhivery webhook ingestion is currently disabled.');
    }

    if (!expected) {
      return;
    }

    const headerSecret =
      (headers['x-delhivery-webhook-secret'] as string) ||
      (headers['x-webhook-secret'] as string) ||
      ((headers['authorization'] as string) || '').replace(/^Bearer\s+/i, '');

    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from((headerSecret || '').trim(), 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new ForbiddenException('Invalid Delhivery webhook authentication secret.');
    }
  }

  async ingestDelhiveryWebhook(
    headers: Record<string, string | string[] | undefined>,
    payload: any,
  ) {
    this.verifyWebhookAuth(headers);

    const shipmentNode = payload?.Shipment || payload;
    const awb = String(shipmentNode?.AWB || shipmentNode?.waybill || payload?.waybill || '').trim();
    const statusObj = shipmentNode?.Status || {};
    const rawStatus = String(
      statusObj?.Status || payload?.scan || payload?.status || '',
    ).trim();
    const rawStatusCode = statusObj?.StatusCode || statusObj?.StatusType || null;
    const statusDateStr =
      statusObj?.StatusDateTime || payload?.scan_date || payload?.StatusDateTime || new Date().toISOString();
    const location = String(
      statusObj?.StatusLocation || payload?.location || '',
    ).trim();
    const instructions = String(
      statusObj?.Instructions || payload?.remarks || '',
    ).trim();

    if (!awb || !rawStatus) {
      throw new BadRequestException('Invalid Delhivery scan push payload: AWB and scan status required.');
    }

    const eventTime = new Date(statusDateStr);
    if (Number.isNaN(eventTime.getTime())) {
      throw new BadRequestException('Invalid scan timestamp in Delhivery webhook payload.');
    }

    const eventKey = crypto
      .createHash('sha256')
      .update(`${awb}:${rawStatus}:${eventTime.toISOString()}:${location}`)
      .digest('hex');

    const duplicate = await this.repo.findWebhookEvent(eventKey);
    if (duplicate) {
      return { received: true, duplicate: true, eventKey };
    }

    await this.repo.updateShippingSettings({ lastWebhookReceivedAt: new Date() });

    const found = await this.repo.findShipmentGlobally(awb);
    if (!found) {
      await this.repo.recordWebhookEvent({
        eventKey,
        awbNumber: awb,
        status: 'IGNORED',
        payload: maskSensitiveShippingData(payload),
        errorMessage: 'No local shipment matched AWB',
      });
      return { received: true, matched: false, awbNumber: awb };
    }

    try {
      const mapped = mapDelhiveryScanToStatus({
        status: rawStatus,
        statusType: statusObj?.StatusType,
        statusCode: rawStatusCode,
        instructions,
      });

      await this.tracking.applyTrackingPayloadToOrderShipment(
        found.order,
        found.shipmentIndex,
        {
          awbNumber: awb,
          referenceNo: shipmentNode?.ReferenceNo || null,
          currentStatus: mapped.mappedStatus,
          rawStatus,
          rawStatusCode,
          lastLocation: location || null,
          instructions: instructions || null,
          pickupDate: null,
          deliveredDate: mapped.mappedStatus === 'DELIVERED' ? eventTime : null,
          dispatchCount: Number(shipmentNode?.DispatchCount || 0),
          isNdr: mapped.isNdr,
          isRto: mapped.isRto,
          events: [
            {
              rawStatus,
              rawStatusCode,
              mappedStatus: mapped.mappedStatus,
              location: location || null,
              instructions: instructions || null,
              eventTime,
              isKnown: mapped.isKnown,
              isNdr: mapped.isNdr,
              isRto: mapped.isRto,
              rawPayload: maskSensitiveShippingData(payload),
            },
          ],
        },
        'WEBHOOK',
      );

      await this.repo.recordWebhookEvent({
        eventKey,
        awbNumber: awb,
        status: 'PROCESSED',
        payload: maskSensitiveShippingData(payload),
      });

      return { received: true, processed: true, awbNumber: awb, mappedStatus: mapped.mappedStatus };
    } catch (err: any) {
      await this.repo.recordWebhookEvent({
        eventKey,
        awbNumber: awb,
        status: 'FAILED',
        payload: maskSensitiveShippingData(payload),
        errorMessage: err?.message || 'Webhook processing error',
      });
      this.logger.error(`Failed Delhivery webhook ${awb}: ${err?.message}`);
      throw err;
    }
  }
}
