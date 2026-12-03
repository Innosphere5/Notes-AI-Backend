import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

dotenv.config({
  path: fileURLToPath(new URL('../../.env', import.meta.url)),
});

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  CORS_ORIGINS: z.string().default(''),
  SUPABASE_URL: z.string().url().optional().or(z.literal('')).default(''),
  SUPABASE_SERVICE_ROLE_KEY: z.string().default(''),
  GEMINI_API_KEY_1: z.string().default(''),
  GEMINI_API_KEY_2: z.string().default(''),
  GEMINI_API_KEY_3: z.string().default(''),
  GEMINI_API_KEY_4: z.string().default(''),
  GEMINI_API_KEY_5: z.string().default(''),
  GEMINI_API_KEY_6: z.string().default(''),
  GEMINI_API_KEY_7: z.string().default(''),
  GEMINI_API_KEY_8: z.string().default(''),
  GEMINI_API_KEY_9: z.string().default(''),
  GEMINI_API_KEY_10: z.string().default(''),
  GEMINI_API_KEYS: z.string().default(''),
  GEMINI_MODEL_VISION: z.string().min(1).default('gemini-3-flash-preview'),
  GEMINI_MODEL_TEXT: z.string().min(1).default('gemini-3-flash-preview'),
  GEMINI_RPM_PER_KEY: z.coerce.number().int().min(1).default(15),
  AI_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(5),
  MAX_PHOTOS_PER_NOTE: z.coerce.number().int().min(1).max(10).default(10),
  MAX_PHOTO_MB: z.coerce.number().min(1).max(20).default(8),
  DAILY_CONVERSIONS: z.coerce.number().int().min(1).default(10),
  DAILY_PHOTOS: z.coerce.number().int().min(1).default(100),
  PHOTO_RETENTION_DAYS: z.coerce.number().int().min(1).default(7),
  SIGNED_URL_TTL_S: z.coerce.number().int().min(60).default(3600),
  DEVICE_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).default(120),
  IP_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).default(240),
  CONVERSION_RATE_LIMIT: z.coerce.number().int().min(1).default(10),
  CONVERSION_RATE_WINDOW: z.string().min(1).default('24 h'),
  UPSTASH_REDIS_REST_URL: z.string().url().optional().or(z.literal('')).default(''),
  UPSTASH_REDIS_REST_TOKEN: z.string().default(''),
});

export function loadEnv(raw = process.env) {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  const data = parsed.data;
  if (data.NODE_ENV === 'production') {
    if (!data.SUPABASE_URL || !data.SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error(
        'Invalid environment configuration: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required in production'
      );
    }
  }
  return data;
}

export function getConfiguredGeminiKeys(config) {
  const keys = [];
  for (let i = 1; i <= 10; i += 1) {
    const val = config[`GEMINI_API_KEY_${i}`];
    if (typeof val === 'string' && val.trim().length > 0) {
      keys.push({ alias: `key${i}`, apiKey: val.trim() });
    }
  }
  if (typeof config.GEMINI_API_KEYS === 'string' && config.GEMINI_API_KEYS.trim()) {
    const extra = config.GEMINI_API_KEYS.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    extra.forEach((apiKey, idx) => {
      keys.push({ alias: `key_list_${idx + 1}`, apiKey });
    });
  }
  return keys;
}

export const env = (() => {
  try {
    return loadEnv();
  } catch (err) {
    if (process.env.VERCEL) {
      return null;
    }
    throw err;
  }
})();
