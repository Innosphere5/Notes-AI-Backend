import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import Fastify from 'fastify';
import { getConfiguredGeminiKeys } from './config/env.js';
import { createDatabaseRepo } from './db/queries.js';
import { logger } from './lib/logger.js';
import { makeDeviceAuthPreHandler } from './plugins/deviceAuth.js';
import { registerErrorHandler } from './plugins/errors.js';
import {
  createRateLimitController,
  registerRateLimit,
  SlidingWindowLimiter,
} from './plugins/rateLimit.js';
import { registerRequestId } from './plugins/requestId.js';
import { registerDeviceRoutes } from './routes/devices.js';
import { registerExportRoutes } from './routes/exports.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerNoteRoutes } from './routes/notes.js';
import { registerTopicRoutes } from './routes/topics.js';
import { registerUploadRoutes } from './routes/uploads.js';
import { createGeminiService } from './services/ai/gemini.js';
import { GeminiKeyPool } from './services/ai/keyPool.js';
import { createCacheService } from './services/cache/redisCache.js';
import { drainPendingJobs } from './services/jobs/queue.js';
import { createQuotaService } from './services/quota.js';
import { createStorageService } from './services/storage/supabase.js';

export async function buildApp(overrides = {}) {
  const env = overrides.env;
  const db = overrides.db ?? createDatabaseRepo();
  const storage = overrides.storage ?? createStorageService();
  const keyPool =
    overrides.keyPool ??
    new GeminiKeyPool({
      keys: getConfiguredGeminiKeys(env),
      rpmPerKey: env.GEMINI_RPM_PER_KEY,
      concurrency: env.AI_CONCURRENCY,
      logger,
    });

  const quota =
    overrides.quota ??
    createQuotaService(db, {
      dailyConversions: env.DAILY_CONVERSIONS,
      dailyPhotos: env.DAILY_PHOTOS,
    });

  const app = Fastify({
    loggerInstance: logger,
    bodyLimit: 1024 * 1024, // 1 MB JSON body limit
    requestTimeout: 15_000,
  });

  await app.register(helmet, {
    contentSecurityPolicy: false,
  });

  const allowedOrigins = env.CORS_ORIGINS
    ? env.CORS_ORIGINS.split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  await app.register(cors, {
    origin: allowedOrigins.length > 0 ? allowedOrigins : true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Request-Id'],
  });

  registerRequestId(app);
  registerErrorHandler(app);

  const limiter = overrides.limiter ?? new SlidingWindowLimiter(60_000);
  const rateLimiter =
    overrides.rateLimiter ??
    createRateLimitController({
      ipLimitPerMin: env.IP_RATE_LIMIT_PER_MIN,
      deviceLimitPerMin: env.DEVICE_RATE_LIMIT_PER_MIN,
      conversionLimit: env.CONVERSION_RATE_LIMIT ?? 10,
      conversionWindow: env.CONVERSION_RATE_WINDOW ?? '24 h',
      upstashUrl: env.UPSTASH_REDIS_REST_URL,
      upstashToken: env.UPSTASH_REDIS_REST_TOKEN,
      useUpstash: overrides.useUpstash,
      nodeEnv: env.NODE_ENV,
      limiter,
      logger,
    });
  registerRateLimit(app, { controller: rateLimiter });

  const cache =
    overrides.cache ??
    createCacheService({
      upstashUrl: env.UPSTASH_REDIS_REST_URL,
      upstashToken: env.UPSTASH_REDIS_REST_TOKEN,
      nodeEnv: env.NODE_ENV,
      logger,
    });

  const deviceAuth = makeDeviceAuthPreHandler(db, cache);

  let serverlessGemini = null;
  const triggerWorker =
    overrides.triggerWorker ??
    (process.env.VERCEL
      ? () => {
          if (!serverlessGemini) {
            serverlessGemini = createGeminiService({
              keyPool,
              db,
              models: {
                vision: env.GEMINI_MODEL_VISION,
                text: env.GEMINI_MODEL_TEXT,
              },
              timeoutMs: 60_000,
            });
          }
          const task = drainPendingJobs({
            db,
            storage,
            gemini: serverlessGemini,
            cache,
            keyPool,
            quota,
            env,
            logger,
            maxJobs: 5,
          }).catch((err) => {
            logger.error({ err_msg: err?.message }, 'Serverless background job failed');
          });
          const requestCtx = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
          if (requestCtx && typeof requestCtx.waitUntil === 'function') {
            requestCtx.waitUntil(task);
          }
        }
      : null);

  const deps = {
    env,
    db,
    storage,
    cache,
    keyPool,
    quota,
    rateLimiter,
    deviceAuth,
    triggerWorker,
  };

  registerHealthRoutes(app, deps);
  registerDeviceRoutes(app, deps);
  registerTopicRoutes(app, deps);
  registerUploadRoutes(app, deps);
  registerNoteRoutes(app, deps);
  registerExportRoutes(app, deps);

  return app;
}
