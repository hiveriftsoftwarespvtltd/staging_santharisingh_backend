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
  SHIPROCKET_API_KEY: z.string().optional(),
  SHIPROCKET_SECRET_KEY: z.string().optional(),
  SHIPROCKET_EMAIL: z.string().optional(),
  SHIPROCKET_PASSWORD: z.string().optional(),
  RAZORPAY_TEST_MODE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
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
    const hasRazorpay = Boolean(data.RAZORPAY_KEY_ID && data.RAZORPAY_KEY_SECRET);
    if (!hasRazorpay) {
      throw new Error(
        'Missing production Razorpay credentials: configure RAZORPAY_KEY_ID & RAZORPAY_KEY_SECRET.',
      );
    }
  }

  return data;
}
