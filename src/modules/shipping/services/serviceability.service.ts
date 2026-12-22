import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NormalizedServiceability } from '../providers/courier.interface';
import { DelhiveryClient } from '../providers/delhivery/delhivery.client';
import {
  DelhiveryApiUnavailableError,
  DelhiveryConfigurationError,
} from '../providers/delhivery/delhivery.errors';
import { ShippingRepository } from '../repositories/shipping.repository';

@Injectable()
export class ServiceabilityService {
  private readonly logger = new Logger(ServiceabilityService.name);

  constructor(
    private readonly repo: ShippingRepository,
    private readonly config: ConfigService,
    private readonly delhivery: DelhiveryClient,
  ) {}

  private get cacheTtlSeconds(): number {
    return Number(this.config.get<number>('DELHIVERY_SERVICEABILITY_CACHE_TTL') || 1800);
  }

  static isIndiaCountry(country?: string | null): boolean {
    const c = String(country || 'India').trim().toUpperCase();
    return c === 'INDIA' || c === 'IN' || c === 'IND' || c === 'BHARAT';
  }

  static isValidIndianPincode(pincode?: string | null): boolean {
    return /^[1-9][0-9]{5}$/.test(String(pincode || '').trim());
  }

  async checkPincode(pincode: string): Promise<NormalizedServiceability> {
    const cleanPin = String(pincode || '').trim();
    if (!ServiceabilityService.isValidIndianPincode(cleanPin)) {
      return {
        pincode: cleanPin,
        serviceable: false,
        prepaidServiceable: false,
        reversePickupAvailable: false,
        embargo: false,
        city: null,
        stateCode: null,
        estimatedDays: null,
        reason: 'Enter a valid 6-digit Indian pincode (e.g. 110053).',
        checkedAt: new Date(),
      };
    }

    const now = new Date();
    const cached = await this.repo.getCachedPincode(cleanPin);
    if (cached) {
      return {
        pincode: cleanPin,
        serviceable: Boolean(cached.prepaidServiceable) && !Boolean(cached.embargo),
        prepaidServiceable: Boolean(cached.prepaidServiceable),
        reversePickupAvailable: Boolean(cached.reversePickup),
        embargo: Boolean(cached.embargo),
        city: cached.city || null,
        stateCode: cached.stateCode || null,
        estimatedDays: cached.estimatedDays || null,
        fromCache: true,
        reason:
          cached.prepaidServiceable && !cached.embargo
            ? 'Prepaid Pan-India delivery available.'
            : 'Prepaid delivery is not serviceable for this pincode.',
        checkedAt: new Date(cached.checkedAt || now),
      };
    }

    const settings = await this.repo.getShippingSettings();
    const integrationActive =
      Boolean(settings?.delhiveryEnabled ?? this.delhivery.getCapabilities().enabled) &&
      this.delhivery.hasApiToken;

    if (!integrationActive) {
      return {
        pincode: cleanPin,
        serviceable: true,
        prepaidServiceable: true,
        reversePickupAvailable: false,
        embargo: false,
        city: null,
        stateCode: null,
        estimatedDays: null,
        apiUnavailable: true,
        reason:
          'Valid 6-digit Indian pincode. Live Delhivery pincode verification will activate once courier API is enabled.',
        checkedAt: now,
      };
    }

    try {
      const live = await this.delhivery.checkPincodeServiceability(cleanPin);
      const expiresAt = new Date(Date.now() + this.cacheTtlSeconds * 1000).toISOString();

      await this.repo.setCachedPincode(cleanPin, {
        prepaidServiceable: live.prepaidServiceable,
        reversePickup: live.reversePickupAvailable,
        embargo: live.embargo,
        city: live.city,
        stateCode: live.stateCode,
        estimatedDays: live.estimatedDays,
        checkedAt: now.toISOString(),
        expiresAt,
      });

      return live;
    } catch (err: any) {
      if (err instanceof DelhiveryConfigurationError || err instanceof DelhiveryApiUnavailableError) {
        this.logger.warn(`Serviceability API unavailable for ${cleanPin}: ${err.message}`);
        return {
          pincode: cleanPin,
          serviceable: false,
          prepaidServiceable: false,
          reversePickupAvailable: false,
          embargo: false,
          city: null,
          stateCode: null,
          estimatedDays: null,
          apiUnavailable: true,
          reason: 'Courier serviceability check is temporarily unavailable. Please try again.',
          checkedAt: now,
        };
      }
      throw err;
    }
  }

  /**
   * Authoritative backend validation before checkout/payment initiation and shipment booking.
   */
  async assertDomesticPrepaidAddress(params: {
    country?: string | null;
    postalCode?: string | null;
    strictLiveCheck?: boolean;
  }): Promise<NormalizedServiceability | null> {
    if (!ServiceabilityService.isIndiaCountry(params.country)) {
      throw new BadRequestException(
        'International shipping is disabled. We currently ship only within India (Pan-India Prepaid).',
      );
    }

    if (!ServiceabilityService.isValidIndianPincode(params.postalCode)) {
      throw new BadRequestException('Please provide a valid 6-digit Indian delivery pincode.');
    }

    const res = await this.checkPincode(String(params.postalCode).trim());
    if (res.apiUnavailable) {
      if (params.strictLiveCheck) {
        throw new BadRequestException(
          res.reason || 'Delhivery serviceability verification could not complete right now.',
        );
      }
      return res;
    }

    if (!res.prepaidServiceable || res.embargo) {
      throw new BadRequestException(
        res.reason || `Pincode ${params.postalCode} is not serviceable for Delhivery Prepaid delivery.`,
      );
    }

    return res;
  }
}
