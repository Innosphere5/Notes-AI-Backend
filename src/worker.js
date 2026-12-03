import { env, getConfiguredGeminiKeys } from './config/env.js';
import { createDatabaseRepo } from './db/queries.js';
import { logger } from './lib/logger.js';
import { createGeminiService } from './services/ai/gemini.js';
import { GeminiKeyPool } from './services/ai/keyPool.js';
import { createCacheService } from './services/cache/redisCache.js';
import { createWorkerLoop } from './services/jobs/queue.js';
import { createQuotaService } from './services/quota.js';
import { createStorageService } from './services/storage/supabase.js';

async function main() {
  const db = createDatabaseRepo();
  const storage = createStorageService();
  const keyPool = new GeminiKeyPool({
    keys: getConfiguredGeminiKeys(env),
    rpmPerKey: env.GEMINI_RPM_PER_KEY,
    concurrency: env.AI_CONCURRENCY,
    logger,
  });

  const gemini = createGeminiService({
    keyPool,
    db,
    models: {
      vision: env.GEMINI_MODEL_VISION,
      text: env.GEMINI_MODEL_TEXT,
    },
    timeoutMs: 60_000,
  });

  const quota = createQuotaService(db, {
    dailyConversions: env.DAILY_CONVERSIONS,
    dailyPhotos: env.DAILY_PHOTOS,
  });

  const cache = createCacheService({
    upstashUrl: env.UPSTASH_REDIS_REST_URL,
    upstashToken: env.UPSTASH_REDIS_REST_TOKEN,
    nodeEnv: env.NODE_ENV,
    logger,
  });

  const worker = createWorkerLoop({
    db,
    storage,
    gemini,
    cache,
    keyPool,
    quota,
    env,
    logger,
  });

  process.on('SIGTERM', () => void worker.stop());
  process.on('SIGINT', () => void worker.stop());

  await worker.start();
}

main().catch((err) => {
  logger.fatal({ err_msg: err?.message }, 'Worker failed to start');
  process.exit(1);
});
