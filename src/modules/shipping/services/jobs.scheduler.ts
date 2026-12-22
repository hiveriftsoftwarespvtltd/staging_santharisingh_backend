import { Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ShippingRepository } from '../repositories/shipping.repository';
import { ShipmentsService } from './shipments.service';
import { TrackingService } from './tracking.service';

@Injectable()
export class ShippingJobsScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ShippingJobsScheduler.name);
  private workerTimer: NodeJS.Timeout | null = null;
  private syncTimer: NodeJS.Timeout | null = null;
  private runningWorker = false;
  private runningSync = false;

  constructor(
    private readonly repo: ShippingRepository,
    private readonly shipments: ShipmentsService,
    private readonly tracking: TrackingService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;

    this.workerTimer = setInterval(() => {
      void this.processDueJobs();
    }, 30_000);

    // Scheduled tracking fallback sync every 15 minutes by default
    this.syncTimer = setInterval(() => {
      void this.runScheduledTrackingSync();
    }, 15 * 60_000);

    this.logger.log('Delhivery durable shipping job worker & 15m tracking scheduler initialized.');
  }

  onModuleDestroy() {
    if (this.workerTimer) clearInterval(this.workerTimer);
    if (this.syncTimer) clearInterval(this.syncTimer);
  }

  async enqueueAutoBookingIfEnabled(orderId: string) {
    const settings = await this.repo.getShippingSettings();
    if (!settings?.delhiveryEnabled || !settings?.autoBookingEnabled) {
      return null;
    }

    return this.repo.enqueueJob({
      jobType: 'AUTO_BOOK_SHIPMENT',
      dedupeKey: `auto-book:${orderId}`,
      payload: { orderId },
      maxAttempts: 3,
    });
  }

  async runScheduledTrackingSync() {
    if (this.runningSync) return { skipped: true, reason: 'ALREADY_RUNNING' };
    this.runningSync = true;
    try {
      const settings = await this.repo.getShippingSettings();
      if (!settings?.trackingSyncEnabled || !settings?.delhiveryEnabled) {
        return { skipped: true, reason: 'SYNC_OR_DELHIVERY_DISABLED' };
      }
      return await this.tracking.syncActiveShipmentsBatch(50);
    } catch (err: any) {
      this.logger.warn(`Scheduled tracking sync failed: ${err?.message}`);
      return { skipped: false, error: err?.message };
    } finally {
      this.runningSync = false;
    }
  }

  async processDueJobs() {
    if (this.runningWorker) return;
    this.runningWorker = true;
    try {
      const jobs = await this.repo.claimNextDueJobs(5);
      for (const job of jobs) {
        const d = (job.details as any) || {};
        try {
          if (d.jobType === 'AUTO_BOOK_SHIPMENT' && d.payload?.orderId) {
            const booked = await this.shipments.bookForwardShipment(
              { orderId: d.payload.orderId },
              { email: 'auto-scheduler@santharisingh.com' },
            );
            await this.repo.updateJobState(job.id, 'COMPLETED', {
              result: { shipmentId: booked.id, awbNumber: booked.awbNumber },
              completedAt: new Date().toISOString(),
              lastError: null,
            });
          } else if (d.jobType === 'TRACKING_SYNC_BATCH') {
            const syncRes = await this.tracking.syncActiveShipmentsBatch(50);
            await this.repo.updateJobState(job.id, 'COMPLETED', {
              result: syncRes,
              completedAt: new Date().toISOString(),
              lastError: null,
            });
          } else {
            await this.repo.updateJobState(job.id, 'COMPLETED', {
              result: { ok: true },
              completedAt: new Date().toISOString(),
            });
          }
        } catch (err: any) {
          const attempts = Number(d.attempts || 1);
          const maxAttempts = Number(d.maxAttempts || 4);
          const isDead = attempts >= maxAttempts;
          const backoffMs = Math.min(30 * 60_000, 60_000 * 2 ** (attempts - 1));
          await this.repo.updateJobState(job.id, isDead ? 'DEAD_LETTER' : 'FAILED', {
            lastError: err?.message || 'Job failed',
            nextRunAt: new Date(Date.now() + backoffMs).toISOString(),
          });
        }
      }
    } finally {
      this.runningWorker = false;
    }
  }

  async retryJob(jobId: string) {
    const jobs = await this.repo.listJobs(200);
    const job = jobs.find((j: any) => j.id === jobId);
    if (!job) throw new NotFoundException('Background shipping job not found.');

    await this.repo.updateJobState(jobId, 'PENDING', {
      nextRunAt: new Date().toISOString(),
      lastError: null,
    });
    void this.processDueJobs();
    return { queued: true, jobId };
  }
}
