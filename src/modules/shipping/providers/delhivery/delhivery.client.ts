import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ShippingRepository } from '../../repositories/shipping.repository';
import {
  BookingOutcome,
  CourierCapabilities,
  CourierLabelResult,
  CourierPickupInput,
  CourierPickupOutcome,
  CourierProviderPort,
  CourierWarehouseInput,
  ForwardBookingInput,
  NormalizedRateQuote,
  NormalizedServiceability,
  NormalizedTrackingPayload,
  ReverseBookingInput,
} from '../courier.interface';
import {
  DelhiveryApiUnavailableError,
  DelhiveryBookingRejectedError,
  DelhiveryBookingTimeoutError,
  DelhiveryConfigurationError,
  DelhiveryRateLimitError,
} from './delhivery.errors';
import {
  buildForwardManifestData,
  buildReverseManifestData,
  maskSensitiveShippingData,
  normalizeTrackingResponse,
} from './delhivery.mapper';
import {
  ConfigurationBlocker,
  DelhiveryCmuResponse,
  DelhiveryKinkoRateItem,
  DelhiveryPincodeResponse,
  DelhiveryTrackingResponse,
} from './delhivery.types';

@Injectable()
export class DelhiveryClient implements CourierProviderPort {
  private readonly logger = new Logger(DelhiveryClient.name);
  private readonly recentRequestTimestamps: number[] = [];

  constructor(
    private readonly config: ConfigService,
    private readonly repo: ShippingRepository,
  ) {}

  get environment(): 'staging' | 'production' {
    return this.config.get<'staging' | 'production'>('DELHIVERY_ENV') === 'production'
      ? 'production'
      : 'staging';
  }

  get baseUrl(): string {
    const custom = (this.config.get<string>('DELHIVERY_BASE_URL') || '').trim().replace(/\/+$/, '');
    if (custom) return custom;
    return this.environment === 'production'
      ? 'https://track.delhivery.com'
      : 'https://staging-express.delhivery.com';
  }

  get hasApiToken(): boolean {
    return Boolean((this.config.get<string>('DELHIVERY_API_TOKEN') || '').trim());
  }

  private get apiToken(): string {
    const token = (this.config.get<string>('DELHIVERY_API_TOKEN') || '').trim();
    if (!token) {
      throw new DelhiveryConfigurationError(
        'DELHIVERY_API_TOKEN is not configured in backend environment.',
      );
    }
    return token;
  }

  get timeoutMs(): number {
    return Number(this.config.get<number>('DELHIVERY_API_TIMEOUT_MS') || 15000);
  }

  get maxRetries(): number {
    return Number(this.config.get<number>('DELHIVERY_MAX_RETRIES') ?? 3);
  }

  getCapabilities(): CourierCapabilities {
    return {
      provider: 'DELHIVERY',
      environment: this.environment,
      enabled: Boolean(this.config.get<boolean>('DELHIVERY_ENABLED')),
      prepaidOnly: true,
      domesticOnly: true,
      manualBooking: this.config.get<boolean>('DELHIVERY_MANUAL_BOOKING') ?? true,
      autoBooking: this.config.get<boolean>('DELHIVERY_AUTO_BOOKING') ?? false,
      bulkBooking: this.config.get<boolean>('DELHIVERY_BULK_BOOKING') ?? true,
      autoPickup: this.config.get<boolean>('DELHIVERY_AUTO_PICKUP') ?? false,
      trackingSync: this.config.get<boolean>('DELHIVERY_TRACKING_SYNC_ENABLED') ?? true,
      webhooks: this.config.get<boolean>('DELHIVERY_WEBHOOK_ENABLED') ?? false,
      ndr: this.config.get<boolean>('DELHIVERY_NDR_ENABLED') ?? false,
      rto: this.config.get<boolean>('DELHIVERY_RTO_ENABLED') ?? true,
      reversePickup: this.config.get<boolean>('DELHIVERY_REVERSE_PICKUP_ENABLED') ?? false,
      returnQc: this.config.get<boolean>('DELHIVERY_RETURN_QC_ENABLED') ?? false,
    };
  }

  getConfigurationBlockers(defaultWarehouse?: any): ConfigurationBlocker[] {
    const blockers: ConfigurationBlocker[] = [];

    if (!this.hasApiToken) {
      blockers.push({
        key: 'DELHIVERY_API_TOKEN',
        label: 'Delhivery API Token',
        severity: 'BLOCKER',
        message: 'Configure DELHIVERY_API_TOKEN in backend server .env.',
      });
    }

    if (!(this.config.get<string>('DELHIVERY_CLIENT_NAME') || '').trim()) {
      blockers.push({
        key: 'DELHIVERY_CLIENT_NAME',
        label: 'Delhivery Client Account Name',
        severity: 'WARNING',
        message: 'Optional reference: configure DELHIVERY_CLIENT_NAME from Delhivery One Company Details.',
      });
    }

    const whRegistered =
      (defaultWarehouse?.registeredName || '').trim() ||
      (this.config.get<string>('DELHIVERY_PICKUP_LOCATION') || '').trim();
    if (!whRegistered || !defaultWarehouse?.isVerifiedWithProvider) {
      blockers.push({
        key: 'DELHIVERY_PICKUP_LOCATION',
        label: 'Registered Pickup Warehouse Name',
        severity: 'BLOCKER',
        message:
          'Verify exact registered Pickup Location Name in Delhivery One before booking live shipments.',
      });
    }

    if (
      !(
        (defaultWarehouse?.contactName || '').trim() &&
        (defaultWarehouse?.contactPhone || '').trim() &&
        (defaultWarehouse?.contactEmail || '').trim()
      )
    ) {
      blockers.push({
        key: 'WAREHOUSE_CONTACT',
        label: 'Warehouse Contact Name / Phone / Email',
        severity: 'BLOCKER',
        message:
          'Add verified Delhi warehouse contact name, phone number, and email in Warehouse Management or .env.',
      });
    }

    if (!(this.config.get<string>('DELHIVERY_WEBHOOK_SECRET') || '').trim()) {
      blockers.push({
        key: 'DELHIVERY_WEBHOOK_SECRET',
        label: 'Webhook Verification Secret',
        severity: 'WARNING',
        message: 'Recommended before activating DELHIVERY_WEBHOOK_ENABLED in production.',
      });
    }

    return blockers;
  }

  private enforceRateLimitWindow() {
    const now = Date.now();
    while (this.recentRequestTimestamps.length > 0 && now - this.recentRequestTimestamps[0] > 60_000) {
      this.recentRequestTimestamps.shift();
    }
    if (this.recentRequestTimestamps.length >= 250) {
      throw new DelhiveryRateLimitError();
    }
    this.recentRequestTimestamps.push(now);
  }

  private async logApiCall(entry: {
    operation: string;
    method: string;
    endpoint: string;
    requestSummary?: any;
    responseStatus?: number;
    responseSummary?: any;
    success: boolean;
    durationMs: number;
    errorMessage?: string;
  }) {
    try {
      await this.repo.createApiLog({
        operation: entry.operation,
        method: entry.method,
        endpoint: entry.endpoint,
        environment: this.environment,
        requestSummary: maskSensitiveShippingData(entry.requestSummary ?? null),
        responseStatus: entry.responseStatus,
        responseSummary: maskSensitiveShippingData(entry.responseSummary ?? null),
        success: entry.success,
        durationMs: entry.durationMs,
        errorMessage: entry.errorMessage ? String(entry.errorMessage).slice(0, 300) : undefined,
      });
      if (entry.success) {
        await this.repo.updateShippingSettings({ lastSuccessfulApiAt: new Date() });
      }
    } catch {
      // Never break courier workflows if diagnostic log write fails
    }
  }

  /**
   * Executes HTTP requests with timeout and sanitized logging.
   * Retries ONLY idempotent read (`GET`) calls with exponential backoff + jitter.
   */
  private extractProviderErrorMessage(parsed: any, statusCode: number): string {
    if (!parsed) return `Delhivery API returned HTTP ${statusCode}`;
    if (typeof parsed === 'string') return parsed.trim() || `Delhivery API returned HTTP ${statusCode}`;

    const direct =
      parsed.rmk ||
      parsed.message ||
      parsed.detail ||
      parsed.error ||
      parsed.prepaid ||
      parsed.pr_exist;
    if (typeof direct === 'string' && direct.trim()) {
      return direct.trim();
    }

    if (typeof parsed === 'object') {
      for (const [, val] of Object.entries(parsed)) {
        if (typeof val === 'string' && val.trim()) return val.trim();
        if (Array.isArray(val) && typeof val[0] === 'string' && val[0].trim()) {
          return val[0].trim();
        }
      }
    }

    return `Delhivery API returned HTTP ${statusCode}`;
  }

  private async requestJson<T = any>(params: {
    operation: string;
    method: 'GET' | 'POST';
    path: string;
    query?: Record<string, string | number | undefined>;
    jsonBody?: any;
    formBody?: Record<string, string>;
    idempotentRead: boolean;
  }): Promise<{ status: number; data: T }> {
    const token = this.apiToken;
    const url = new URL(`${this.baseUrl}${params.path}`);
    if (params.query) {
      for (const [k, v] of Object.entries(params.query)) {
        if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
      }
    }

    const attempts = params.idempotentRead ? Math.max(1, this.maxRetries + 1) : 1;
    let lastErr: any;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      this.enforceRateLimitWindow();
      const start = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const headers: Record<string, string> = {
          Authorization: `Token ${token}`,
          Accept: 'application/json',
        };
        let body: string | undefined;

        if (params.formBody) {
          headers['Content-Type'] = 'application/x-www-form-urlencoded';
          body = new URLSearchParams(params.formBody).toString();
        } else if (params.jsonBody !== undefined) {
          headers['Content-Type'] = 'application/json';
          body = JSON.stringify(params.jsonBody);
        }

        const res = await fetch(url.toString(), {
          method: params.method,
          headers,
          body,
          signal: controller.signal,
        });

        const text = await res.text();
        let parsed: any = null;
        try {
          parsed = text ? JSON.parse(text) : {};
        } catch {
          parsed = { rawText: text };
        }

        const durationMs = Date.now() - start;

        if (res.status === 429) {
          await this.logApiCall({
            operation: params.operation,
            method: params.method,
            endpoint: params.path,
            requestSummary: params.query || params.jsonBody || { form: true },
            responseStatus: res.status,
            responseSummary: parsed,
            success: false,
            durationMs,
            errorMessage: 'HTTP 429 Rate Limit',
          });
          throw new DelhiveryRateLimitError();
        }

        if (!res.ok) {
          const providerMsg = this.extractProviderErrorMessage(parsed, res.status);
          await this.logApiCall({
            operation: params.operation,
            method: params.method,
            endpoint: params.path,
            requestSummary: params.query || params.jsonBody || { form: true },
            responseStatus: res.status,
            responseSummary: parsed,
            success: false,
            durationMs,
            errorMessage: providerMsg,
          });
          throw new DelhiveryApiUnavailableError(providerMsg, res.status);
        }

        await this.logApiCall({
          operation: params.operation,
          method: params.method,
          endpoint: params.path,
          requestSummary: params.query || params.jsonBody || { form: true },
          responseStatus: res.status,
          responseSummary: parsed,
          success: true,
          durationMs,
        });

        return { status: res.status, data: parsed as T };
      } catch (err: any) {
        lastErr = err;
        const durationMs = Date.now() - start;
        const isAbort = err?.name === 'AbortError';

        if (!(err instanceof DelhiveryApiUnavailableError || err instanceof DelhiveryRateLimitError)) {
          await this.logApiCall({
            operation: params.operation,
            method: params.method,
            endpoint: params.path,
            requestSummary: params.query || params.jsonBody || { form: true },
            success: false,
            durationMs,
            errorMessage: isAbort ? `Timeout after ${this.timeoutMs}ms` : err?.message || 'Network failure',
          });
        }

        if (!params.idempotentRead) {
          if (isAbort && params.operation === 'CMU_BOOK_SHIPMENT') {
            throw new DelhiveryBookingTimeoutError();
          }
          throw err;
        }

        if (attempt < attempts) {
          const baseDelay = Math.min(4000, 250 * 2 ** (attempt - 1));
          const jitter = Math.floor(Math.random() * 200);
          await new Promise((r) => setTimeout(r, baseDelay + jitter));
        }
      } finally {
        clearTimeout(timer);
      }
    }

    if (lastErr instanceof DelhiveryRateLimitError || lastErr instanceof DelhiveryApiUnavailableError) {
      throw lastErr;
    }
    throw new DelhiveryApiUnavailableError(lastErr?.message || 'Delhivery API unreachable');
  }

  async checkPincodeServiceability(pincode: string): Promise<NormalizedServiceability> {
    const cleanPin = String(pincode || '').trim();
    if (!/^[1-9][0-9]{5}$/.test(cleanPin)) {
      return {
        pincode: cleanPin,
        serviceable: false,
        prepaidServiceable: false,
        reversePickupAvailable: false,
        embargo: false,
        city: null,
        stateCode: null,
        estimatedDays: null,
        reason: 'Please enter a valid 6-digit Indian pincode.',
        checkedAt: new Date(),
      };
    }

    const { data } = await this.requestJson<DelhiveryPincodeResponse>({
      operation: 'PINCODE_SERVICEABILITY',
      method: 'GET',
      path: '/c/api/pin-codes/json/',
      query: { filter_codes: cleanPin },
      idempotentRead: true,
    });

    const entry = data?.delivery_codes?.[0]?.postal_code;
    if (!entry) {
      return {
        pincode: cleanPin,
        serviceable: false,
        prepaidServiceable: false,
        reversePickupAvailable: false,
        embargo: false,
        city: null,
        stateCode: null,
        estimatedDays: null,
        reason: 'Delivery is currently unavailable for this pincode.',
        checkedAt: new Date(),
      };
    }

    const remarks = String(entry.remarks || '').trim();
    const isNsz = remarks.toUpperCase().includes('NSZ');
    const prepaidOk = String(entry.pre_paid || '').toUpperCase() === 'Y' && !isNsz;

    return {
      pincode: cleanPin,
      serviceable: prepaidOk,
      prepaidServiceable: prepaidOk,
      reversePickupAvailable: String(entry.pickup || '').toUpperCase() === 'Y' && !isNsz,
      embargo: isNsz,
      city: entry.city || entry.district || null,
      stateCode: entry.state_code || null,
      estimatedDays: prepaidOk ? '3–5 business days' : null,
      reason: prepaidOk
        ? 'Prepaid delivery available.'
        : isNsz
          ? 'This area is temporarily embargoed (NSZ).'
          : 'Prepaid delivery is not serviceable for this pincode.',
      checkedAt: new Date(),
    };
  }

  async estimateRates(params: {
    originPincode: string;
    destinationPincode: string;
    weightGrams: number;
    shippingMode: 'Surface' | 'Express';
    shipmentStatusType?: 'Delivered' | 'RTO' | 'DTO';
  }): Promise<NormalizedRateQuote> {
    const md = params.shippingMode === 'Express' ? 'E' : 'S';
    const ss = params.shipmentStatusType || 'Delivered';
    const cgm = Math.max(1, Math.round(params.weightGrams));

    const { data } = await this.requestJson<DelhiveryKinkoRateItem[]>({
      operation: 'RATE_ESTIMATE_KINKO',
      method: 'GET',
      path: '/api/kinko/v1/invoice/charges/.json',
      query: {
        md,
        cgm,
        o_pin: params.originPincode,
        d_pin: params.destinationPincode,
        ss,
        pt: 'Prepaid',
      },
      idempotentRead: true,
    });

    const first = Array.isArray(data) ? data[0] : data;
    const total = Number(first?.total_amount ?? first?.gross_amount ?? 0);

    return {
      originPincode: params.originPincode,
      destinationPincode: params.destinationPincode,
      weightGrams: cgm,
      volumetricWeightGrams: cgm,
      chargeableWeightGrams: Number(first?.charged_weight || cgm),
      shippingMode: params.shippingMode === 'Express' ? 'EXPRESS' : 'SURFACE',
      paymentMode: 'Prepaid',
      estimatedCost: Number.isFinite(total) ? Number(total.toFixed(2)) : 0,
      chargedWeightGrams: first?.charged_weight ? Number(first.charged_weight) : undefined,
      zone: first?.zone || null,
      taxBreakdown: first?.tax_data || null,
      apiAvailable: true,
      note: 'Estimated freight via Delhivery Kinko calculator (not final billed invoice).',
      rawSummary: first || data,
    };
  }

  async bookForwardShipment(input: ForwardBookingInput): Promise<BookingOutcome> {
    const manifestPayload = buildForwardManifestData(input);
    const { data } = await this.requestJson<DelhiveryCmuResponse>({
      operation: 'CMU_BOOK_SHIPMENT',
      method: 'POST',
      path: '/api/cmu/create.json',
      formBody: {
        format: 'json',
        data: JSON.stringify(manifestPayload),
      },
      idempotentRead: false,
    });

    const pkg = Array.isArray(data?.packages) ? data.packages[0] : undefined;
    const awb = pkg?.waybill ? String(pkg.waybill).trim() : null;
    const ok = Boolean(data?.success) && Boolean(awb);

    if (!ok) {
      const reason =
        pkg?.remarks?.join('; ') ||
        data?.rmk ||
        'Delhivery rejected shipment manifestation.';
      throw new DelhiveryBookingRejectedError(reason, data);
    }

    return {
      success: true,
      awbNumber: awb,
      uploadWbn: data?.upload_wbn || null,
      remarks: pkg?.remarks?.join('; ') || data?.rmk || null,
      rawResponse: data,
    };
  }

  async bookReverseShipment(input: ReverseBookingInput): Promise<BookingOutcome> {
    const manifestPayload = buildReverseManifestData(input);
    const { data } = await this.requestJson<DelhiveryCmuResponse>({
      operation: 'CMU_BOOK_RVP_SHIPMENT',
      method: 'POST',
      path: '/api/cmu/create.json',
      formBody: {
        format: 'json',
        data: JSON.stringify(manifestPayload),
      },
      idempotentRead: false,
    });

    const pkg = Array.isArray(data?.packages) ? data.packages[0] : undefined;
    const awb = pkg?.waybill ? String(pkg.waybill).trim() : null;
    if (!data?.success || !awb) {
      const reason = pkg?.remarks?.join('; ') || data?.rmk || 'Delhivery rejected reverse pickup.';
      throw new DelhiveryBookingRejectedError(reason, data);
    }

    return {
      success: true,
      awbNumber: awb,
      uploadWbn: data?.upload_wbn || null,
      remarks: pkg?.remarks?.join('; ') || data?.rmk || null,
      rawResponse: data,
    };
  }

  async reconcileByReference(referenceNo: string): Promise<NormalizedTrackingPayload | null> {
    const { data } = await this.requestJson<DelhiveryTrackingResponse>({
      operation: 'RECONCILE_BY_REFERENCE',
      method: 'GET',
      path: '/api/v1/packages/json/',
      query: { ref_ids: referenceNo },
      idempotentRead: true,
    });

    const list = normalizeTrackingResponse(data);
    return list[0] || null;
  }

  async fetchTracking(awbs: string[]): Promise<NormalizedTrackingPayload[]> {
    const cleaned = awbs.map((w) => String(w || '').trim()).filter(Boolean);
    if (cleaned.length === 0) return [];

    const results: NormalizedTrackingPayload[] = [];
    // Official Delhivery batch limit: up to 50 AWBs per request
    for (let i = 0; i < cleaned.length; i += 50) {
      const chunk = cleaned.slice(i, i + 50);
      const { data } = await this.requestJson<DelhiveryTrackingResponse>({
        operation: 'TRACK_SHIPMENTS_BATCH',
        method: 'GET',
        path: '/api/v1/packages/json/',
        query: { waybill: chunk.join(',') },
        idempotentRead: true,
      });
      results.push(...normalizeTrackingResponse(data));
    }

    return results;
  }

  async fetchLabel(awb: string): Promise<CourierLabelResult> {
    const cleanAwb = String(awb || '').trim();
    const { data } = await this.requestJson<any>({
      operation: 'FETCH_PACKING_SLIP',
      method: 'GET',
      path: '/api/p/packing_slip',
      query: { wbns: cleanAwb, pdf: 'true' },
      idempotentRead: true,
    });

    const pkg = Array.isArray(data?.packages) ? data.packages[0] : data;
    const pdfUrl = pkg?.pdf_download_link || pkg?.label_url || data?.pdf_download_link || null;

    return {
      awbNumber: cleanAwb,
      pdfUrl,
      labelJson: pkg || data,
    };
  }

  async editShipment(input: {
    waybill: string;
    name?: string;
    add?: string;
    phone?: string;
    gm?: number;
    shipment_length?: number;
    shipment_width?: number;
    shipment_height?: number;
    product_details?: string;
  }) {
    const { data } = await this.requestJson<any>({
      operation: 'EDIT_SHIPMENT',
      method: 'POST',
      path: '/api/p/edit',
      jsonBody: input,
      idempotentRead: false,
    });

    const ok = String(data?.status || '').toLowerCase() === 'success' || data?.status === true;
    return {
      success: ok,
      message: data?.remark || data?.message || data?.error || undefined,
      rawResponse: data,
    };
  }

  async cancelShipment(waybill: string) {
    const { data } = await this.requestJson<any>({
      operation: 'CANCEL_SHIPMENT',
      method: 'POST',
      path: '/api/p/edit',
      jsonBody: {
        waybill,
        cancellation: 'true',
      },
      idempotentRead: false,
    });

    const ok = String(data?.status || '').toLowerCase() === 'success' || data?.status === true;
    return {
      success: ok,
      message: data?.remark || data?.message || data?.error || undefined,
      rawResponse: data,
    };
  }

  async requestPickup(input: CourierPickupInput): Promise<CourierPickupOutcome> {
    const { data } = await this.requestJson<any>({
      operation: 'CREATE_PICKUP_REQUEST',
      method: 'POST',
      path: '/fm/request/new/',
      jsonBody: {
        pickup_location: input.pickupLocation,
        pickup_date: input.pickupDate,
        pickup_time: input.pickupTime,
        expected_package_count: Number(input.expectedPackageCount),
      },
      idempotentRead: false,
    });

    const pickupId = data?.pickup_id ? String(data.pickup_id) : null;
    const ok = Boolean(pickupId) || String(data?.status || '').toLowerCase() === 'success';
    return {
      success: ok,
      providerPickupId: pickupId,
      message: data?.message || data?.prepaid || data?.pr_exist || undefined,
      rawResponse: data,
    };
  }

  async submitNdrAction(input: {
    waybill: string;
    act: 'RE-ATTEMPT' | 'DEFER_DLV' | 'EDIT_DETAILS';
    deferred_date?: string;
    name?: string;
    phone?: string;
    add?: string;
  }) {
    const payload = {
      data: [
        {
          waybill: input.waybill,
          act: input.act,
          ...(input.deferred_date ? { deferred_date: input.deferred_date } : {}),
          ...(input.name ? { name: input.name } : {}),
          ...(input.phone ? { phone: input.phone } : {}),
          ...(input.add ? { add: input.add } : {}),
        },
      ],
    };

    const { data } = await this.requestJson<any>({
      operation: 'SUBMIT_NDR_ACTION',
      method: 'POST',
      path: '/api/p/update',
      jsonBody: payload,
      idempotentRead: false,
    });

    const upl = data?.request_id || data?.upl || data?.UPL || null;
    return {
      success: Boolean(upl) || Boolean(data?.success),
      uplId: upl ? String(upl) : null,
      rawResponse: data,
    };
  }

  async createWarehouse(input: CourierWarehouseInput) {
    const { data } = await this.requestJson<any>({
      operation: 'CREATE_WAREHOUSE',
      method: 'POST',
      path: '/api/backend/clientwarehouse/create/',
      jsonBody: {
        name: input.name,
        registered_name: input.registeredName || input.name,
        address: input.address,
        city: input.city,
        state: input.state,
        pin: input.pincode,
        country: input.country || 'India',
        phone: input.phone,
        email: input.email,
        return_address: input.returnAddress || input.address,
        return_city: input.returnCity || input.city,
        return_state: input.returnState || input.state,
        return_pin: input.returnPincode || input.pincode,
        return_country: input.returnCountry || 'India',
      },
      idempotentRead: false,
    });

    return {
      success: Boolean(data?.success) || !data?.error,
      rawResponse: data,
    };
  }

  async editWarehouse(input: CourierWarehouseInput) {
    const { data } = await this.requestJson<any>({
      operation: 'EDIT_WAREHOUSE',
      method: 'POST',
      path: '/api/backend/clientwarehouse/edit/',
      jsonBody: {
        name: input.name,
        address: input.address,
        city: input.city,
        state: input.state,
        pin: input.pincode,
        country: input.country || 'India',
        phone: input.phone,
        email: input.email,
        return_address: input.returnAddress || input.address,
        return_city: input.returnCity || input.city,
        return_state: input.returnState || input.state,
        return_pin: input.returnPincode || input.pincode,
        return_country: input.returnCountry || 'India',
      },
      idempotentRead: false,
    });

    return {
      success: Boolean(data?.success) || !data?.error,
      rawResponse: data,
    };
  }

  /**
   * Read-only diagnostic connectivity probe using Delhi Main Warehouse pincode (110053).
   */
  async healthCheck(): Promise<{
    reachable: boolean;
    tokenConfigured: boolean;
    environment: 'staging' | 'production';
    message: string;
  }> {
    if (!this.hasApiToken) {
      return {
        reachable: false,
        tokenConfigured: false,
        environment: this.environment,
        message: 'DELHIVERY_API_TOKEN is missing from server environment.',
      };
    }

    try {
      const check = await this.checkPincodeServiceability('110053');
      await this.repo.updateShippingSettings({
        lastHealthCheckAt: new Date(),
        lastHealthStatus: check.serviceable ? 'HEALTHY' : 'DEGRADED',
      });
      return {
        reachable: true,
        tokenConfigured: true,
        environment: this.environment,
        message: check.serviceable
          ? 'Connected to Delhivery API (110053 serviceable).'
          : 'Connected to Delhivery API (110053 returned non-serviceable).',
      };
    } catch (err: any) {
      await this.repo.updateShippingSettings({
        lastHealthCheckAt: new Date(),
        lastHealthStatus: 'UNREACHABLE',
      });
      return {
        reachable: false,
        tokenConfigured: true,
        environment: this.environment,
        message: err?.message || 'Unable to reach Delhivery API.',
      };
    }
  }
}
