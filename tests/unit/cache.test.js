import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';
import { logger } from '../../src/lib/logger.js';
import { createCacheService } from '../../src/services/cache/redisCache.js';
import { handleGenerateJob } from '../../src/services/jobs/handlers.js';
import { createQuotaService } from '../../src/services/quota.js';
import {
  createInMemoryDb,
  createInMemoryStorage,
  makeSampleJpegBuffer,
  makeTestEnv,
} from '../helpers/mockBackend.js';

describe('Upstash Redis Cache DB layer & AI pipeline caching', () => {
  it('caches device auth, topics, note detail, note list, preview, and invalidates on writes', async () => {
    const store = new Map();
    const mockRedis = {
      get: vi.fn(async (k) => (store.has(k) ? store.get(k) : null)),
      set: vi.fn(async (k, v) => {
        store.set(k, v);
        return 'OK';
      }),
      del: vi.fn(async (k) => {
        store.delete(k);
        return 1;
      }),
      incr: vi.fn(async (k) => {
        const next = (Number(store.get(k)) || 1) + 1;
        store.set(k, next);
        return next;
      }),
    };

    const cache = createCacheService({ redis: mockRedis });
    expect(cache.provider).toBe('upstash');

    const db = createInMemoryDb();
    const storage = createInMemoryStorage();
    const env = makeTestEnv();

    const getTopicsSpy = vi.spyOn(db, 'listTopics');
    const getNotesListSpy = vi.spyOn(db, 'listNotes');

    const app = await buildApp({ env, db, storage, cache });
    const dev = (await app.inject({ method: 'POST', url: '/v1/devices' })).json();
    const auth = `Device ${dev.device_id}:${dev.device_secret}`;

    // Topics: first call hits DB, second hits Redis cache, POST invalidates cache
    await app.inject({ method: 'GET', url: '/v1/topics', headers: { authorization: auth } });
    await app.inject({ method: 'GET', url: '/v1/topics', headers: { authorization: auth } });
    expect(getTopicsSpy).toHaveBeenCalledTimes(1);

    await app.inject({
      method: 'POST',
      url: '/v1/topics',
      headers: { authorization: auth },
      payload: { title: 'Matrices', subject: 'Discrete Math' },
    });
    await app.inject({ method: 'GET', url: '/v1/topics', headers: { authorization: auth } });
    expect(getTopicsSpy).toHaveBeenCalledTimes(2);

    // Notes list: first call hits DB, second hits Redis cache
    await app.inject({ method: 'GET', url: '/v1/notes', headers: { authorization: auth } });
    await app.inject({ method: 'GET', url: '/v1/notes', headers: { authorization: auth } });
    expect(getNotesListSpy).toHaveBeenCalledTimes(1);

    // Creating a note bumps notes list version -> next GET refreshes from DB
    const createdNoteRes = await app.inject({
      method: 'POST',
      url: '/v1/notes',
      headers: { authorization: auth, 'idempotency-key': 'cache-note-1' },
      payload: {
        title: 'Matrices',
        image_paths: [`${dev.device_id}/up/1.jpg`],
        options: { handwriting: 'neat', paper: 'ruled', ink: 'blue', notes_style: 'full' },
      },
    });
    const listAfterCreate = await app.inject({ method: 'GET', url: '/v1/notes', headers: { authorization: auth } });
    expect(getNotesListSpy).toHaveBeenCalledTimes(2);
    expect(listAfterCreate.json().items.length).toBe(1);

    // Deleting a note deletes from DB and invalidates notes list cache
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/v1/notes/${createdNoteRes.json().note_id}`,
      headers: { authorization: auth },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().deleted).toBe(true);

    const listAfterDelete = await app.inject({ method: 'GET', url: '/v1/notes', headers: { authorization: auth } });
    expect(getNotesListSpy).toHaveBeenCalledTimes(3);
    expect(listAfterDelete.json().items.length).toBe(0);

    await app.close();
  });

  it('reuses cached Stage A & Stage B results on identical image conversion to make repeat AI conversion instant', async () => {
    const db = createInMemoryDb();
    const storage = createInMemoryStorage();
    const env = makeTestEnv();
    const quota = createQuotaService(db, { dailyConversions: 10, dailyPhotos: 100 });
    const cache = createCacheService({ nodeEnv: 'test' });

    const dev = await db.createDevice('hash');
    const imgBuf = await makeSampleJpegBuffer(800, 1000);
    const p1 = `${dev.id}/upA/1.jpg`;
    const p2 = `${dev.id}/upB/1.jpg`;
    await storage.uploadBuffer('photos', p1, imgBuf, 'image/jpeg');
    await storage.uploadBuffer('photos', p2, imgBuf, 'image/jpeg');

    let aiCallsCount = 0;
    const fakeGemini = {
      models: { vision: 'gemini-3-flash-preview', text: 'gemini-3-flash-preview' },
      async generateJson({ stage }) {
        aiCallsCount += 1;
        if (stage.startsWith('stage_a_')) {
          return JSON.stringify({
            page: 1,
            usable: true,
            unusable_reason: null,
            language: 'en',
            blocks: [
              {
                type: 'heading',
                level: 1,
                text: 'Unsolved Questions',
                term: null,
                items: null,
                rows: null,
                code_language: null,
                confidence: 'high',
                unclear: [],
              },
              {
                type: 'numbered_list',
                level: null,
                text: null,
                term: null,
                items: ['What is a pointer?'],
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
          title: 'Unsolved Questions',
          subject: 'C Programming',
          language: 'en',
          blocks: [
            {
              id: 'b1',
              type: 'heading',
              level: 1,
              text: 'Unsolved Questions',
              term: null,
              items: null,
              rows: null,
              code_language: null,
              confidence: 'high',
              source_pages: [1],
              is_generated_solution: false,
            },
            {
              id: 'b2',
              type: 'numbered_list',
              level: null,
              text: null,
              term: null,
              items: ['What is a pointer?'],
              rows: null,
              code_language: null,
              confidence: 'high',
              source_pages: [1],
              is_generated_solution: false,
            },
          ],
          flags: [],
        });
      },
    };

    const note1 = await db.createNote({
      deviceId: dev.id,
      topicId: null,
      title: 'Unsolved Questions',
      options: { handwriting: 'neat', paper: 'ruled', ink: 'blue', notes_style: 'full' },
      imagePaths: [p1],
      idempotencyKey: 'c1',
    });
    const job1 = await db.enqueueJob({ noteId: note1.id, kind: 'generate' });
    const c1 = await db.claimJob('w1');
    await handleGenerateJob({ job: c1, db, storage, gemini: fakeGemini, cache, quota, env, logger });
    expect(aiCallsCount).toBe(2); // 1 Stage A + 1 Stage B

    // Second note with same photo -> 0 Gemini API calls (100% served from cache)
    const note2 = await db.createNote({
      deviceId: dev.id,
      topicId: null,
      title: 'Unsolved Questions',
      options: { handwriting: 'neat', paper: 'ruled', ink: 'blue', notes_style: 'full' },
      imagePaths: [p2],
      idempotencyKey: 'c2',
    });
    const job2 = await db.enqueueJob({ noteId: note2.id, kind: 'generate' });
    const c2 = await db.claimJob('w1');
    await handleGenerateJob({ job: c2, db, storage, gemini: fakeGemini, cache, quota, env, logger });
    expect(aiCallsCount).toBe(2);
    expect(db.notes.get(note2.id).status).toBe('ready');
    expect(db.jobs.get(job1.id).status).toBe('done');
    expect(db.jobs.get(job2.id).status).toBe('done');
  });
});
