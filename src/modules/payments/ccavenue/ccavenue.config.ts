import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CcavenueMode } from './interfaces/ccavenue.interface';

export const CCAVENUE_ALLOWED_HOSTS = new Set([
  'secure.ccavenue.com',
  'test.ccavenue.com',
]);

const KNOWN_PUBLIC_FRONTEND_ORIGINS = [
  'https://yakritmedh.santharisingh.com',
  'https://www.yakritmedh.santharisingh.com',
  'https://santharisingh.com',
  'https://www.santharisingh.com',
];

const KNOWN_PUBLIC_BACKEND_ORIGINS: Record<string, string> = {
  'apiyakritmedh.santharisingh.com': 'https://apiyakritmedh.santharisingh.com',
  'api.santharisingh.com': 'https://api.santharisingh.com',
};

@Injectable()
export class CcavenueConfigService {
  constructor(private readonly config: ConfigService) {}

  get mode(): CcavenueMode {
    const raw = (this.config.get<string>('CCAVENUE_MODE') || 'production').toLowerCase();
    return raw === 'test' ? 'test' : 'production';
  }

  get merchantId(): string {
    return (this.config.get<string>('CCAVENUE_MERCHANT_ID') || '').trim();
  }

  get accessCode(): string {
    return (this.config.get<string>('CCAVENUE_ACCESS_CODE') || '').trim();
  }

  get workingKey(): string {
    return (this.config.get<string>('CCAVENUE_WORKING_KEY') || '').trim();
  }

  get isConfigured(): boolean {
    return Boolean(this.merchantId && this.accessCode && this.workingKey);
  }

  assertConfigured(): void {
    if (!this.isConfigured) {
      throw new BadRequestException(
        'CCAvenue merchant credentials are not configured on the server.',
      );
    }
  }

  get transactionUrl(): string {
    return this.mode === 'production'
      ? 'https://secure.ccavenue.com/transaction/transaction.do?command=initiateTransaction'
      : 'https://test.ccavenue.com/transaction/transaction.do?command=initiateTransaction';
  }

  get statusApiUrl(): string {
    return this.mode === 'production'
      ? 'https://api.ccavenue.com/apis/servlet/DoWebTrans'
      : 'https://apitest.ccavenue.com/apis/servlet/DoWebTrans';
  }

  get allowedFrontendOrigins(): Set<string> {
    const configured = (this.config.get<string>('FRONTEND_URL') || 'http://localhost:5173')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean);

    const set = new Set<string>([...configured, ...KNOWN_PUBLIC_FRONTEND_ORIGINS]);
    if (this.config.get<string>('NODE_ENV') !== 'production') {
      set.add('http://localhost:5173');
      set.add('http://localhost:5174');
      set.add('http://127.0.0.1:5173');
    }
    return set;
  }

  resolveFrontendBaseUrl(candidateOriginOrReferer?: string | null): string {
    if (candidateOriginOrReferer) {
      try {
        const parsed = new URL(candidateOriginOrReferer.trim());
        const normalized = `${parsed.protocol}//${parsed.host}`.replace(/\/+$/, '');
        if (this.allowedFrontendOrigins.has(normalized)) {
          return normalized;
        }
      } catch {
        // Ignore invalid origin strings
      }
    }
    return this.frontendBaseUrl;
  }

  get backendBaseUrl(): string {
    const raw =
      this.config.get<string>('BACKEND_URL') ||
      this.config.get<string>('BACKEND_PUBLIC_URL') ||
      `http://localhost:${this.config.get<number>('PORT') || 9008}`;
    return raw.trim().replace(/\/$/, '');
  }

  resolveBackendBaseUrl(requestHost?: string | null): string {
    if (requestHost) {
      const cleanHost = requestHost.split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
      if (KNOWN_PUBLIC_BACKEND_ORIGINS[cleanHost]) {
        return KNOWN_PUBLIC_BACKEND_ORIGINS[cleanHost];
      }
    }
    return this.backendBaseUrl;
  }

  get frontendBaseUrl(): string {
    const raw = this.config.get<string>('FRONTEND_URL') || 'http://localhost:5173';
    const entries = raw
      .split(',')
      .map((s) => s.trim().replace(/\/$/, ''))
      .filter(Boolean);
    return entries[0] || 'http://localhost:5173';
  }

  get redirectUrl(): string {
    const explicit = (this.config.get<string>('CCAVENUE_REDIRECT_URL') || '').trim();
    if (explicit) return explicit;
    return `${this.backendBaseUrl}/api/payments/ccavenue/callback`;
  }

  get cancelUrl(): string {
    const explicit = (this.config.get<string>('CCAVENUE_CANCEL_URL') || '').trim();
    if (explicit) return explicit;
    return `${this.backendBaseUrl}/api/payments/ccavenue/cancel`;
  }

  resolveCallbackUrls(requestHost?: string | null): { redirectUrl: string; cancelUrl: string } {
    const explicitRedirect = (this.config.get<string>('CCAVENUE_REDIRECT_URL') || '').trim();
    const explicitCancel = (this.config.get<string>('CCAVENUE_CANCEL_URL') || '').trim();
    const dynamicBase = this.resolveBackendBaseUrl(requestHost);
    return {
      redirectUrl: explicitRedirect || `${dynamicBase}/api/payments/ccavenue/callback`,
      cancelUrl: explicitCancel || `${dynamicBase}/api/payments/ccavenue/cancel`,
    };
  }
}
