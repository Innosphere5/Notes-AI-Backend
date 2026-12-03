import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { noteBlockSchema, noteOptionsSchema } from '../services/ai/schemas.js';
import {
  renderDocxHtmlPreview,
  renderPdfHtmlPreview,
} from '../services/render/htmlPreview.js';
import { signNoteFiles } from '../services/storage/signedUrls.js';
import { NOTES_BUCKET, PHOTOS_BUCKET } from '../services/storage/supabase.js';

const uuidSchema = z.string().uuid();

function assertDeviceOwnedPaths(deviceId, paths) {
  const prefix = `${deviceId}/`;
  for (const p of paths) {
    if (
      typeof p !== 'string' ||
      !p.startsWith(prefix) ||
      p.includes('..') ||
      p.includes('\\')
    ) {
      throw new AppError(
        'INVALID_REQUEST',
        'All image_paths must belong to the authenticated device folder',
        400
      );
    }
  }
}

export function registerNoteRoutes(app, deps) {
  const createNoteSchema = z.object({
    topic_id: z.string().uuid().nullable().optional(),
    title: z.string().trim().max(120).optional(),
    image_paths: z
      .array(z.string().min(1))
      .min(1)
      .max(deps.env.MAX_PHOTOS_PER_NOTE),
    options: noteOptionsSchema.default({}),
  });

  const listQuerySchema = z.object({
    topic_id: z.string().uuid().optional(),
    cursor: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  });

  const patchContentSchema = z.object({
    base_version: z.number().int().min(1),
    title: z.string().trim().min(1).max(80).optional(),
    blocks: z.array(noteBlockSchema).min(1),
  });

  const renderSchema = z.object({
    options: noteOptionsSchema,
  });

  app.post(
    '/v1/notes',
    { preHandler: [deps.deviceAuth] },
    async (request, reply) => {
      const idempotencyKeyRaw = request.headers['idempotency-key'];
      if (
        typeof idempotencyKeyRaw !== 'string' ||
        idempotencyKeyRaw.trim().length === 0 ||
        idempotencyKeyRaw.length > 128
      ) {
        throw new AppError(
          'INVALID_REQUEST',
          'Header Idempotency-Key is required',
          400
        );
      }
      const idempotencyKey = idempotencyKeyRaw.trim();
      const deviceId = request.deviceId;
      const body = createNoteSchema.parse(request.body);

      assertDeviceOwnedPaths(deviceId, body.image_paths);

      const existing = await deps.db.getNoteByIdempotencyKey(
        deviceId,
        idempotencyKey
      );
      if (existing) {
        return reply.status(202).send({
          note_id: existing.id,
          status: existing.status,
        });
      }

      if (body.topic_id) {
        const topic = await deps.db.getTopicById(deviceId, body.topic_id);
        if (!topic) {
          throw new AppError('NOT_FOUND', 'Topic not found', 404);
        }
      }

      await deps.quota.reserve(deviceId, body.image_paths.length);
      let rateStatus = null;
      try {
        if (deps.rateLimiter) {
          rateStatus = await deps.rateLimiter.consumeConversion(deviceId);
        }
      } catch (err) {
        await deps.quota.refund(deviceId, body.image_paths.length).catch(() => {});
        throw err;
      }

      if (rateStatus) {
        reply.header('X-RateLimit-Limit', String(rateStatus.limit));
        reply.header('X-RateLimit-Remaining', String(rateStatus.remaining));
        reply.header('X-RateLimit-Reset', String(Math.ceil(rateStatus.resetAtMs / 1000)));
      }

      let note;
      try {
        note = await deps.db.createNote({
          deviceId,
          topicId: body.topic_id ?? null,
          title: body.title || body.options.header?.title || '',
          options: body.options,
          imagePaths: body.image_paths,
          idempotencyKey,
        });
        await deps.db.enqueueJob({ noteId: note.id, kind: 'generate' });
        deps.triggerWorker?.();
      } catch (err) {
        // Unique race on idempotency key or transient insert failure
        const raceExisting = await deps.db
          .getNoteByIdempotencyKey(deviceId, idempotencyKey)
          .catch(() => null);
        if (raceExisting) {
          await deps.quota.refund(deviceId, body.image_paths.length).catch(() => {});
          return reply.status(202).send({
            note_id: raceExisting.id,
            status: raceExisting.status,
          });
        }
        await deps.quota.refund(deviceId, body.image_paths.length).catch(() => {});
        throw err;
      }

      if (deps.cache) {
        await deps.cache.invalidateNote(deviceId, note.id).catch(() => {});
      }

      request.log.info(
        { request_id: request.requestId, note_id: note.id },
        'Created note generation job'
      );

      return reply.status(202).send({
        note_id: note.id,
        status: note.status,
      });
    }
  );

  app.get(
    '/v1/notes',
    { preHandler: [deps.deviceAuth] },
    async (request) => {
      const query = listQuerySchema.parse(request.query ?? {});
      if (deps.cache) {
        const cached = await deps.cache
          .getNotesList(request.deviceId, {
            topicId: query.topic_id || '',
            cursor: query.cursor || '',
            limit: query.limit,
          })
          .catch(() => null);
        if (cached) return cached;
      }

      const { items, nextCursor } = await deps.db.listNotes(request.deviceId, {
        topicId: query.topic_id,
        cursor: query.cursor,
        limit: query.limit,
      });

      const mapped = await Promise.all(
        items.map(async (row) => {
          let thumbnailUrl = null;
          const firstPagePath = row.file_paths?.pages?.[0];
          if (firstPagePath) {
            thumbnailUrl = await deps.storage
              .createSignedUrl(
                NOTES_BUCKET,
                firstPagePath,
                deps.env.SIGNED_URL_TTL_S
              )
              .catch(() => null);
          }

          return {
            id: row.id,
            topic_id: row.topic_id,
            title: row.title || row.content_json?.title || 'Untitled Notes',
            status: row.status,
            page_count: Array.isArray(row.image_paths)
              ? row.image_paths.length
              : 0,
            options: row.options,
            thumbnail_url: thumbnailUrl,
            created_at: row.created_at,
          };
        })
      );

      const responsePayload = {
        items: mapped,
        next_cursor: nextCursor,
      };
      if (deps.cache) {
        void deps.cache
          .setNotesList(
            request.deviceId,
            {
              topicId: query.topic_id || '',
              cursor: query.cursor || '',
              limit: query.limit,
            },
            responsePayload
          )
          .catch(() => {});
      }
      return responsePayload;
    }
  );

  app.get(
    '/v1/notes/:id',
    { preHandler: [deps.deviceAuth] },
    async (request) => {
      const idCheck = uuidSchema.safeParse(request.params?.id);
      if (!idCheck.success) {
        throw new AppError('INVALID_REQUEST', 'Invalid note id', 400);
      }

      if (deps.cache) {
        const cached = await deps.cache
          .getNoteDetail(request.deviceId, idCheck.data)
          .catch(() => null);
        if (cached) return cached;
      }

      const note = await deps.db.getNoteById(request.deviceId, idCheck.data);
      if (!note) {
        throw new AppError('NOT_FOUND', 'Note not found', 404);
      }

      if (note.status === 'queued' && deps.triggerWorker) {
        const lastTouchedMs = new Date(note.updated_at || note.created_at).getTime();
        if (Number.isFinite(lastTouchedMs) && Date.now() - lastTouchedMs > 5000) {
          deps.triggerWorker();
        }
      }

      const files =
        note.status === 'ready'
          ? await signNoteFiles(
              deps.storage,
              note.file_paths,
              deps.env.SIGNED_URL_TTL_S
            )
          : { pdf_url: null, docx_url: null, page_urls: [] };

      const detailPayload = {
        id: note.id,
        topic_id: note.topic_id,
        title: note.title || note.content_json?.title || 'Untitled Notes',
        status: note.status,
        options: note.options,
        progress: {
          stage: note.stage || 'preparing',
          current: note.progress_current ?? 0,
          total: note.progress_total ?? 0,
        },
        content: note.content_json ?? null,
        content_version: note.content_version ?? 1,
        files,
        flags: note.flags ?? [],
        error: note.error_code
          ? {
              code: note.error_code,
              message: note.error_message || 'Processing failed',
            }
          : null,
        created_at: note.created_at,
        updated_at: note.updated_at,
      };

      if (deps.cache) {
        void deps.cache
          .setNoteDetail(request.deviceId, idCheck.data, detailPayload)
          .catch(() => {});
      }

      return detailPayload;
    }
  );

  app.patch(
    '/v1/notes/:id/content',
    { preHandler: [deps.deviceAuth] },
    async (request, reply) => {
      const idCheck = uuidSchema.safeParse(request.params?.id);
      if (!idCheck.success) {
        throw new AppError('INVALID_REQUEST', 'Invalid note id', 400);
      }
      const body = patchContentSchema.parse(request.body);

      const existing = await deps.db.getNoteById(request.deviceId, idCheck.data);
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Note not found', 404);
      }
      if (!existing.content_json) {
        throw new AppError(
          'INVALID_REQUEST',
          'Note content is not ready for editing yet',
          400
        );
      }

      // Enforce unique block ids & heading first block
      const seenIds = new Set();
      for (const blk of body.blocks) {
        if (seenIds.has(blk.id)) {
          throw new AppError(
            'INVALID_REQUEST',
            `Duplicate block id: ${blk.id}`,
            400
          );
        }
        seenIds.add(blk.id);
      }
      if (body.blocks[0]?.type !== 'heading') {
        throw new AppError(
          'INVALID_REQUEST',
          'First block must be a heading',
          400
        );
      }

      const nextTitle = body.title ?? existing.content_json.title;
      const validBlockIds = new Set(body.blocks.map((b) => b.id));
      const nextFlags = (existing.content_json.flags ?? []).filter((f) =>
        validBlockIds.has(f.block_id)
      );

      const nextContent = {
        ...existing.content_json,
        title: nextTitle,
        blocks: body.blocks,
        flags: nextFlags,
      };

      const updated = await deps.db.updateNoteContentOptimistic(
        request.deviceId,
        idCheck.data,
        body.base_version,
        nextContent,
        nextTitle
      );

      if (!updated) {
        throw new AppError(
          'INVALID_REQUEST',
          'Version conflict: note was updated elsewhere. Reload and try again.',
          409
        );
      }

      await deps.db.enqueueJob({ noteId: updated.id, kind: 'render' });
      deps.triggerWorker?.();
      if (deps.cache) {
        await deps.cache
          .invalidateNoteVersioned(request.deviceId, updated.id, body.base_version)
          .catch(() => {});
      }

      return reply.status(202).send({
        note_id: updated.id,
        status: updated.status,
        content_version: updated.content_version,
      });
    }
  );

  app.post(
    '/v1/notes/:id/render',
    { preHandler: [deps.deviceAuth] },
    async (request, reply) => {
      const idCheck = uuidSchema.safeParse(request.params?.id);
      if (!idCheck.success) {
        throw new AppError('INVALID_REQUEST', 'Invalid note id', 400);
      }
      const body = renderSchema.parse(request.body);
      const existing = await deps.db.getNoteById(request.deviceId, idCheck.data);
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Note not found', 404);
      }
      if (!existing.content_json) {
        throw new AppError(
          'INVALID_REQUEST',
          'Note has no content_json to render yet',
          400
        );
      }

      await deps.db.updateNoteProgress(existing.id, {
        options: body.options,
        status: 'rendering',
        stage: 'writing',
        error_code: null,
        error_message: null,
      });
      await deps.db.enqueueJob({ noteId: existing.id, kind: 'render' });
      deps.triggerWorker?.();
      if (deps.cache) {
        await deps.cache
          .invalidateNoteVersioned(
            request.deviceId,
            existing.id,
            existing.content_version ?? 1
          )
          .catch(() => {});
      }

      return reply.status(202).send({
        note_id: existing.id,
        status: 'rendering',
      });
    }
  );

  app.post(
    '/v1/notes/:id/regenerate',
    { preHandler: [deps.deviceAuth] },
    async (request, reply) => {
      const idCheck = uuidSchema.safeParse(request.params?.id);
      if (!idCheck.success) {
        throw new AppError('INVALID_REQUEST', 'Invalid note id', 400);
      }
      const existing = await deps.db.getNoteById(request.deviceId, idCheck.data);
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Note not found', 404);
      }
      const photoCount = Array.isArray(existing.image_paths)
        ? existing.image_paths.length
        : 0;
      if (photoCount === 0) {
        throw new AppError(
          'INVALID_REQUEST',
          'Source photos have expired or been removed; retake photos to regenerate',
          400
        );
      }

      await deps.quota.reserve(request.deviceId, photoCount);
      try {
        if (deps.rateLimiter) {
          await deps.rateLimiter.consumeConversion(request.deviceId);
        }
      } catch (err) {
        await deps.quota.refund(request.deviceId, photoCount).catch(() => {});
        throw err;
      }

      try {
        await deps.db.updateNoteProgress(existing.id, {
          status: 'queued',
          stage: 'preparing',
          progress_current: 0,
          progress_total: photoCount,
          pages_json: null,
          content_json: null,
          flags: [],
          error_code: null,
          error_message: null,
        });
        await deps.db.enqueueJob({ noteId: existing.id, kind: 'generate' });
        deps.triggerWorker?.();
        if (deps.cache) {
          await deps.cache
            .invalidateNoteVersioned(
              request.deviceId,
              existing.id,
              existing.content_version ?? 1
            )
            .catch(() => {});
        }
      } catch (err) {
        await deps.quota.refund(request.deviceId, photoCount).catch(() => {});
        throw err;
      }

      return reply.status(202).send({
        note_id: existing.id,
        status: 'queued',
      });
    }
  );

  app.delete(
    '/v1/notes/:id',
    { preHandler: [deps.deviceAuth] },
    async (request) => {
      const idCheck = uuidSchema.safeParse(request.params?.id);
      if (!idCheck.success) {
        throw new AppError('INVALID_REQUEST', 'Invalid note id', 400);
      }

      const deleted = await deps.db.deleteNote(request.deviceId, idCheck.data);
      if (!deleted) {
        throw new AppError('NOT_FOUND', 'Note not found', 404);
      }

      if (Array.isArray(deleted.image_paths) && deleted.image_paths.length > 0) {
        await deps.storage
          .removeObjects(PHOTOS_BUCKET, deleted.image_paths)
          .catch(() => {});
      }

      const noteFiles = [];
      if (deleted.file_paths?.pdf) noteFiles.push(deleted.file_paths.pdf);
      if (deleted.file_paths?.docx) noteFiles.push(deleted.file_paths.docx);
      if (Array.isArray(deleted.file_paths?.pages)) {
        noteFiles.push(...deleted.file_paths.pages);
      }
      if (noteFiles.length > 0) {
        await deps.storage.removeObjects(NOTES_BUCKET, noteFiles).catch(() => {});
      }
      if (deps.cache) {
        await deps.cache
          .invalidateNoteVersioned(
            request.deviceId,
            deleted.id,
            deleted.content_version ?? 1
          )
          .catch(() => {});
      }

      return { deleted: true, id: deleted.id };
    }
  );

  const previewQuerySchema = z.object({
    format: z.enum(['pdf', 'docx']).default('pdf'),
  });

  app.get(
    '/v1/notes/:id/preview',
    { preHandler: [deps.deviceAuth] },
    async (request) => {
      const idCheck = uuidSchema.safeParse(request.params?.id);
      if (!idCheck.success) {
        throw new AppError('INVALID_REQUEST', 'Invalid note id', 400);
      }
      const { format } = previewQuerySchema.parse(request.query ?? {});
      const note = await deps.db.getNoteById(request.deviceId, idCheck.data);
      if (!note) {
        throw new AppError('NOT_FOUND', 'Note not found', 404);
      }

      if (note.status === 'queued' && deps.triggerWorker) {
        const lastTouchedMs = new Date(note.updated_at || note.created_at).getTime();
        if (Number.isFinite(lastTouchedMs) && Date.now() - lastTouchedMs > 5000) {
          deps.triggerWorker();
        }
      }
      if (note.status !== 'ready') {
        throw new AppError(
          'INVALID_REQUEST',
          'Note preview is available once rendering is ready',
          400
        );
      }

      const version = note.content_version ?? 1;
      if (deps.cache) {
        const cached = await deps.cache
          .getNotePreview(note.id, version, format)
          .catch(() => null);
        if (cached) return cached;
      }

      const objectPath =
        format === 'docx' ? note.file_paths?.docx : note.file_paths?.pdf;
      const signedUrl = objectPath
        ? await deps.storage
            .createSignedUrl(NOTES_BUCKET, objectPath, deps.env.SIGNED_URL_TTL_S)
            .catch(() => null)
        : null;

      let html = null;
      if (format === 'docx') {
        let docxBuffer = null;
        if (note.file_paths?.docx) {
          docxBuffer = await deps.storage
            .downloadBuffer(NOTES_BUCKET, note.file_paths.docx)
            .catch(() => null);
        }
        html = await renderDocxHtmlPreview({
          note: note.content_json || { title: note.title, blocks: [] },
          options: note.options || {},
          docxBuffer,
        });
      } else {
        html = renderPdfHtmlPreview({
          note: note.content_json || { title: note.title, blocks: [] },
          options: note.options || {},
        });
      }

      const previewPayload = {
        note_id: note.id,
        title: note.title || note.content_json?.title || 'Untitled Notes',
        format,
        signed_url: signedUrl,
        html,
      };
      if (deps.cache) {
        void deps.cache
          .setNotePreview(note.id, version, format, previewPayload)
          .catch(() => {});
      }
      return previewPayload;
    }
  );
}
