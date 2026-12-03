import { describe, expect, it } from 'vitest';
import { logger } from '../../src/lib/logger.js';
import { AllKeysCoolingDownError } from '../../src/services/ai/keyPool.js';
import { handleGenerateJob } from '../../src/services/jobs/handlers.js';
import { createQuotaService } from '../../src/services/quota.js';
import {
  createInMemoryDb,
  createInMemoryStorage,
  makeSampleJpegBuffer,
  makeTestEnv,
} from '../helpers/mockBackend.js';

describe('End-to-end mocked Gemini AI pipeline', () => {
  it('runs upload -> Stage A -> Stage B -> PDF & DOCX render -> ready, and resumes Stage A after crash', async () => {
    const db = createInMemoryDb();
    const storage = createInMemoryStorage();
    const env = makeTestEnv();
    const quota = createQuotaService(db, { dailyConversions: 10, dailyPhotos: 60 });

    const dev = await db.createDevice('hash');
    const imgBuf = await makeSampleJpegBuffer(800, 1000);
    const p1 = `${dev.id}/up1/1.jpg`;
    const p2 = `${dev.id}/up1/2.jpg`;
    await storage.uploadBuffer('photos', p1, imgBuf, 'image/jpeg');
    await storage.uploadBuffer('photos', p2, imgBuf, 'image/jpeg');

    const note = await db.createNote({
      deviceId: dev.id,
      topicId: null,
      title: 'Functions in C',
      options: { handwriting: 'neat', paper: 'ruled', ink: 'blue', notes_style: 'full' },
      imagePaths: [p1, p2],
      idempotencyKey: 'pipe-1',
    });
    const job = await db.enqueueJob({ noteId: note.id, kind: 'generate' });

    const stageACalls = [];
    let crashOnce = true;

    const fakeGeminiCrashMidStageA = {
      models: { vision: 'gemini-3.8-flash', text: 'gemini-3.8-flash' },
      async generateJson({ stage }) {
        if (stage.startsWith('stage_a_')) {
          stageACalls.push(stage);
          if (stage === 'stage_a_2' && crashOnce) {
            crashOnce = false;
            throw new Error('Simulated worker crash on page 2');
          }
          const pageNum = Number(stage.split('_')[2]);
          return JSON.stringify({
            page: pageNum,
            usable: true,
            unusable_reason: null,
            language: 'en',
            blocks: [
              {
                type: 'heading',
                level: 1,
                text: `Page ${pageNum} Heading`,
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
          subject: 'Programming in C',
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
              source_pages: [1, 2],
            },
          ],
          flags: [],
        });
      },
    };

    // First run crashes at page 2 (after saving page 1 to pages_json)
    const claimed1 = await db.claimJob('w1');
    await handleGenerateJob({
      job: claimed1,
      db,
      storage,
      gemini: fakeGeminiCrashMidStageA,
      quota,
      env,
      logger,
    });

    expect(db.notes.get(note.id).pages_json['1']).toBeTruthy();
    expect(db.jobs.get(job.id).status).toBe('queued');

    // Second run resumes and skips page 1!
    db.jobs.get(job.id).run_after = new Date(Date.now() - 1000).toISOString();
    const claimed2 = await db.claimJob('w1');
    await handleGenerateJob({
      job: claimed2,
      db,
      storage,
      gemini: fakeGeminiCrashMidStageA,
      quota,
      env,
      logger,
    });

    // stage_a_1 ran only ONCE across both runs
    expect(stageACalls.filter((s) => s === 'stage_a_1').length).toBe(1);
    expect(stageACalls.filter((s) => s === 'stage_a_2').length).toBe(2);

    const readyNote = db.notes.get(note.id);
    expect(readyNote.status).toBe('ready');
    expect(storage.buckets.notes.has(readyNote.file_paths.pdf)).toBe(true);
    expect(storage.buckets.notes.has(readyNote.file_paths.docx)).toBe(true);
  });

  it('fails with NO_TEXT_FOUND when all pages are unusable', async () => {
    const db = createInMemoryDb();
    const storage = createInMemoryStorage();
    const env = makeTestEnv();
    const quota = createQuotaService(db, { dailyConversions: 10, dailyPhotos: 60 });

    const dev = await db.createDevice('hash');
    const imgBuf = await makeSampleJpegBuffer(800, 1000);
    const p1 = `${dev.id}/up2/1.jpg`;
    await storage.uploadBuffer('photos', p1, imgBuf, 'image/jpeg');

    const note = await db.createNote({
      deviceId: dev.id,
      topicId: null,
      title: '',
      options: { handwriting: 'neat', paper: 'ruled', ink: 'blue', notes_style: 'full' },
      imagePaths: [p1],
      idempotencyKey: 'no-text-1',
    });
    const job = await db.enqueueJob({ noteId: note.id, kind: 'generate' });
    const claimed = await db.claimJob('w1');

    await handleGenerateJob({
      job: claimed,
      db,
      storage,
      gemini: {
        models: { vision: 'gemini-3.8-flash', text: 'gemini-3.8-flash' },
        async generateJson() {
          return JSON.stringify({
            page: 1,
            usable: false,
            unusable_reason: 'blurry',
            language: 'en',
            blocks: [],
          });
        },
      },
      quota,
      env,
      logger,
    });

    expect(db.notes.get(note.id).status).toBe('failed');
    expect(db.notes.get(note.id).error_code).toBe('NO_TEXT_FOUND');
    expect(db.jobs.get(job.id).status).toBe('failed');
  });

  it('releases job without counting attempt when all AI keys are cooling down', async () => {
    const db = createInMemoryDb();
    const storage = createInMemoryStorage();
    const env = makeTestEnv();
    const quota = createQuotaService(db, { dailyConversions: 10, dailyPhotos: 60 });

    const dev = await db.createDevice('hash');
    const imgBuf = await makeSampleJpegBuffer(800, 1000);
    const p1 = `${dev.id}/up3/1.jpg`;
    await storage.uploadBuffer('photos', p1, imgBuf, 'image/jpeg');

    const note = await db.createNote({
      deviceId: dev.id,
      topicId: null,
      title: '',
      options: { handwriting: 'neat', paper: 'ruled', ink: 'blue', notes_style: 'full' },
      imagePaths: [p1],
      idempotencyKey: 'cool-1',
    });
    const job = await db.enqueueJob({ noteId: note.id, kind: 'generate' });
    const claimed = await db.claimJob('w1');

    await handleGenerateJob({
      job: claimed,
      db,
      storage,
      gemini: {
        models: { vision: 'gemini-3.8-flash', text: 'gemini-3.8-flash' },
        async generateJson() {
          throw new AllKeysCoolingDownError(Date.now() + 30_000);
        },
      },
      quota,
      env,
      logger,
    });

    expect(db.jobs.get(job.id).status).toBe('queued');
    expect(db.jobs.get(job.id).attempts).toBe(0);
  });
});
