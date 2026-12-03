import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import {
  createInMemoryDb,
  createInMemoryStorage,
  makeTestEnv,
} from '../helpers/mockBackend.js';

describe('API contracts, device isolation, idempotency, and quotas', () => {
  it('supports device creation, idempotent note POST, quota limits, and cross-device isolation', async () => {
    const db = createInMemoryDb();
    const storage = createInMemoryStorage();
    const env = makeTestEnv({ DAILY_CONVERSIONS: 1, DAILY_PHOTOS: 10 });
    const app = await buildApp({ env, db, storage });

    // 1. Register two devices
    const devARes = await app.inject({ method: 'POST', url: '/v1/devices' });
    expect(devARes.statusCode).toBe(201);
    const devA = devARes.json();

    const devBRes = await app.inject({ method: 'POST', url: '/v1/devices' });
    const devB = devBRes.json();

    const authA = `Device ${devA.device_id}:${devA.device_secret}`;
    const authB = `Device ${devB.device_id}:${devB.device_secret}`;

    // 2. Reject paths outside caller's device folder
    const badPathRes = await app.inject({
      method: 'POST',
      url: '/v1/notes',
      headers: {
        authorization: authA,
        'idempotency-key': 'idem-bad-path',
      },
      payload: {
        image_paths: [`${devB.device_id}/upload-1/1.jpg`],
        options: { handwriting: 'neat', paper: 'ruled', ink: 'blue', notes_style: 'full' },
      },
    });
    expect(badPathRes.statusCode).toBe(400);
    expect(badPathRes.json().error.code).toBe('INVALID_REQUEST');

    // 3. Sign upload URLs
    const signRes = await app.inject({
      method: 'POST',
      url: '/v1/uploads/sign',
      headers: { authorization: authA },
      payload: { count: 2, content_type: 'image/jpeg' },
    });
    expect(signRes.statusCode).toBe(200);
    const pathsA = signRes.json().files.map((f) => f.path);
    expect(pathsA[0].startsWith(`${devA.device_id}/`)).toBe(true);

    // 4. Create note with Idempotency-Key and verify repeat returns identical note_id
    const post1 = await app.inject({
      method: 'POST',
      url: '/v1/notes',
      headers: {
        authorization: authA,
        'idempotency-key': 'idem-1',
      },
      payload: {
        title: 'Functions in C',
        image_paths: pathsA,
        options: { handwriting: 'neat', paper: 'ruled', ink: 'blue', notes_style: 'full' },
      },
    });
    expect(post1.statusCode).toBe(202);
    const noteId = post1.json().note_id;

    const post1Repeat = await app.inject({
      method: 'POST',
      url: '/v1/notes',
      headers: {
        authorization: authA,
        'idempotency-key': 'idem-1',
      },
      payload: {
        title: 'Functions in C',
        image_paths: pathsA,
        options: { handwriting: 'neat', paper: 'ruled', ink: 'blue', notes_style: 'full' },
      },
    });
    expect(post1Repeat.statusCode).toBe(202);
    expect(post1Repeat.json().note_id).toBe(noteId);

    // 5. Daily quota exceeded returns QUOTA_EXCEEDED
    const post2 = await app.inject({
      method: 'POST',
      url: '/v1/notes',
      headers: {
        authorization: authA,
        'idempotency-key': 'idem-2',
      },
      payload: {
        image_paths: pathsA,
        options: { handwriting: 'neat', paper: 'ruled', ink: 'blue', notes_style: 'full' },
      },
    });
    expect(post2.statusCode).toBe(429);
    expect(post2.json().error.code).toBe('QUOTA_EXCEEDED');

    // 6. Device B cannot read Device A's note
    const crossRead = await app.inject({
      method: 'GET',
      url: `/v1/notes/${noteId}`,
      headers: { authorization: authB },
    });
    expect(crossRead.statusCode).toBe(404);
    expect(crossRead.json().error.code).toBe('NOT_FOUND');

    // 7. Optimistic concurrency content edit + render queue
    await db.updateNoteProgress(noteId, {
      status: 'ready',
      content_json: {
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
            source_pages: [1],
          },
        ],
        flags: [],
      },
      file_paths: { pdf: `${devA.device_id}/${noteId}/v1/notes.pdf`, docx: `${devA.device_id}/${noteId}/v1/notes.docx`, pages: [] },
    });

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/v1/notes/${noteId}/content`,
      headers: { authorization: authA },
      payload: {
        base_version: 1,
        blocks: [
          {
            id: 'b1',
            type: 'heading',
            level: 1,
            text: 'Functions in C (Edited)',
            term: null,
            items: null,
            rows: null,
            code_language: null,
            confidence: 'high',
            source_pages: [1],
          },
        ],
      },
    });
    expect(patchRes.statusCode).toBe(202);
    expect(patchRes.json().content_version).toBe(2);

    // Stale base_version is rejected with 409
    const stalePatch = await app.inject({
      method: 'PATCH',
      url: `/v1/notes/${noteId}/content`,
      headers: { authorization: authA },
      payload: {
        base_version: 1,
        blocks: [
          {
            id: 'b1',
            type: 'heading',
            level: 1,
            text: 'Stale',
            term: null,
            items: null,
            rows: null,
            code_language: null,
            confidence: 'high',
            source_pages: [1],
          },
        ],
      },
    });
    expect(stalePatch.statusCode).toBe(409);

    // 8. Delete device erases all device data
    const delDev = await app.inject({
      method: 'DELETE',
      url: '/v1/devices/me',
      headers: { authorization: authA },
    });
    expect(delDev.statusCode).toBe(200);
    expect(db.devices.has(devA.device_id)).toBe(false);
    expect(db.notes.has(noteId)).toBe(false);

    await app.close();
  });
});
