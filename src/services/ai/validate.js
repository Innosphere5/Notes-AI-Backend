import { AiBadOutputError } from './keyPool.js';
import { noteDocumentSchema, pageExtractionSchema } from './schemas.js';

export function stripJsonFences(rawText) {
  let trimmed = String(rawText ?? '').trim();
  if (trimmed.startsWith('```')) {
    trimmed = trimmed.replace(/^```(?:json)?\s*/i, '');
    trimmed = trimmed.replace(/\s*```$/, '');
  }
  return trimmed.trim();
}

export function normalizeWhitespace(text) {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n+/g, '\n')
    .trim();
}

export function validateStageAOutput(rawText, expectedPage) {
  const cleaned = stripJsonFences(rawText);
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    return {
      ok: false,
      errors: [`Invalid JSON syntax: ${err.message}`],
      rawJson: cleaned,
    };
  }

  const res = pageExtractionSchema.safeParse(parsed);
  if (!res.success) {
    return {
      ok: false,
      errors: res.error.issues.map(
        (i) => `${i.path.join('.') || 'root'}: ${i.message}`
      ),
      rawJson: cleaned,
    };
  }

  const value = { ...res.data, page: expectedPage };
  return { ok: true, value };
}

export function validateStageBOutput(
  rawText,
  usableStageAPages,
  notesStyle = 'full',
  { forbidGeneratedSolutions = false } = {}
) {
  const cleaned = stripJsonFences(rawText);
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    return {
      ok: false,
      errors: [`Invalid JSON syntax: ${err.message}`],
      rawJson: cleaned,
    };
  }

  const res = noteDocumentSchema.safeParse(parsed);
  if (!res.success) {
    return {
      ok: false,
      errors: res.error.issues.map(
        (i) => `${i.path.join('.') || 'root'}: ${i.message}`
      ),
      rawJson: cleaned,
    };
  }

  const note = res.data;
  const errors = [];

  // 1. Unique block ids
  const blockIds = new Set();
  for (const blk of note.blocks) {
    if (blockIds.has(blk.id)) {
      errors.push(`Duplicate block id: ${blk.id}`);
    }
    blockIds.add(blk.id);
  }

  // 2. First block must be heading
  if (note.blocks[0]?.type !== 'heading') {
    errors.push('First block must be a heading');
  }

  // 3. Every flag points to a real block
  for (const flag of note.flags) {
    if (!blockIds.has(flag.block_id)) {
      errors.push(`Flag references unknown block_id: ${flag.block_id}`);
    }
  }

  // 4. Every usable page appears in at least one block's source_pages
  const coveredPages = new Set();
  for (const blk of note.blocks) {
    for (const p of blk.source_pages) {
      coveredPages.add(p);
    }
  }
  for (const pageObj of usableStageAPages) {
    if (pageObj.usable && !coveredPages.has(pageObj.page)) {
      errors.push(`Usable page ${pageObj.page} is missing from all block source_pages`);
    }
  }

  // 5. Every printed source code and formula block in Stage B matches Stage A after whitespace normalization,
  //    and every Stage A code/formula is preserved in Stage B.
  const stageACodeSet = new Set();
  const stageAFormulaSet = new Set();
  for (const pageObj of usableStageAPages) {
    for (const blk of pageObj.blocks) {
      if (blk.type === 'code' && blk.text) {
        stageACodeSet.add(normalizeWhitespace(blk.text));
      }
      if (blk.type === 'formula' && blk.text) {
        stageAFormulaSet.add(normalizeWhitespace(blk.text));
      }
    }
  }

  const stageBCodeNorms = new Set();
  const stageBFormulaNorms = new Set();

  for (const blk of note.blocks) {
    if (forbidGeneratedSolutions && blk.is_generated_solution) {
      errors.push(
        `Block ${blk.id} has is_generated_solution=true; do not solve or answer questions not printed on the source page`
      );
    }
    if (blk.type === 'code') {
      const norm = normalizeWhitespace(blk.text);
      stageBCodeNorms.add(norm);
      if (!blk.is_generated_solution && !stageACodeSet.has(norm)) {
        errors.push(
          `Code block ${blk.id} does not match any Stage A code block after whitespace normalization`
        );
      }
    }
    if (blk.type === 'formula') {
      const norm = normalizeWhitespace(blk.text);
      stageBFormulaNorms.add(norm);
      if (!blk.is_generated_solution && !stageAFormulaSet.has(norm)) {
        errors.push(
          `Formula block ${blk.id} does not match any Stage A formula block after whitespace normalization`
        );
      }
    }
  }

  if (notesStyle === 'full') {
    for (const srcCode of stageACodeSet) {
      if (!stageBCodeNorms.has(srcCode)) {
        errors.push('Full mode dropped a printed Stage A code block');
      }
    }
    for (const srcFormula of stageAFormulaSet) {
      if (!stageBFormulaNorms.has(srcFormula)) {
        errors.push('Full mode dropped a printed Stage A formula block');
      }
    }
  }

  // 6. In 'full' mode, ensure no definitions, examples, or tables from Stage A are dropped
  if (notesStyle === 'full') {
    let stageATableCount = 0;
    let stageAExampleCount = 0;
    const stageADefTerms = new Set();

    for (const pageObj of usableStageAPages) {
      for (const blk of pageObj.blocks) {
        if (blk.type === 'table') stageATableCount += 1;
        if (blk.type === 'example') stageAExampleCount += 1;
        if (blk.type === 'definition' && blk.term) {
          stageADefTerms.add(normalizeWhitespace(blk.term).toLowerCase());
        }
      }
    }

    const stageBTableCount = note.blocks.filter((b) => b.type === 'table').length;
    const stageBExampleCount = note.blocks.filter((b) => b.type === 'example').length;
    const stageBAllText = note.blocks
      .map((b) => `${b.term ?? ''} ${b.text ?? ''} ${(b.items ?? []).join(' ')}`)
      .join(' ')
      .toLowerCase();

    if (stageBTableCount < stageATableCount) {
      errors.push(
        `Full mode must keep all ${stageATableCount} tables from Stage A (found ${stageBTableCount})`
      );
    }
    if (stageBExampleCount < stageAExampleCount) {
      errors.push(
        `Full mode must keep all ${stageAExampleCount} examples from Stage A (found ${stageBExampleCount})`
      );
    }
    for (const term of stageADefTerms) {
      if (!stageBAllText.includes(term)) {
        errors.push(`Full mode dropped definition term: "${term}"`);
      }
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      errors,
      rawJson: cleaned,
    };
  }

  return { ok: true, value: note };
}

export async function runWithValidationAndRepair({
  callInitial,
  callRepair,
  validate,
  stageName,
}) {
  // Attempt 1 + 1 repair
  for (let stageTry = 0; stageTry < 2; stageTry += 1) {
    const rawInitial = await callInitial();
    const firstCheck = validate(rawInitial);
    if (firstCheck.ok) {
      return firstCheck.value;
    }

    const rawRepair = await callRepair(firstCheck.rawJson, firstCheck.errors);
    const repairCheck = validate(rawRepair);
    if (repairCheck.ok) {
      return repairCheck.value;
    }

    if (stageTry === 1) {
      throw new AiBadOutputError(
        `${stageName} failed validation after repair and stage retry`,
        repairCheck.errors
      );
    }
  }

  throw new AiBadOutputError(`${stageName} failed validation`, []);
}
