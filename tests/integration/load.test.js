import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { logger } from '../../src/lib/logger.js';
import { createWorkerLoop } from '../../src/services/jobs/queue.js';
import { createQuotaService } from '../../src/services/quota.js';
import {
  createInMemoryDb,
  createInMemoryStorage,
  makeSampleJpegBuffer,
  makeTestEnv,
} from '../helpers/mockBackend.js';

describe('Load & dual-worker concurrency', () => {
  it('handles 50 concurrent POST /v1/notes under 300ms p95 and drains with two workers without duplicates', async () => {
    const db = createInMemoryDb();
    const storage = createInMemoryStorage();
    const env = makeTestEnv({
      DAILY_CONVERSIONS: 100,
      DAILY_PHOTOS: 200,
      CONVERSION_RATE_LIMIT: 100,
      DEVICE_RATE_LIMIT_PER_MIN: 5000,
      IP_RATE_LIMIT_PER_MIN: 5000,
    });
    const quota = createQuotaService(db, {
      dailyConversions: env.DAILY_CONVERSIONS,
      dailyPhotos: env.DAILY_PHOTOS,
    });
    const app = await buildApp({ env, db, storage, quota });

    const devRes = await app.inject({ method: 'POST', url: '/v1/devices' });
    const dev = devRes.json();
    const auth = `Device ${dev.device_id}:${dev.device_secret}`;

    const sampleImg = await makeSampleJpegBuffer(700, 900);
    const photoPath = `${dev.device_id}/load/1.jpg`;
    await storage.uploadBuffer('photos', photoPath, sampleImg, 'image/jpeg');

    const latencies = [];
    await Promise.all(
      Array.from({ length: 50 }, async (_, idx) => {
        const start = performance.now();
        const res = await app.inject({
          method: 'POST',
          url: '/v1/notes',
          headers: {
            authorization: auth,
            'idempotency-key': `load-${idx}`,
          },
          payload: {
            title: `Load Note ${idx}`,
            image_paths: [photoPath],
            options: { handwriting: 'neat', paper: 'ruled', ink: 'blue', notes_style: 'summary' },
          },
        });
        latencies.push(performance.now() - start);
        expect(res.statusCode).toBe(202);
      })
    );

    latencies.sort((a, b) => a - b);
    const p95 = latencies[Math.floor(latencies.length * 0.95)];
    expect(p95).toBeLessThan(300);

    let stageACallCount = 0;
    const fakeGemini = {
      models: { vision: 'gemini-3.8-flash', text: 'gemini-3.8-flash' },
      async generateJson({ stage }) {
        if (stage.startsWith('stage_a_')) {
          stageACallCount += 1;
          return JSON.stringify({
            page: 1,
            usable: true,
            unusable_reason: null,
            language: 'en',
            blocks: [
              {
                type: 'heading',
                level: 1,
                text: 'Functions in C',
                term: null,
                items: null,
                rows: null,
                code_language: null,
                confidence: 'high',
                unclear: [],
              },
            ],
          });
        }
        return JSON.stringify({
          schema_version: '1.0',
          title: 'Functions in C',
          subject: 'C',
          language: 'en',
          blocks: [
            {
              id: 'b1',
              type: 'heading',
              level: 1,
              text: 'Functions in C',
              term: null,
              items: null,
              rows: null,
              code_language: null,
              confidence: 'high',
              source_pages: [1],
            },
          ],
          flags: [],
        });
      },
    };

    const worker1 = createWorkerLoop({ db, storage, gemini: fakeGemini, quota, env, logger });
    const worker2 = createWorkerLoop({ db, storage, gemini: fakeGemini, quota, env, logger });

    async function drainWorker(worker) {
      while (true) {
        const job = await db.claimJob(worker.workerId, 300);
        if (!job) break;
        await worker.processOneJob(job);
      }
    }

    await Promise.all([drainWorker(worker1), drainWorker(worker2)]);

    expect(stageACallCount).toBe(50);
    const readyCount = [...db.notes.values()].filter((n) => n.status === 'ready').length;
    expect(readyCount).toBe(50);

    await app.close();
  }, 30_000);
});
