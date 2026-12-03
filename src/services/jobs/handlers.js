import {
  AiBadOutputError,
  AiUnavailableError,
  AllKeysCoolingDownError,
} from '../ai/keyPool.js';
import { NoTextFoundError, runStageA } from '../ai/stageA.js';
import { runStageB } from '../ai/stageB.js';
import { renderNoteDocx } from '../render/docx.js';
import { renderNotePdf } from '../render/pdf.js';
import { NOTES_BUCKET, PHOTOS_BUCKET } from '../storage/supabase.js';

function withTimeout(promise, ms, message) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

export async function renderAndUploadNoteFiles({ note, storage }) {
  const version = note.content_version ?? 1;
  const baseDir = `${note.device_id}/${note.id}/v${version}`;
  const pdfPath = `${baseDir}/notes.pdf`;
  const docxPath = `${baseDir}/notes.docx`;

  const { buffer: pdfBuffer } = await renderNotePdf(
    note.content_json,
    note.options
  );
  const docxBuffer = await renderNoteDocx(note.content_json, note.options);

  await storage.uploadBuffer(NOTES_BUCKET, pdfPath, pdfBuffer, 'application/pdf');
  await storage.uploadBuffer(
    NOTES_BUCKET,
    docxPath,
    docxBuffer,
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  );

  return {
    pdf: pdfPath,
    docx: docxPath,
    pages: [],
  };
}

export async function handleGenerateJob({
  job,
  db,
  storage,
  gemini,
  cache = null,
  keyPool,
  quota,
  env,
  logger,
}) {
  const log = logger.child({ job_id: job.id, note_id: job.note_id });
  const note = await db.getNoteByIdInternal(job.note_id);
  if (!note) {
    await db.completeJob(job.id);
    return;
  }

  const invalidateCache = () =>
    cache
      ? cache
          .invalidateNoteVersioned(
            note.device_id,
            note.id,
            note.content_version ?? 1
          )
          .catch(() => {})
      : Promise.resolve();

  const totalPhotos = Array.isArray(note.image_paths) ? note.image_paths.length : 0;

  try {
    await withTimeout(
      (async () => {
        // Stage A: Reading pages
        await db.updateNoteProgress(note.id, {
          status: 'processing',
          stage: 'reading',
          progress_current: Object.keys(note.pages_json ?? {}).length,
          progress_total: totalPhotos,
        });
        await invalidateCache();

        const stageAResult = await runStageA({
          note,
          storage,
          db,
          gemini,
          cache,
          maxPhotoMb: env.MAX_PHOTO_MB,
          concurrency: env.AI_CONCURRENCY,
          onProgress: async (current, total) => {
            await db.updateNoteProgress(note.id, {
              stage: 'reading',
              progress_current: current,
              progress_total: total,
            });
            await invalidateCache();
          },
        });

        // Stage B: Organising & Composing
        await db.updateNoteProgress(note.id, {
          status: 'processing',
          stage: 'organising',
          progress_current: totalPhotos,
          progress_total: totalPhotos,
        });
        await invalidateCache();

        const noteDoc = await runStageB({
          noteId: note.id,
          usablePages: stageAResult.usablePages,
          options: note.options,
          gemini,
          cache,
        });

        const resolvedTitle = (
          note.options?.header?.title ||
          note.title ||
          noteDoc.title ||
          'Study Notes'
        ).slice(0, 80);

        const resolvedSubject =
          note.options?.header?.subject || noteDoc.subject || null;

        const updatedNote = await db.updateNoteProgress(note.id, {
          title: resolvedTitle,
          content_json: {
            ...noteDoc,
            title: resolvedTitle,
            subject: resolvedSubject,
          },
          flags: noteDoc.flags ?? [],
          status: 'rendering',
          stage: 'writing',
        });

        // Render PDF + DOCX
        const filePaths = await renderAndUploadNoteFiles({
          note: updatedNote,
          storage,
        });

        await db.updateNoteProgress(note.id, {
          stage: 'finalising',
          file_paths: filePaths,
        });

        await db.updateNoteProgress(note.id, {
          status: 'ready',
          stage: 'finalising',
          file_paths: filePaths,
          error_code: null,
          error_message: null,
        });
        await invalidateCache();

        await db.completeJob(job.id);
        log.info('Generate job completed');
      })(),
      600_000,
      'Job exceeded 10-minute timeout'
    );
  } catch (err) {
    if (err instanceof AllKeysCoolingDownError) {
      const jitterMs = 1000 + Math.floor(Math.random() * 4000);
      const runAfter = new Date(err.earliestCooldownEndMs + jitterMs).toISOString();
      await db.releaseJobForRetry(job.id, {
        runAfter,
        lastError: 'AI keys cooling down',
        decrementAttempt: true,
        currentAttempts: job.attempts,
      });
      log.warn({ run_after: runAfter }, 'All AI keys cooling down; released job');
      return;
    }

    if (err instanceof NoTextFoundError) {
      await db.updateNoteProgress(note.id, {
        status: 'failed',
        error_code: 'NO_TEXT_FOUND',
        error_message: err.message,
      });
      await invalidateCache();
      await db.failJob(job.id, err.message);
      log.warn('Note failed with NO_TEXT_FOUND');
      return;
    }

    if (err instanceof AiBadOutputError) {
      await db.updateNoteProgress(note.id, {
        status: 'failed',
        error_code: 'AI_BAD_OUTPUT',
        error_message:
          'Could not structure textbook pages cleanly. Please try retaking clearer photos.',
      });
      await invalidateCache();
      await db.failJob(job.id, 'AI_BAD_OUTPUT');
      log.error('Note failed with AI_BAD_OUTPUT');
      return;
    }

    const isAiUnavailable = err instanceof AiUnavailableError;
    const noActiveKeys =
      keyPool && keyPool.getReadiness().activeCount === 0;
    const attempts = job.attempts ?? 1;
    const maxAttempts = job.max_attempts ?? 5;

    if (attempts < maxAttempts && !noActiveKeys) {
      const backoffSec = Math.min(300, Math.pow(2, attempts) * 5);
      const runAfter = new Date(Date.now() + backoffSec * 1000).toISOString();
      await db.releaseJobForRetry(job.id, {
        runAfter,
        lastError: String(err?.message ?? 'Job error').slice(0, 300),
      });
      log.warn({ attempts, run_after: runAfter }, 'Released job for retry');
      return;
    }

    const code = isAiUnavailable || noActiveKeys ? 'AI_UNAVAILABLE' : 'INTERNAL';
    const userMessage = noActiveKeys
      ? 'Gemini API key was rejected (403/401). Please enable Gemini API billing or update GEMINI_API_KEY_1 in backend/.env. Daily quota refunded.'
      : isAiUnavailable
      ? 'AI service is temporarily unavailable. Your daily quota has been refunded.'
      : 'An unexpected error occurred while processing your notes.';

    await db.updateNoteProgress(note.id, {
      status: 'failed',
      error_code: code,
      error_message: userMessage,
    });
    await invalidateCache();
    await db.failJob(job.id, String(err?.message ?? code).slice(0, 300));

    if (isAiUnavailable && totalPhotos > 0) {
      await quota.refund(note.device_id, totalPhotos).catch(() => {});
    }

    log.error({ error_code: code }, 'Note generation failed permanently');
  }
}

export async function handleRenderJob({ job, db, storage, cache = null, logger }) {
  const log = logger.child({ job_id: job.id, note_id: job.note_id });
  const note = await db.getNoteByIdInternal(job.note_id);
  if (!note || !note.content_json) {
    await db.completeJob(job.id);
    return;
  }
  const invalidateCache = () =>
    cache
      ? cache
          .invalidateNoteVersioned(
            note.device_id,
            note.id,
            note.content_version ?? 1
          )
          .catch(() => {})
      : Promise.resolve();

  try {
    const version = note.content_version ?? 1;
    // Skip rendering if already marked ready for this content_version
    if (
      note.status === 'ready' &&
      note.file_paths?.pdf?.includes(`/v${version}/`) &&
      note.file_paths?.docx?.includes(`/v${version}/`)
    ) {
      await db.completeJob(job.id);
      return;
    }

    await db.updateNoteProgress(note.id, {
      status: 'rendering',
      stage: 'writing',
    });

    const filePaths = await renderAndUploadNoteFiles({ note, storage });

    await db.updateNoteProgress(note.id, {
      status: 'ready',
      stage: 'finalising',
      file_paths: filePaths,
      error_code: null,
      error_message: null,
    });
    await invalidateCache();

    await db.completeJob(job.id);
    log.info('Render job completed');
  } catch (err) {
    const attempts = job.attempts ?? 1;
    const maxAttempts = job.max_attempts ?? 5;
    if (attempts < maxAttempts) {
      const backoffSec = Math.min(120, Math.pow(2, attempts) * 3);
      await db.releaseJobForRetry(job.id, {
        runAfter: new Date(Date.now() + backoffSec * 1000).toISOString(),
        lastError: String(err?.message ?? 'Render error').slice(0, 300),
      });
      return;
    }
    await db.updateNoteProgress(note.id, {
      status: 'failed',
      error_code: 'INTERNAL',
      error_message: 'Failed to render notebook files.',
    });
    await db.failJob(job.id, String(err?.message ?? 'Render failed').slice(0, 300));
    log.error('Render job failed permanently');
  }
}

export async function runCleanupSweep({ db, storage, env, logger }) {
  const expiredReady = await db.findExpiredPhotoCleanupNotes(
    env.PHOTO_RETENTION_DAYS
  );
  for (const note of expiredReady) {
    if (Array.isArray(note.image_paths) && note.image_paths.length > 0) {
      await storage
        .removeObjects(PHOTOS_BUCKET, note.image_paths)
        .catch(() => {});
      await db
        .updateNoteProgress(note.id, { image_paths: [] })
        .catch(() => {});
    }
  }

  const expiredFailed = await db.findExpiredFailedNotes(30);
  for (const note of expiredFailed) {
    if (Array.isArray(note.image_paths) && note.image_paths.length > 0) {
      await storage
        .removeObjects(PHOTOS_BUCKET, note.image_paths)
        .catch(() => {});
    }
    const noteFiles = [];
    if (note.file_paths?.pdf) noteFiles.push(note.file_paths.pdf);
    if (note.file_paths?.docx) noteFiles.push(note.file_paths.docx);
    if (Array.isArray(note.file_paths?.pages)) {
      noteFiles.push(...note.file_paths.pages);
    }
    if (noteFiles.length > 0) {
      await storage.removeObjects(NOTES_BUCKET, noteFiles).catch(() => {});
    }
    await db.deleteNote(note.device_id, note.id).catch(() => {});
  }

  logger.info(
    {
      photos_pruned_notes: expiredReady.length,
      failed_notes_pruned: expiredFailed.length,
    },
    'Cleanup sweep finished'
  );
}
