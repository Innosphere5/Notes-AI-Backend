import { randomUUID } from 'node:crypto';
import {
  handleGenerateJob,
  handleRenderJob,
  runCleanupSweep,
} from './handlers.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runSingleJob({
  job,
  workerId,
  db,
  storage,
  gemini,
  cache = null,
  keyPool,
  quota,
  env,
  logger,
}) {
  const heartbeat = setInterval(() => {
    void db.heartbeatJob(job.id, workerId, 300).catch(() => {});
  }, 60_000);

  try {
    if (job.kind === 'generate') {
      await handleGenerateJob({
        job,
        db,
        storage,
        gemini,
        cache,
        keyPool,
        quota,
        env,
        logger,
      });
    } else if (job.kind === 'render') {
      await handleRenderJob({ job, db, storage, cache, logger });
    } else if (job.kind === 'cleanup') {
      await runCleanupSweep({ db, storage, env, logger });
      await db.completeJob(job.id);
    } else {
      await db.failJob(job.id, `Unknown job kind: ${job.kind}`);
    }
  } finally {
    clearInterval(heartbeat);
  }
}

/**
 * Drain up to `maxJobs` queued jobs immediately (used by serverless waitUntil).
 */
export async function drainPendingJobs({
  db,
  storage,
  gemini,
  cache = null,
  keyPool,
  quota,
  env,
  logger,
  maxJobs = 5,
}) {
  const workerId = `serverless-${process.pid}-${randomUUID().slice(0, 8)}`;
  let processed = 0;

  while (processed < maxJobs) {
    const claimed = await db.claimJob(workerId, 300);
    if (!claimed) {
      break;
    }
    await runSingleJob({
      job: claimed,
      workerId,
      db,
      storage,
      gemini,
      cache,
      keyPool,
      quota,
      env,
      logger,
    });
    processed += 1;
  }

  return processed;
}

export function createWorkerLoop({
  db,
  storage,
  gemini,
  cache = null,
  keyPool,
  quota,
  env,
  logger,
}) {
  const workerId = `worker-${process.pid}-${randomUUID().slice(0, 8)}`;
  let running = true;
  let currentJob = null;

  async function processOneJob(job) {
    currentJob = job;
    try {
      await runSingleJob({
        job,
        workerId,
        db,
        storage,
        gemini,
        cache,
        keyPool,
        quota,
        env,
        logger,
      });
    } finally {
      currentJob = null;
    }
  }

  async function start() {
    logger.info({ worker_id: workerId }, 'Worker loop started');
    let lastCleanupAt = 0;

    while (running) {
      const now = Date.now();
      if (now - lastCleanupAt >= 3600_000) {
        lastCleanupAt = now;
        await runCleanupSweep({ db, storage, env, logger }).catch((err) => {
          logger.warn({ err_msg: err?.message }, 'Hourly cleanup sweep failed');
        });
      }

      let claimed = null;
      try {
        claimed = await db.claimJob(workerId, 300);
      } catch (err) {
        logger.error({ err_msg: err?.message }, 'Failed to claim job');
        await sleep(2000);
        continue;
      }

      if (!claimed) {
        await sleep(500);
        continue;
      }

      await processOneJob(claimed);
      if (running) {
        await sleep(200);
      }
    }

    logger.info({ worker_id: workerId }, 'Worker loop stopped gracefully');
  }

  async function stop() {
    running = false;
    if (currentJob) {
      logger.info(
        { worker_id: workerId, job_id: currentJob.id },
        'Shutdown requested; waiting for current stage to finish'
      );
    }
  }

  return { workerId, start, stop, processOneJob };
}
