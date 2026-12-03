import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';
import { createRateLimitController } from '../../src/plugins/rateLimit.js';
import { renderNoteDocx } from '../../src/services/render/docx.js';
import {
  createInMemoryDb,
  createInMemoryStorage,
  makeTestEnv,
} from '../helpers/mockBackend.js';

describe('Rate limiting (10 photos/note + 10 conversions) & in-app preview', () => {
  it('enforces max 10 photos per conversion and max 10 conversions via rate limiter', async () => {
    const db = createInMemoryDb();
    const storage = createInMemoryStorage();
    const env = makeTestEnv({
      MAX_PHOTOS_PER_NOTE: 10,
      DAILY_CONVERSIONS: 20, // Higher DB quota so conversion rate limiter is directly tested at 10
      DAILY_PHOTOS: 200,
      CONVERSION_RATE_LIMIT: 10,
      CONVERSION_RATE_WINDOW: '24 h',
    });

    const app = await buildApp({ env, db, storage });
    const devRes = await app.inject({ method: 'POST', url: '/v1/devices' });
    const dev = devRes.json();
    const auth = `Device ${dev.device_id}:${dev.device_secret}`;

    // Reject 11 photos on /v1/uploads/sign
    const sign11 = await app.inject({
      method: 'POST',
      url: '/v1/uploads/sign',
      headers: { authorization: auth },
      payload: { count: 11, content_type: 'image/jpeg' },
    });
    expect(sign11.statusCode).toBe(400);

    // Accept 10 photos on /v1/uploads/sign
    const sign10 = await app.inject({
      method: 'POST',
      url: '/v1/uploads/sign',
      headers: { authorization: auth },
      payload: { count: 10, content_type: 'image/jpeg' },
    });
    expect(sign10.statusCode).toBe(200);
    const paths = sign10.json().files.map((f) => f.path);

    // Reject 11 image_paths on POST /v1/notes
    const note11 = await app.inject({
      method: 'POST',
      url: '/v1/notes',
      headers: { authorization: auth, 'idempotency-key': 'too-many-photos' },
      payload: {
        image_paths: [...paths, `${dev.device_id}/extra/11.jpg`],
        options: { handwriting: 'neat', paper: 'ruled', ink: 'blue', notes_style: 'full' },
      },
    });
    expect(note11.statusCode).toBe(400);

    // Perform 10 conversions cleanly
    for (let i = 1; i <= 10; i += 1) {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/notes',
        headers: { authorization: auth, 'idempotency-key': `conv-${i}` },
        payload: {
          title: `Note ${i}`,
          image_paths: paths,
          options: { handwriting: 'neat', paper: 'ruled', ink: 'blue', notes_style: 'full' },
        },
      });
      expect(res.statusCode).toBe(202);
      expect(res.headers['x-ratelimit-limit']).toBe('10');
      expect(res.headers['x-ratelimit-remaining']).toBe(String(10 - i));
    }

    // 11th conversion must be blocked with 429 RATE_LIMITED
    const res11 = await app.inject({
      method: 'POST',
      url: '/v1/notes',
      headers: { authorization: auth, 'idempotency-key': 'conv-11' },
      payload: {
        title: 'Note 11',
        image_paths: paths,
        options: { handwriting: 'neat', paper: 'ruled', ink: 'blue', notes_style: 'full' },
      },
    });
    expect(res11.statusCode).toBe(429);
    expect(res11.json().error.code).toBe('RATE_LIMITED');

    // Quota endpoint reflects 10/10 used and 0 remaining
    const quotaRes = await app.inject({
      method: 'GET',
      url: '/v1/devices/me/quota',
      headers: { authorization: auth },
    });
    expect(quotaRes.statusCode).toBe(200);
    expect(quotaRes.json().remaining).toBe(0);
    expect(quotaRes.json().max_photos_per_note).toBe(10);

    await app.close();
  });

  it('uses injected Upstash conversion limiter when configured and returns preview HTML for PDF and DOCX', async () => {
    const mockConv = {
      limit: vi.fn().mockResolvedValueOnce({
        success: true,
        limit: 10,
        remaining: 9,
        reset: Date.now() + 3600_000,
      }),
      getRemaining: vi.fn().mockResolvedValue({
        remaining: 9,
        reset: Date.now() + 3600_000,
      }),
    };
    const mockPass = {
      limit: vi.fn().mockResolvedValue({
        success: true,
        limit: 200,
        remaining: 199,
        reset: Date.now() + 60_000,
      }),
    };

    const controller = createRateLimitController({
      conversionLimit: 10,
      conversionWindow: '24 h',
      upstashIpLimiter: mockPass,
      upstashDeviceLimiter: mockPass,
      upstashConversionLimiter: mockConv,
    });
    expect(controller.provider).toBe('upstash');

    const db = createInMemoryDb();
    const storage = createInMemoryStorage();
    const env = makeTestEnv();
    const app = await buildApp({ env, db, storage, rateLimiter: controller });

    const dev = (await app.inject({ method: 'POST', url: '/v1/devices' })).json();
    const auth = `Device ${dev.device_id}:${dev.device_secret}`;

    const created = await app.inject({
      method: 'POST',
      url: '/v1/notes',
      headers: { authorization: auth, 'idempotency-key': 'upstash-1' },
      payload: {
        title: 'Matrices Review',
        image_paths: [`${dev.device_id}/up/1.jpg`],
        options: { handwriting: 'neat', paper: 'ruled', ink: 'blue', notes_style: 'full' },
      },
    });
    expect(created.statusCode).toBe(202);
    expect(mockConv.limit).toHaveBeenCalledWith(`conv:${dev.device_id}`);

    const noteId = created.json().note_id;
    const sampleDoc = {
      schema_version: '1.0',
      title: 'Matrices Review',
      subject: 'Discrete Math',
      language: 'en',
      blocks: [
        {
          id: 'h1',
          type: 'heading',
          level: 1,
          text: 'Matrix Inverse',
          term: null,
          items: null,
          rows: null,
          code_language: null,
          confidence: 'high',
          source_pages: [1],
        },
        {
          id: 'p1',
          type: 'paragraph',
          level: null,
          text: 'A^{-1} = adj(A) / |A| when |A| != 0.',
          term: null,
          items: null,
          rows: null,
          code_language: null,
          confidence: 'high',
          source_pages: [1],
        },
      ],
      flags: [],
    };
    const docxPath = `${dev.device_id}/${noteId}/v1/notes.docx`;
    const pdfPath = `${dev.device_id}/${noteId}/v1/notes.pdf`;
    const docxBuf = await renderNoteDocx(sampleDoc, { handwriting: 'neat', ink: 'blue' });
    await storage.uploadBuffer('notes', docxPath, docxBuf);
    await storage.uploadBuffer('notes', pdfPath, Buffer.from('%PDF-1.4\n'));
    await db.updateNoteProgress(noteId, {
      status: 'ready',
      content_json: sampleDoc,
      file_paths: { pdf: pdfPath, docx: docxPath, pages: [] },
    });

    const docxPrev = await app.inject({
      method: 'GET',
      url: `/v1/notes/${noteId}/preview?format=docx`,
      headers: { authorization: auth },
    });
    expect(docxPrev.statusCode).toBe(200);
    expect(docxPrev.json().format).toBe('docx');
    expect(docxPrev.json().html).toContain('Matrix Inverse');

    const pdfPrev = await app.inject({
      method: 'GET',
      url: `/v1/notes/${noteId}/preview?format=pdf`,
      headers: { authorization: auth },
    });
    expect(pdfPrev.statusCode).toBe(200);
    expect(pdfPrev.json().format).toBe('pdf');
    expect(pdfPrev.json().signed_url).toContain('notes.pdf');
    expect(pdfPrev.json().html).toContain('Matrix Inverse');

    await app.close();
  });
});
