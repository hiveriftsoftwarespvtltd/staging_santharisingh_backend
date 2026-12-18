import { z } from 'zod';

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
  EMAIL_SECURE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  EMAIL_USER: z.string().optional(),
  EMAIL_PASS: z.string().optional(),
  MAIL_FROM: z.string().optional(),
  CONTACT_RECEIVER_EMAIL: z.string().optional(),
  CCAVENUE_MERCHANT_ID: z.string().optional(),
  CCAVENUE_ACCESS_CODE: z.string().optional(),
  CCAVENUE_WORKING_KEY: z.string().optional(),
  CCAVENUE_MODE: z.enum(['production', 'test']).default('production'),
  CCAVENUE_REDIRECT_URL: z.string().optional(),
  CCAVENUE_CANCEL_URL: z.string().optional(),
  SHIPROCKET_API_KEY: z.string().optional(),
  SHIPROCKET_SECRET_KEY: z.string().optional(),
  SHIPROCKET_EMAIL: z.string().optional(),
  SHIPROCKET_PASSWORD: z.string().optional(),
  RAZORPAY_TEST_MODE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  RAZORPAY_KEY_ID: z.string().default('rzp_test_himalibuti_demo'),
  RAZORPAY_KEY_SECRET: z.string().default('rzp_test_secret_himalibuti_demo_key'),
  RAZORPAY_WEBHOOK_SECRET: z.string().default('rzp_webhook_secret_himalibuti_demo'),
  UPLOAD_DIR: z.string().default('./uploads'),
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(5242880),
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
  if (data.NODE_ENV === 'production') {
    const missing: string[] = [];
    if (!data.CCAVENUE_MERCHANT_ID) missing.push('CCAVENUE_MERCHANT_ID');
    if (!data.CCAVENUE_ACCESS_CODE) missing.push('CCAVENUE_ACCESS_CODE');
    if (!data.CCAVENUE_WORKING_KEY) missing.push('CCAVENUE_WORKING_KEY');

    const backendBase = data.BACKEND_URL || data.BACKEND_PUBLIC_URL;
    const redirectUrl =
      data.CCAVENUE_REDIRECT_URL ||
      (backendBase ? `${backendBase.replace(/\/$/, '')}/api/payments/ccavenue/callback` : '');
    const cancelUrl =
      data.CCAVENUE_CANCEL_URL ||
      (backendBase ? `${backendBase.replace(/\/$/, '')}/api/payments/ccavenue/cancel` : '');

    if (!redirectUrl) missing.push('CCAVENUE_REDIRECT_URL or BACKEND_URL');
    if (!cancelUrl) missing.push('CCAVENUE_CANCEL_URL or BACKEND_URL');
    if (missing.length > 0) {
      throw new Error(
        `Missing required production CCAvenue environment variables: ${missing.join(', ')}`,
      );
    }

    const urlsToVerify = [redirectUrl, cancelUrl];
    for (const url of urlsToVerify) {
      if (!url.startsWith('https://') || url.includes('localhost') || url.includes('127.0.0.1')) {
        throw new Error(
          `Production CCAvenue callback URLs must use HTTPS on a public domain (invalid: ${url})`,
        );
      }
    }
  }

  return data;
}
