import { z } from 'zod';

const boolFlag = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined ? fallback : v === 'true'));

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'staging', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(9008),
  FRONTEND_URL: z.string().default('http://localhost:5173,http://localhost:5174'),
  BACKEND_PUBLIC_URL: z.string().optional(),
  BACKEND_URL: z.string().optional(),
  MONGO_URI: z.string().min(1, 'MONGO_URI is required'),
  MONGODB_URI: z.string().optional(),
  JWT_SECRET: z.string().min(4, 'JWT_SECRET is required'),
  JWT_REFRESH_SECRET: z.string().min(4, 'JWT_REFRESH_SECRET is required'),
  ACCESS_TOKEN_TTL: z.string().default('30d'),
  REFRESH_TOKEN_TTL: z.string().default('7d'),
  ADMIN_EMAIL: z.string().email().default('info@santharisingh.com'),
  ADMIN_PASSWORD: z.string().min(4).default('123456'),
  EMAIL_HOST: z.string().default('smtp.gmail.com'),
  EMAIL_PORT: z.coerce.number().int().positive().default(587),
  EMAIL_SECURE: boolFlag(false),
  EMAIL_USER: z.string().optional(),
  EMAIL_PASS: z.string().optional(),
  MAIL_FROM: z.string().optional(),
  CONTACT_RECEIVER_EMAIL: z.string().optional(),
  RAZORPAY_TEST_MODE: boolFlag(false),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  UPLOAD_DIR: z.string().default('./uploads'),
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(5242880),

  // Delhivery B2C Configuration (Prepaid Pan-India Domestic Only)
  DELHIVERY_ENABLED: boolFlag(false),
  DELHIVERY_ENV: z.enum(['staging', 'production']).default('staging'),
  DELHIVERY_BASE_URL: z.string().optional(),
  DELHIVERY_API_TOKEN: z.string().optional(),
  DELHIVERY_CLIENT_NAME: z.string().optional(),
  DELHIVERY_PAYMENT_MODE: z.literal('Prepaid').default('Prepaid'),
  DELHIVERY_COD_ENABLED: boolFlag(false),
  DELHIVERY_DOMESTIC_ENABLED: boolFlag(true),
  DELHIVERY_INTERNATIONAL_ENABLED: boolFlag(false),
  DELHIVERY_COUNTRY_CODE: z.string().default('IN'),
  DELHIVERY_PICKUP_LOCATION: z.string().optional(),
  DELHIVERY_PICKUP_PINCODE: z.string().default('110053'),
  DELHIVERY_PICKUP_CITY: z.string().default('Delhi'),
  DELHIVERY_PICKUP_STATE: z.string().default('Delhi'),
  DELHIVERY_PICKUP_COUNTRY: z.string().default('India'),
  DELHIVERY_PICKUP_ADDRESS: z
    .string()
    .default(
      'Kh. No. 522-523 Subhash Mohalla B-14/44/1 Ground Floor Subhash Vihar Gali Number 20 New Delhi',
    ),
  DELHIVERY_PICKUP_LANDMARK: z.string().default('Eshak Tea Stall'),
  DELHIVERY_PICKUP_CONTACT_NAME: z.string().optional(),
  DELHIVERY_PICKUP_PHONE: z.string().optional(),
  DELHIVERY_PICKUP_EMAIL: z.string().optional(),
  DELHIVERY_DEFAULT_SHIPPING_MODE: z.enum(['Surface', 'Express']).default('Surface'),
  DELHIVERY_MANUAL_BOOKING: boolFlag(true),
  DELHIVERY_AUTO_BOOKING: boolFlag(false),
  DELHIVERY_BULK_BOOKING: boolFlag(true),
  DELHIVERY_REQUIRE_PAYMENT_VERIFIED: boolFlag(true),
  DELHIVERY_REQUIRE_PACKING_COMPLETED: boolFlag(true),
  DELHIVERY_AUTO_PICKUP: boolFlag(false),
  DELHIVERY_TIMEZONE: z.string().default('Asia/Kolkata'),
  DELHIVERY_TRACKING_SYNC_ENABLED: boolFlag(true),
  DELHIVERY_TRACKING_SYNC_INTERVAL_MINUTES: z.coerce.number().int().min(5).max(1440).default(15),
  DELHIVERY_WEBHOOK_ENABLED: boolFlag(false),
  DELHIVERY_WEBHOOK_SECRET: z.string().optional(),
  DELHIVERY_NDR_ENABLED: boolFlag(false),
  DELHIVERY_RTO_ENABLED: boolFlag(true),
  DELHIVERY_REVERSE_PICKUP_ENABLED: boolFlag(false),
  DELHIVERY_RETURN_QC_ENABLED: boolFlag(false),
  DELHIVERY_API_TIMEOUT_MS: z.coerce.number().int().min(3000).max(60000).default(15000),
  DELHIVERY_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(3),
  DELHIVERY_SERVICEABILITY_CACHE_TTL: z.coerce.number().int().min(60).max(86400).default(1800),
});

export type EnvConfig = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): EnvConfig {
  const normalized = {
    ...config,
    JWT_SECRET: config.JWT_SECRET || config.JWT_ACCESS_SECRET,
    MONGO_URI: config.MONGO_URI || config.MONGODB_URI || config.DATABASE_URL,
  };
  const parsed = envSchema.safeParse(normalized);
  if (!parsed.success) {
    const errors = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment variables: ${errors}`);
  }

  const data = parsed.data;
  if (data.DELHIVERY_COD_ENABLED || data.DELHIVERY_INTERNATIONAL_ENABLED) {
    throw new Error(
      'Business constraint violation: COD and International shipping must remain disabled (Pan-India Prepaid only).',
    );
  }

  if (data.NODE_ENV === 'production') {
    const hasRazorpay = Boolean(data.RAZORPAY_KEY_ID && data.RAZORPAY_KEY_SECRET);
    if (!hasRazorpay) {
      throw new Error(
        'Missing production Razorpay credentials: configure RAZORPAY_KEY_ID & RAZORPAY_KEY_SECRET.',
      );
    }
  }

  return data;
}
