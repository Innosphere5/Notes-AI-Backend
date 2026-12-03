import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import Fastify from 'fastify';
import { getConfiguredGeminiKeys, loadEnv } from './config/env.js';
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
import { GeminiKeyPool } from './services/ai/keyPool.js';
import { createCacheService } from './services/cache/redisCache.js';
import { createQuotaService } from './services/quota.js';
import { createStorageService } from './services/storage/supabase.js';

export async function buildApp(overrides = {}) {
  const env = overrides.env ?? loadEnv();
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

  let serverlessGeminiPromise = null;
  const triggerWorker =
    overrides.triggerWorker ??
    (process.env.VERCEL
      ? () => {
          const task = (async () => {
            if (!serverlessGeminiPromise) {
              serverlessGeminiPromise = import('./services/ai/gemini.js').then(
                ({ createGeminiService }) =>
                  createGeminiService({
                    keyPool,
                    db,
                    models: {
                      vision: env.GEMINI_MODEL_VISION,
                      text: env.GEMINI_MODEL_TEXT,
                    },
                    timeoutMs: 60_000,
                  })
              );
            }
            const [gemini, { drainPendingJobs }] = await Promise.all([
              serverlessGeminiPromise,
              import('./services/jobs/queue.js'),
            ]);
            await drainPendingJobs({
              db,
              storage,
              gemini,
              cache,
              keyPool,
              quota,
              env,
              logger,
              maxJobs: 5,
            });
          })().catch((err) => {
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

let vercelAppPromise = null;

async function getVercelApp() {
  if (!vercelAppPromise) {
    vercelAppPromise = (async () => {
      const env = loadEnv();
      const app = await buildApp({ env });
      await app.ready();
      return app;
    })().catch((err) => {
      vercelAppPromise = null;
      throw err;
    });
  }
  return vercelAppPromise;
}

/**
 * Default Vercel Fastify serverless entrypoint (`@vercel/fastify` detects `src/app.js`).
 */
export default async function handler(req, res) {
  try {
    const app = await getVercelApp();
    app.server.emit('request', req, res);
  } catch (err) {
    console.error('API handler error:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          error: {
            code: 'INTERNAL',
            message: err?.message || 'API server failed to initialize',
          },
        })
      );
    }
  }
}
