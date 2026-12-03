import { createHash } from 'node:crypto';
import { AiSafetyBlockError } from './keyPool.js';
import { STAGE_A_SYSTEM_PROMPT } from './prompts.js';
import { stageAGeminiResponseSchema } from './schemas.js';
import { runWithValidationAndRepair, validateStageAOutput } from './validate.js';
import { preprocessPhoto } from './preprocess.js';
import { PHOTOS_BUCKET } from '../storage/supabase.js';

const STAGE_A_PROMPT_VERSION = 'v2_nosolve';

export class NoTextFoundError extends Error {
  constructor(
    message = 'No readable book text was found in the submitted photos. Please retake clearer photos.'
  ) {
    super(message);
    this.name = 'NoTextFoundError';
  }
}

export async function runStageA({
  note,
  storage,
  db,
  gemini,
  cache = null,
  maxPhotoMb = 8,
  concurrency = 5,
  onProgress,
}) {
  const pagesMap = { ...(note.pages_json ?? {}) };
  const totalPages = note.image_paths.length;
  const warnings = [];

  let completedCount = Object.keys(pagesMap).length;
  if (onProgress) {
    await onProgress(completedCount, totalPages);
  }

  const pendingIndices = [];
  for (let i = 0; i < totalPages; i += 1) {
    const pageKey = String(i + 1);
    if (!pagesMap[pageKey]) {
      pendingIndices.push(i);
    }
  }

  let persistLock = Promise.resolve();
  const savePageIncremental = (pageKey, extraction) => {
    persistLock = persistLock.then(async () => {
      pagesMap[pageKey] = extraction;
      completedCount = Object.keys(pagesMap).length;
      await db.updateNoteProgress(note.id, {
        pages_json: pagesMap,
        progress_current: completedCount,
        progress_total: totalPages,
      });
      if (onProgress) {
        await onProgress(completedCount, totalPages);
      }
    });
    return persistLock;
  };

  async function processSinglePage(idx) {
    const pageNum = idx + 1;
    const pageKey = String(pageNum);
    const objectPath = note.image_paths[idx];

    const rawBytes = await storage.downloadBuffer(PHOTOS_BUCKET, objectPath);
    const preprocessed = await preprocessPhoto(rawBytes, maxPhotoMb);
    if (preprocessed.warnings.length > 0) {
      warnings.push({
        page: pageNum,
        warnings: preprocessed.warnings,
      });
    }

    const cacheKey = cache
      ? createHash('sha256')
          .update(preprocessed.buffer)
          .update(`:${gemini.models.vision}:${note.options?.language_hint || ''}:${STAGE_A_PROMPT_VERSION}`)
          .digest('hex')
      : null;

    if (cache && cacheKey) {
      const cached = await cache.getAiStageA(cacheKey).catch(() => null);
      if (cached) {
        await savePageIncremental(pageKey, { ...cached, page: pageNum });
        return;
      }
    }

    const base64Image = preprocessed.buffer.toString('base64');
    const userPrompt = `Transcribe textbook page ${pageNum} of ${totalPages}.${
      note.options?.language_hint
        ? ` Language hint: ${note.options.language_hint}.`
        : ''
    }`;

    try {
      const extraction = await runWithValidationAndRepair({
        stageName: `stage_a_page_${pageNum}`,
        validate: (raw) => validateStageAOutput(raw, pageNum),
        callInitial: () =>
          gemini.generateJson({
            noteId: note.id,
            stage: `stage_a_${pageNum}`,
            model: gemini.models.vision,
            systemInstruction: STAGE_A_SYSTEM_PROMPT,
            temperature: 0.05,
            maxOutputTokens: 16384,
            mediaResolution: 'MEDIA_RESOLUTION_MEDIUM',
            responseSchema: stageAGeminiResponseSchema,
            contents: [
              {
                role: 'user',
                parts: [
                  { text: userPrompt },
                  {
                    inlineData: {
                      mimeType: preprocessed.mimeType,
                      data: base64Image,
                    },
                  },
                ],
              },
            ],
          }),
        callRepair: (invalidJson, errors) =>
          gemini.generateJson({
            noteId: note.id,
            stage: `stage_a_${pageNum}_repair`,
            model: gemini.models.vision,
            systemInstruction: STAGE_A_SYSTEM_PROMPT,
            temperature: 0,
            maxOutputTokens: 16384,
            responseSchema: stageAGeminiResponseSchema,
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: `Fix the following JSON so it strictly satisfies the schema and validation errors.\nValidation errors:\n${errors.join(
                      '\n'
                    )}\n\nInvalid JSON:\n${invalidJson}\n\nReturn corrected JSON only.`,
                  },
                ],
              },
            ],
          }),
      });

      if (cache && cacheKey) {
        void cache.setAiStageA(cacheKey, extraction).catch(() => {});
      }

      await savePageIncremental(pageKey, extraction);
    } catch (err) {
      if (err instanceof AiSafetyBlockError) {
        await savePageIncremental(pageKey, {
          page: pageNum,
          usable: false,
          unusable_reason: 'not_a_book_page',
          language: note.options?.language_hint || 'en',
          blocks: [],
        });
        return;
      }
      throw err;
    }
  }

  // Run up to 6 pages concurrently
  const poolSize = Math.min(6, Math.max(1, concurrency));
  let cursor = 0;
  async function workerLoop() {
    while (cursor < pendingIndices.length) {
      const nextIdx = pendingIndices[cursor];
      cursor += 1;
      await processSinglePage(nextIdx);
    }
  }

  const results = await Promise.allSettled(
    Array.from({ length: poolSize }, () => workerLoop())
  );
  await persistLock;

  const firstFailure = results.find((r) => r.status === 'rejected');
  if (firstFailure) {
    throw firstFailure.reason;
  }

  const orderedExtractions = [];
  for (let i = 1; i <= totalPages; i += 1) {
    orderedExtractions.push(pagesMap[String(i)]);
  }

  const usablePages = orderedExtractions.filter((p) => p && p.usable);
  const unusablePages = orderedExtractions.filter((p) => !p || !p.usable);

  if (usablePages.length === 0) {
    throw new NoTextFoundError();
  }

  return {
    allPages: orderedExtractions,
    usablePages,
    unusablePages,
    warnings,
  };
}
