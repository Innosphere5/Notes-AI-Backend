import { createHash } from 'node:crypto';
import { AiMaxTokensError } from './keyPool.js';
import { STAGE_B_SYSTEM_PROMPT } from './prompts.js';
import { stageBGeminiResponseSchema } from './schemas.js';
import { runWithValidationAndRepair, validateStageBOutput } from './validate.js';

const STAGE_B_PROMPT_VERSION = 'v2_nosolve';

async function composeChunk({
  noteId,
  pagesChunk,
  options,
  carryOver,
  gemini,
  cache = null,
}) {
  const notesStyle = options?.notes_style || 'full';
  const payload = {
    notes_style: notesStyle,
    header: {
      subject: options?.header?.subject || null,
      title: options?.header?.title || null,
    },
    carry_over: carryOver ?? null,
    pages: pagesChunk,
  };

  const cacheKey = cache
    ? createHash('sha256')
        .update(JSON.stringify(payload))
        .update(`:${gemini.models.text}:${STAGE_B_PROMPT_VERSION}`)
        .digest('hex')
    : null;

  if (cache && cacheKey) {
    const cached = await cache.getAiStageB(cacheKey).catch(() => null);
    if (cached) return cached;
  }

  try {
    const composed = await runWithValidationAndRepair({
      stageName: 'stage_b_compose',
      validate: (raw) =>
        validateStageBOutput(raw, pagesChunk, notesStyle, {
          forbidGeneratedSolutions: true,
        }),
      callInitial: () =>
        gemini.generateJson({
          noteId,
          stage: 'stage_b',
          model: gemini.models.text,
          systemInstruction: STAGE_B_SYSTEM_PROMPT,
          temperature: 0.1,
          maxOutputTokens: 16384,
          responseSchema: stageBGeminiResponseSchema,
          contents: [
            {
              role: 'user',
              parts: [{ text: JSON.stringify(payload) }],
            },
          ],
        }),
      callRepair: (invalidJson, errors) =>
        gemini.generateJson({
          noteId,
          stage: 'stage_b_repair',
          model: gemini.models.text,
          systemInstruction: STAGE_B_SYSTEM_PROMPT,
          temperature: 0,
          maxOutputTokens: 16384,
          responseSchema: stageBGeminiResponseSchema,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `Fix the following Note JSON so it passes all schema and semantic checks.\nValidation errors:\n${errors.join(
                    '\n'
                  )}\n\nInvalid JSON:\n${invalidJson}\n\nReturn corrected JSON only.`,
                },
              ],
            },
          ],
        }),
    });
    if (cache && cacheKey) {
      void cache.setAiStageB(cacheKey, composed).catch(() => {});
    }
    return composed;
  } catch (err) {
    if (err instanceof AiMaxTokensError && pagesChunk.length > 1) {
      const mid = Math.ceil(pagesChunk.length / 2);
      const firstHalf = await composeChunk({
        noteId,
        pagesChunk: pagesChunk.slice(0, mid),
        options,
        carryOver,
        gemini,
        cache,
      });
      const nextCarry = extractCarryOver(firstHalf);
      const secondHalf = await composeChunk({
        noteId,
        pagesChunk: pagesChunk.slice(mid),
        options,
        carryOver: nextCarry,
        gemini,
        cache,
      });
      return mergeComposedNotes([firstHalf, secondHalf], options);
    }
    throw err;
  }
}

function extractCarryOver(noteDoc) {
  const lastHeading = [...noteDoc.blocks]
    .reverse()
    .find((b) => b.type === 'heading');
  const lastBlock = noteDoc.blocks[noteDoc.blocks.length - 1];
  return {
    last_heading: lastHeading?.text ?? null,
    open_list_type:
      lastBlock &&
      (lastBlock.type === 'bullet_list' || lastBlock.type === 'numbered_list')
        ? lastBlock.type
        : null,
  };
}

function mergeComposedNotes(parts, options) {
  const first = parts[0];
  const mergedBlocks = [];
  const oldToNewId = new Map();
  let counter = 1;

  for (let idx = 0; idx < parts.length; idx += 1) {
    const part = parts[idx];
    for (let bIdx = 0; bIdx < part.blocks.length; bIdx += 1) {
      const blk = part.blocks[bIdx];
      // Skip duplicate top level-1 heading on subsequent chunks
      if (idx > 0 && bIdx === 0 && blk.type === 'heading' && blk.level === 1) {
        oldToNewId.set(`${idx}:${blk.id}`, 'b1');
        continue;
      }
      const newId = `b${counter}`;
      counter += 1;
      oldToNewId.set(`${idx}:${blk.id}`, newId);
      mergedBlocks.push({ ...blk, id: newId });
    }
  }

  const mergedFlags = [];
  for (let idx = 0; idx < parts.length; idx += 1) {
    for (const flag of parts[idx].flags ?? []) {
      const mappedId = oldToNewId.get(`${idx}:${flag.block_id}`);
      if (mappedId) {
        mergedFlags.push({ block_id: mappedId, reason: flag.reason });
      }
    }
  }

  const title = (
    options?.header?.title ||
    first.title ||
    'Study Notes'
  ).slice(0, 80);

  return {
    schema_version: '1.0',
    title,
    subject: options?.header?.subject || first.subject || null,
    language: first.language,
    blocks: mergedBlocks,
    flags: mergedFlags,
  };
}

export async function runStageB({
  noteId,
  usablePages,
  options,
  gemini,
  cache = null,
}) {
  const chunkSize = 6;
  if (usablePages.length <= chunkSize) {
    return composeChunk({
      noteId,
      pagesChunk: usablePages,
      options,
      carryOver: null,
      gemini,
      cache,
    });
  }

  const chunks = [];
  for (let i = 0; i < usablePages.length; i += chunkSize) {
    chunks.push(usablePages.slice(i, i + chunkSize));
  }

  const composedParts = [];
  let carryOver = null;
  for (const chunk of chunks) {
    const part = await composeChunk({
      noteId,
      pagesChunk: chunk,
      options,
      carryOver,
      gemini,
      cache,
    });
    composedParts.push(part);
    carryOver = extractCarryOver(part);
  }

  return mergeComposedNotes(composedParts, options);
}
