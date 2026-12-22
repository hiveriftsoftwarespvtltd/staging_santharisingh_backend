export class DelhiveryError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode?: number,
    public readonly retryable = false,
  ) {
    super(message);
    this.name = 'DelhiveryError';
  }
}

export class DelhiveryConfigurationError extends DelhiveryError {
  constructor(message: string) {
    super(message, 'DELHIVERY_CONFIG_BLOCKER', 400, false);
    this.name = 'DelhiveryConfigurationError';
  }
}

export class DelhiveryApiUnavailableError extends DelhiveryError {
  constructor(message: string, statusCode?: number) {
    super(message, 'DELHIVERY_API_UNAVAILABLE', statusCode ?? 503, true);
    this.name = 'DelhiveryApiUnavailableError';
  }
}

export class DelhiveryRateLimitError extends DelhiveryError {
  constructor(message = 'Delhivery API rate limit reached; please retry shortly.') {
    super(message, 'DELHIVERY_RATE_LIMIT', 429, true);
    this.name = 'DelhiveryRateLimitError';
  }
}

export class DelhiveryBookingRejectedError extends DelhiveryError {
  constructor(message: string, public readonly providerResponse?: any) {
    super(message, 'DELHIVERY_BOOKING_REJECTED', 400, false);
    this.name = 'DelhiveryBookingRejectedError';
  }
}

export class DelhiveryBookingTimeoutError extends DelhiveryError {
  constructor(message = 'Delhivery booking request timed out; reconciliation required before retry.') {
    super(message, 'DELHIVERY_BOOKING_TIMEOUT', 504, false);
    this.name = 'DelhiveryBookingTimeoutError';
  }
}
