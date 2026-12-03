import { fontHasGlyph, getFontSetForStyle, measureRunWidth } from './fonts.js';

export const PAGE_WIDTH = 595.28; // A4 width pt
export const PAGE_HEIGHT = 841.89; // A4 height pt
export const MARGIN_LINE_X = 62;
export const CONTENT_X = 76;
export const RIGHT_MARGIN_X = 555;
export const CONTENT_WIDTH = RIGHT_MARGIN_X - CONTENT_X; // 479 pt
export const HEADER_RULE_Y = 764;
export const FIRST_BASELINE_Y = 736;
export const BOTTOM_LIMIT_Y = 52;
export const LINE_PITCH = 24;
export const LINES_PER_PAGE =
  Math.floor((FIRST_BASELINE_Y - BOTTOM_LIMIT_Y) / LINE_PITCH) + 1;

/**
 * Parse ^{...} and _{...} markup into structured script runs.
 */
export function parseScriptSegments(text) {
  const input = String(text ?? '');
  const segments = [];
  let i = 0;
  let buf = '';

  const flush = () => {
    if (buf.length > 0) {
      segments.push({ text: buf, script: 'normal' });
      buf = '';
    }
  };

  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];
    if ((ch === '^' || ch === '_') && next === '{') {
      const closeIdx = input.indexOf('}', i + 2);
      if (closeIdx !== -1) {
        flush();
        const inner = input.slice(i + 2, closeIdx);
        segments.push({
          text: inner,
          script: ch === '^' ? 'sup' : 'sub',
        });
        i = closeIdx + 1;
        continue;
      }
    }
    buf += ch;
    i += 1;
  }
  flush();
  return segments;
}

/**
 * Split a segment into primary-font vs math-fallback-font sub-runs using fontkit glyph coverage.
 */
export function splitFallbackRuns(text, primaryFkFont, mathFkFont) {
  const runs = [];
  let currentUseMath = null;
  let currentBuf = '';

  for (const ch of String(text)) {
    const needsFallback =
      !fontHasGlyph(primaryFkFont, ch) && fontHasGlyph(mathFkFont, ch);
    if (currentUseMath === null) {
      currentUseMath = needsFallback;
      currentBuf = ch;
    } else if (currentUseMath === needsFallback) {
      currentBuf += ch;
    } else {
      runs.push({ text: currentBuf, useMath: currentUseMath });
      currentUseMath = needsFallback;
      currentBuf = ch;
    }
  }
  if (currentBuf.length > 0) {
    runs.push({ text: currentBuf, useMath: Boolean(currentUseMath) });
  }
  return runs;
}

export function measureStyledText(text, { fkPrimary, fkMath, fontSize }) {
  const segs = parseScriptSegments(text);
  let total = 0;
  for (const seg of segs) {
    const size = seg.script === 'normal' ? fontSize : fontSize * 0.68;
    const subRuns = splitFallbackRuns(seg.text, fkPrimary, fkMath);
    for (const sr of subRuns) {
      total += measureRunWidth(sr.useMath ? fkMath : fkPrimary, sr.text, size);
    }
  }
  return total;
}

export function wrapTextToLines(text, maxWidth, { fkPrimary, fkMath, fontSize }) {
  const safeMaxWidth = Math.max(24, maxWidth);
  const paragraphs = String(text ?? '').split('\n');
  const lines = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      lines.push('');
      continue;
    }

    const words = trimmed.split(/\s+/);
    let currentLine = '';

    for (const word of words) {
      const candidate = currentLine ? `${currentLine} ${word}` : word;
      if (
        measureStyledText(candidate, { fkPrimary, fkMath, fontSize }) <=
        safeMaxWidth
      ) {
        currentLine = candidate;
      } else {
        if (currentLine) {
          lines.push(currentLine);
          currentLine = '';
        }
        if (
          measureStyledText(word, { fkPrimary, fkMath, fontSize }) <=
          safeMaxWidth
        ) {
          currentLine = word;
        } else {
          // Word wider than column/line: split cleanly across characters
          let chunk = '';
          for (const ch of word) {
            const nextChunk = chunk + ch;
            if (
              measureStyledText(nextChunk, { fkPrimary, fkMath, fontSize }) >
                safeMaxWidth &&
              chunk.length > 0
            ) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk = nextChunk;
            }
          }
          currentLine = chunk;
        }
      }
    }
    if (currentLine) {
      lines.push(currentLine);
    }
  }

  return lines.length > 0 ? lines : [''];
}

function wrapCodeLinePreservingIndent(line, maxWidth, { fkMono, fkMath, fontSize }) {
  if (line.length === 0) return [''];
  if (
    measureStyledText(line, { fkPrimary: fkMono, fkMath, fontSize }) <= maxWidth
  ) {
    return [line];
  }
  const leadingMatch = line.match(/^(\s*)/);
  const indent = leadingMatch ? leadingMatch[1] : '';
  const body = line.slice(indent.length);
  const tokens = body.split(/(\s+)/);
  const wrapped = [];
  let curr = indent;

  for (const tok of tokens) {
    const candidate = curr + tok;
    if (
      measureStyledText(candidate, { fkPrimary: fkMono, fkMath, fontSize }) <=
        maxWidth ||
      curr === indent
    ) {
      curr = candidate;
    } else {
      wrapped.push(curr.trimEnd());
      curr = indent + tok.trimStart();
    }
  }
  if (curr.length > 0) {
    wrapped.push(curr);
  }
  return wrapped;
}

function computeTableColumnWidths(rows, totalWidth) {
  const colCount = Math.max(1, rows[0]?.length ?? 1);
  if (colCount === 1) return [totalWidth];
  if (colCount === 2) {
    // Check if one column is a narrow label/serial column vs equal comparison
    const maxLen0 = Math.max(...rows.map((r) => String(r[0] ?? '').length));
    const maxLen1 = Math.max(...rows.map((r) => String(r[1] ?? '').length));
    if (maxLen0 <= 12 && maxLen1 > 28) {
      const w0 = Math.round(totalWidth * 0.28);
      return [w0, totalWidth - w0];
    }
    const half = totalWidth / 2;
    return [half, totalWidth - half];
  }

  // Proportional to average content length, clamped to sensible min/max
  const weights = Array.from({ length: colCount }, (_, c) => {
    const lens = rows.map((r) => Math.min(48, Math.max(6, String(r[c] ?? '').length)));
    return lens.reduce((a, b) => a + b, 0) / rows.length;
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0) || colCount;
  const minW = Math.min(72, totalWidth / (colCount + 0.5));
  let widths = weights.map((w) => Math.max(minW, (w / totalWeight) * totalWidth));
  const sum = widths.reduce((a, b) => a + b, 0);
  widths = widths.map((w) => (w / sum) * totalWidth);
  return widths;
}

export function layoutNoteDocument(note, options = {}) {
  const handwriting = options.handwriting || 'neat';
  const paper = options.paper || 'ruled';
  const ink = options.ink || 'blue';
  const fontSet = getFontSetForStyle(handwriting);

  const bodySize = handwriting === 'quick' ? 14 : 12.5;
  const headingSizes = { 1: 16, 2: 14, 3: 13 };
  const tableSize = 11;
  const codeSize = 10.5;

  const items = [];

  const headerSubject =
    options.header?.subject?.trim() || note.subject?.trim() || 'Class Notes';
  const headerTeacher = options.header?.teacher?.trim() || '';
  const headerClass = options.header?.class?.trim() || '';
  const headerDate = options.header?.date?.trim() || '';
  const firstPageTitle =
    options.header?.title?.trim() || note.title?.trim() || 'Study Notes';

  items.push({
    kind: 'title_banner',
    text: firstPageTitle,
    fontSize: 16,
    bold: true,
    underline: true,
    centered: true,
    keepWithNext: true,
    spaceAfterLines: 0,
  });

  const detailParts = [
    headerTeacher ? `Faculty: ${headerTeacher}` : null,
    headerClass ? `Class: ${headerClass}` : null,
    headerSubject &&
    headerSubject.toLowerCase() !== 'class notes' &&
    headerSubject.toLowerCase() !== 'notes'
      ? `Subject: ${headerSubject}`
      : null,
  ].filter(Boolean);

  if (detailParts.length > 0) {
    items.push({
      kind: 'detail_row',
      text: detailParts.join('   |   '),
      fontSize: 11,
      bold: false,
      centered: true,
      spaceAfterLines: 1,
    });
  } else {
    items[0].spaceAfterLines = 1;
  }

  for (const blk of note.blocks ?? []) {
    switch (blk.type) {
      case 'heading': {
        const lvl = blk.level ?? 2;
        if (
          lvl === 1 &&
          blk.id === 'b1' &&
          blk.text?.trim().toLowerCase() === firstPageTitle.trim().toLowerCase()
        ) {
          break;
        }
        const sz = headingSizes[lvl] ?? 13.5;
        const lines = wrapTextToLines(blk.text, CONTENT_WIDTH, {
          fkPrimary: fontSet.fkBold,
          fkMath: fontSet.fkMath,
          fontSize: sz,
        });
        items.push({
          kind: 'heading',
          level: lvl,
          lines,
          fontSize: sz,
          bold: true,
          underline: lvl >= 2,
          keepWithNext: true,
          spaceBeforeLines: 1,
        });
        break;
      }

      case 'paragraph':
      case 'example':
      case 'note': {
        const prefix =
          blk.type === 'example'
            ? 'Example: '
            : blk.type === 'note'
            ? 'Note: '
            : '';
        const lines = wrapTextToLines(`${prefix}${blk.text}`, CONTENT_WIDTH, {
          fkPrimary: fontSet.fkRegular,
          fkMath: fontSet.fkMath,
          fontSize: bodySize,
        });
        items.push({
          kind: blk.type,
          lines,
          fontSize: bodySize,
          bold: false,
          spaceAfterLines: 0,
        });
        break;
      }

      case 'definition': {
        const term = String(blk.term ?? '').trim();
        const combined = `${term}: ${blk.text ?? ''}`;
        const lines = wrapTextToLines(combined, CONTENT_WIDTH, {
          fkPrimary: fontSet.fkRegular,
          fkMath: fontSet.fkMath,
          fontSize: bodySize,
        });
        items.push({
          kind: 'definition',
          term,
          lines,
          fontSize: bodySize,
          spaceAfterLines: 0,
        });
        break;
      }

      case 'bullet_list':
      case 'numbered_list': {
        const listItems = blk.items ?? [];
        const isNumbered = blk.type === 'numbered_list';
        const indentX = isNumbered ? 30 : 18;
        listItems.forEach((entry, idx) => {
          const marker = isNumbered ? `${idx + 1}.` : '-';
          const wrapped = wrapTextToLines(entry, CONTENT_WIDTH - indentX, {
            fkPrimary: fontSet.fkRegular,
            fkMath: fontSet.fkMath,
            fontSize: bodySize,
          });
          items.push({
            kind: 'list_item',
            marker,
            indentX,
            lines: wrapped,
            fontSize: bodySize,
            spaceAfterLines: idx === listItems.length - 1 ? 1 : 0,
          });
        });
        break;
      }

      case 'code': {
        const codeIndent = 14;
        const rawLines = String(blk.text ?? '').split('\n');
        const codeLines = [];
        for (const rawLine of rawLines) {
          const wrapped = wrapCodeLinePreservingIndent(
            rawLine,
            CONTENT_WIDTH - codeIndent - 10,
            {
              fkMono: fontSet.fkMono,
              fkMath: fontSet.fkMath,
              fontSize: codeSize,
            }
          );
          codeLines.push(...wrapped);
        }
        items.push({
          kind: 'code',
          indentX: codeIndent,
          lines: codeLines,
          fontSize: codeSize,
          splittableByLine: true,
          spaceBeforeLines: 1,
          spaceAfterLines: 1,
        });
        break;
      }

      case 'formula': {
        const lines = wrapTextToLines(blk.text, CONTENT_WIDTH - 24, {
          fkPrimary: fontSet.fkBold,
          fkMath: fontSet.fkMath,
          fontSize: bodySize + 0.5,
        });
        items.push({
          kind: 'formula',
          lines,
          fontSize: bodySize + 0.5,
          centered: true,
          spaceBeforeLines: 1,
          spaceAfterLines: 1,
        });
        break;
      }

      case 'table': {
        const rows = blk.rows ?? [];
        if (rows.length > 0) {
          const colWidths = computeTableColumnWidths(rows, CONTENT_WIDTH);
          const cellPadX = 8;
          const wrappedRows = rows.map((row, rIdx) => {
            const fk = rIdx === 0 ? fontSet.fkBold : fontSet.fkRegular;
            const wrappedCells = row.map((cell, cIdx) => {
              const colW = colWidths[cIdx] ?? CONTENT_WIDTH / row.length;
              return wrapTextToLines(String(cell ?? ''), colW - cellPadX * 2, {
                fkPrimary: fk,
                fkMath: fontSet.fkMath,
                fontSize: tableSize,
              });
            });
            const rowLines = Math.max(
              1,
              ...wrappedCells.map((cellLines) => cellLines.length)
            );
            return {
              isHeader: rIdx === 0,
              wrappedCells,
              rowLines,
            };
          });

          items.push({
            kind: 'table',
            colWidths,
            wrappedRows,
            cellPadX,
            fontSize: tableSize,
            spaceBeforeLines: 1,
            spaceAfterLines: 1,
          });
        }
        break;
      }

      case 'boxed_result': {
        const textWithPrefix = `∴ ${blk.text ?? ''}`;
        const lines = wrapTextToLines(textWithPrefix, CONTENT_WIDTH - 28, {
          fkPrimary: fontSet.fkBold,
          fkMath: fontSet.fkMath,
          fontSize: bodySize,
        });
        items.push({
          kind: 'boxed_result',
          lines,
          fontSize: bodySize,
          atomic: true,
          spaceBeforeLines: 1,
        });
        break;
      }
    }
  }

  const pages = [];
  let currentLines = [];
  let lineIdx = 0;

  const startNewPage = () => {
    if (currentLines.length > 0) {
      pages.push({
        pageNumber: pages.length + 1,
        operations: currentLines,
      });
    }
    currentLines = [];
    lineIdx = 0;
  };

  const remainingLines = () => LINES_PER_PAGE - lineIdx;
  const baselineForLine = (idx) => FIRST_BASELINE_Y - idx * LINE_PITCH;
  const advanceBlankLines = (count) => {
    if (count > 0 && lineIdx > 0 && remainingLines() > count) {
      lineIdx += count;
    }
  };

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const nextItem = items[i + 1];

    if (item.kind === 'title_banner' || item.kind === 'detail_row') {
      if (remainingLines() < 2) startNewPage();
      currentLines.push({
        type: 'text',
        y: baselineForLine(lineIdx),
        x: CONTENT_X,
        width: CONTENT_WIDTH,
        text: item.text,
        fontSize: item.fontSize,
        bold: Boolean(item.bold),
        underline: Boolean(item.underline),
        centered: Boolean(item.centered),
      });
      lineIdx += 1;
      advanceBlankLines(item.spaceAfterLines ?? 0);
      continue;
    }

    if (item.kind === 'heading') {
      const spaceBefore = lineIdx > 0 ? item.spaceBeforeLines ?? 0 : 0;
      const neededForHeading =
        spaceBefore + item.lines.length + (nextItem ? 1 : 0);
      if (remainingLines() < neededForHeading) {
        startNewPage();
      } else {
        lineIdx += spaceBefore;
      }
      for (const lineText of item.lines) {
        if (remainingLines() < 1) startNewPage();
        currentLines.push({
          type: 'text',
          y: baselineForLine(lineIdx),
          x: CONTENT_X,
          width: CONTENT_WIDTH,
          text: lineText,
          fontSize: item.fontSize,
          bold: true,
          underline: item.underline,
          centered: false,
        });
        lineIdx += 1;
      }
      continue;
    }

    if (item.kind === 'boxed_result') {
      const spaceBefore = lineIdx > 0 ? item.spaceBeforeLines ?? 0 : 0;
      const boxLinesNeeded = spaceBefore + item.lines.length + 1;
      if (remainingLines() < boxLinesNeeded && lineIdx > 0) {
        startNewPage();
      } else {
        lineIdx += spaceBefore;
      }
      const startLine = lineIdx;
      const topY = baselineForLine(startLine) + 15;
      const boxHeight = item.lines.length * LINE_PITCH + 8;

      currentLines.push({
        type: 'box',
        x: CONTENT_X,
        y: topY - boxHeight,
        width: CONTENT_WIDTH,
        height: boxHeight,
      });

      for (const lineText of item.lines) {
        currentLines.push({
          type: 'text',
          y: baselineForLine(lineIdx),
          x: CONTENT_X + 12,
          width: CONTENT_WIDTH - 24,
          text: lineText,
          fontSize: item.fontSize,
          bold: true,
          underline: false,
          centered: false,
        });
        lineIdx += 1;
      }
      lineIdx += 1;
      continue;
    }

    if (item.kind === 'code') {
      const spaceBefore = lineIdx > 0 ? item.spaceBeforeLines ?? 0 : 0;
      if (remainingLines() < spaceBefore + 2 && lineIdx > 0) {
        startNewPage();
      } else {
        lineIdx += spaceBefore;
      }
      let lineCursor = 0;
      while (lineCursor < item.lines.length) {
        if (remainingLines() < 1) startNewPage();
        const avail = remainingLines();
        const chunkCount = Math.min(avail, item.lines.length - lineCursor);
        const startLine = lineIdx;

        currentLines.push({
          type: 'code_bar',
          x: CONTENT_X + 4,
          topY: baselineForLine(startLine) + 15,
          height: chunkCount * LINE_PITCH,
        });

        for (let k = 0; k < chunkCount; k += 1) {
          currentLines.push({
            type: 'code_text',
            y: baselineForLine(lineIdx),
            x: CONTENT_X + item.indentX,
            text: item.lines[lineCursor + k],
            fontSize: item.fontSize,
          });
          lineIdx += 1;
        }
        lineCursor += chunkCount;
      }
      advanceBlankLines(item.spaceAfterLines ?? 0);
      continue;
    }

    if (item.kind === 'table') {
      const headerRow = item.wrappedRows[0];
      const minRowsToStart = headerRow.rowLines + (item.wrappedRows[1]?.rowLines ?? 0);
      const spaceBefore = lineIdx > 0 ? item.spaceBeforeLines ?? 0 : 0;

      if (remainingLines() < spaceBefore + minRowsToStart && lineIdx > 0) {
        startNewPage();
      } else {
        lineIdx += spaceBefore;
      }

      const emitRow = (wRow) => {
        const rowHeight = wRow.rowLines * LINE_PITCH;
        const topY = baselineForLine(lineIdx) + 16;
        const cellBaselines = Array.from({ length: wRow.rowLines }, (_, l) =>
          baselineForLine(lineIdx + l)
        );
        currentLines.push({
          type: 'table_row',
          x: CONTENT_X,
          yBottom: topY - rowHeight,
          width: CONTENT_WIDTH,
          height: rowHeight,
          colWidths: item.colWidths,
          cellPadX: item.cellPadX,
          wrappedCells: wRow.wrappedCells,
          isHeader: wRow.isHeader,
          cellBaselines,
          fontSize: item.fontSize,
        });
        lineIdx += wRow.rowLines;
      };

      for (let rIdx = 0; rIdx < item.wrappedRows.length; rIdx += 1) {
        const wRow = item.wrappedRows[rIdx];
        if (remainingLines() < wRow.rowLines) {
          startNewPage();
          if (rIdx > 0 && headerRow && remainingLines() >= headerRow.rowLines + wRow.rowLines) {
            emitRow(headerRow);
          }
        }
        emitRow(wRow);
      }

      advanceBlankLines(item.spaceAfterLines ?? 0);
      continue;
    }

    if (item.kind === 'list_item') {
      item.lines.forEach((lineText, idx) => {
        if (remainingLines() < 1) startNewPage();
        if (idx === 0) {
          currentLines.push({
            type: 'text',
            y: baselineForLine(lineIdx),
            x: CONTENT_X,
            width: item.indentX - 4,
            text: item.marker,
            fontSize: item.fontSize,
            bold: true,
          });
        }
        currentLines.push({
          type: 'text',
          y: baselineForLine(lineIdx),
          x: CONTENT_X + item.indentX,
          width: CONTENT_WIDTH - item.indentX,
          text: lineText,
          fontSize: item.fontSize,
        });
        lineIdx += 1;
      });
      advanceBlankLines(item.spaceAfterLines ?? 0);
      continue;
    }

    if (item.kind === 'definition') {
      item.lines.forEach((lineText, idx) => {
        if (remainingLines() < 1) startNewPage();
        currentLines.push({
          type: 'text',
          y: baselineForLine(lineIdx),
          x: CONTENT_X,
          width: CONTENT_WIDTH,
          text: lineText,
          fontSize: item.fontSize,
          underlinePrefix: idx === 0 ? item.term : null,
        });
        lineIdx += 1;
      });
      continue;
    }

    // paragraph, example, note, formula
    const spaceBefore = lineIdx > 0 ? item.spaceBeforeLines ?? 0 : 0;
    if (remainingLines() < spaceBefore + 1 && lineIdx > 0) {
      startNewPage();
    } else {
      lineIdx += spaceBefore;
    }
    for (const lineText of item.lines) {
      if (remainingLines() < 1) startNewPage();
      currentLines.push({
        type: 'text',
        y: baselineForLine(lineIdx),
        x: CONTENT_X,
        width: CONTENT_WIDTH,
        text: lineText,
        fontSize: item.fontSize,
        bold: item.kind === 'formula',
        centered: Boolean(item.centered),
      });
      lineIdx += 1;
    }
    advanceBlankLines(item.spaceAfterLines ?? 0);
  }

  if (currentLines.length > 0 || pages.length === 0) {
    pages.push({
      pageNumber: pages.length + 1,
      operations: currentLines,
    });
  }

  return {
    paper,
    ink,
    handwriting,
    header: {
      subject: headerSubject,
      date: headerDate,
      title: firstPageTitle,
      teacher: headerTeacher,
      class: headerClass,
    },
    pages,
  };
}
