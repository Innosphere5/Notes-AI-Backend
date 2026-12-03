import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb } from 'pdf-lib';
import {
  getFontSetForStyle,
  loadFontBuffer,
  measureRunWidth,
} from './fonts.js';
import {
  BOTTOM_LIMIT_Y,
  CONTENT_X,
  FIRST_BASELINE_Y,
  HEADER_RULE_Y,
  LINE_PITCH,
  MARGIN_LINE_X,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  RIGHT_MARGIN_X,
  layoutNoteDocument,
  parseScriptSegments,
  splitFallbackRuns,
} from './layout.js';

const COLOR_PAPER = {
  ruled: rgb(0.985, 0.985, 0.975),
  plain: rgb(1, 0.992, 0.973),
  grid: rgb(0.973, 0.98, 0.976),
};

const COLOR_RULED_LINE = rgb(0.749, 0.816, 0.918); // #BFD0EA
const COLOR_GRID_LINE = rgb(0.86, 0.89, 0.94);
const COLOR_RED_MARGIN = rgb(0.784, 0.271, 0.231); // #C8453B
const COLOR_INK = {
  blue: rgb(0.122, 0.227, 0.541), // #1F3A8A
  black: rgb(0.118, 0.141, 0.188), // #1E2430
};
const COLOR_CODE_BAR = rgb(0.69, 0.776, 1);

function drawStyledLine({
  page,
  text,
  x,
  y,
  fontSize,
  pdfPrimary,
  fkPrimary,
  pdfMath,
  fkMath,
  color,
  centered,
  maxWidth,
  underline,
  underlinePrefix,
}) {
  const segments = parseScriptSegments(text);

  // Compute total width if centered
  let startX = x;
  let totalWidth = 0;
  const computedRuns = [];

  for (const seg of segments) {
    const segSize = seg.script === 'normal' ? fontSize : fontSize * 0.68;
    const yOffset =
      seg.script === 'sup'
        ? fontSize * 0.34
        : seg.script === 'sub'
        ? -fontSize * 0.18
        : 0;
    const subRuns = splitFallbackRuns(seg.text, fkPrimary, fkMath);

    for (const sr of subRuns) {
      const fk = sr.useMath ? fkMath : fkPrimary;
      const pdfFont = sr.useMath ? pdfMath : pdfPrimary;
      const w = measureRunWidth(fk, sr.text, segSize);
      computedRuns.push({
        text: sr.text,
        pdfFont,
        size: segSize,
        yOffset,
        width: w,
      });
      totalWidth += w;
    }
  }

  if (centered && maxWidth) {
    startX = x + Math.max(0, (maxWidth - totalWidth) / 2);
  }

  let cursorX = startX;
  for (const run of computedRuns) {
    page.drawText(run.text, {
      x: cursorX,
      y: y + run.yOffset,
      size: run.size,
      font: run.pdfFont,
      color,
    });
    cursorX += run.width;
  }

  if (underline && totalWidth > 0) {
    page.drawLine({
      start: { x: startX, y: y - 3 },
      end: { x: startX + totalWidth, y: y - 3 },
      thickness: 0.9,
      color,
    });
  }

  if (underlinePrefix) {
    const prefixW = measureRunWidth(fkPrimary, underlinePrefix, fontSize);
    if (prefixW > 0) {
      page.drawLine({
        start: { x: startX, y: y - 3 },
        end: { x: startX + prefixW, y: y - 3 },
        thickness: 0.85,
        color,
      });
    }
  }
}

function drawNotebookBackground(page, paper) {
  page.drawRectangle({
    x: 0,
    y: 0,
    width: PAGE_WIDTH,
    height: PAGE_HEIGHT,
    color: COLOR_PAPER[paper] ?? COLOR_PAPER.ruled,
  });

  if (paper === 'ruled') {
    for (let y = FIRST_BASELINE_Y; y >= BOTTOM_LIMIT_Y; y -= LINE_PITCH) {
      page.drawLine({
        start: { x: 0, y },
        end: { x: PAGE_WIDTH, y },
        thickness: 0.7,
        color: COLOR_RULED_LINE,
      });
    }
    page.drawLine({
      start: { x: MARGIN_LINE_X, y: 0 },
      end: { x: MARGIN_LINE_X, y: PAGE_HEIGHT },
      thickness: 1.1,
      color: COLOR_RED_MARGIN,
    });
  } else if (paper === 'grid') {
    for (let y = FIRST_BASELINE_Y; y >= BOTTOM_LIMIT_Y; y -= LINE_PITCH) {
      page.drawLine({
        start: { x: CONTENT_X - 12, y },
        end: { x: RIGHT_MARGIN_X + 12, y },
        thickness: 0.5,
        color: COLOR_GRID_LINE,
      });
    }
    for (let x = CONTENT_X - 12; x <= RIGHT_MARGIN_X + 12; x += LINE_PITCH) {
      page.drawLine({
        start: { x, y: BOTTOM_LIMIT_Y },
        end: { x, y: FIRST_BASELINE_Y },
        thickness: 0.5,
        color: COLOR_GRID_LINE,
      });
    }
  }

  // Red rule under header on every page
  page.drawLine({
    start: { x: 0, y: HEADER_RULE_Y },
    end: { x: PAGE_WIDTH, y: HEADER_RULE_Y },
    thickness: 1.2,
    color: COLOR_RED_MARGIN,
  });
}

function drawPageHeader({
  page,
  header,
  pageNumber,
  totalPages,
  pdfRegular,
  pdfBold,
  fkRegular,
  fkBold,
  pdfMath,
  fkMath,
  inkColor,
}) {
  // Subject at top left
  drawStyledLine({
    page,
    text: header.subject || 'Notes',
    x: CONTENT_X,
    y: 792,
    fontSize: 17,
    pdfPrimary: pdfBold,
    fkPrimary: fkBold,
    pdfMath,
    fkMath,
    color: inkColor,
  });

  // Date & Page fields with underlines at top right
  const rightBoxX = 415;
  const dateText = `Date: ${header.date || '__________'}`;
  const pageText = `Page: ${pageNumber} / ${totalPages}`;

  drawStyledLine({
    page,
    text: dateText,
    x: rightBoxX,
    y: 804,
    fontSize: 11.5,
    pdfPrimary: pdfRegular,
    fkPrimary: fkRegular,
    pdfMath,
    fkMath,
    color: inkColor,
  });
  page.drawLine({
    start: { x: rightBoxX + 32, y: 801 },
    end: { x: RIGHT_MARGIN_X, y: 801 },
    thickness: 0.6,
    color: COLOR_RULED_LINE,
  });

  drawStyledLine({
    page,
    text: pageText,
    x: rightBoxX,
    y: 782,
    fontSize: 11.5,
    pdfPrimary: pdfRegular,
    fkPrimary: fkRegular,
    pdfMath,
    fkMath,
    color: inkColor,
  });
  page.drawLine({
    start: { x: rightBoxX + 32, y: 779 },
    end: { x: RIGHT_MARGIN_X, y: 779 },
    thickness: 0.6,
    color: COLOR_RULED_LINE,
  });
}

export async function renderNotePdf(note, options = {}) {
  const layout = layoutNoteDocument(note, options);
  const fontSet = getFontSetForStyle(layout.handwriting);

  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  const pdfRegular = await pdfDoc.embedFont(loadFontBuffer(fontSet.regularFile));
  const pdfBold = await pdfDoc.embedFont(loadFontBuffer(fontSet.boldFile));
  const pdfMono = await pdfDoc.embedFont(loadFontBuffer(fontSet.monoFile));
  const pdfMath = await pdfDoc.embedFont(loadFontBuffer(fontSet.mathFile));

  const inkColor = COLOR_INK[layout.ink] ?? COLOR_INK.blue;
  const totalPages = layout.pages.length;

  for (const pagePlan of layout.pages) {
    const page = pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    drawNotebookBackground(page, layout.paper);
    drawPageHeader({
      page,
      header: layout.header,
      pageNumber: pagePlan.pageNumber,
      totalPages,
      pdfRegular,
      pdfBold,
      fkRegular: fontSet.fkRegular,
      fkBold: fontSet.fkBold,
      pdfMath,
      fkMath: fontSet.fkMath,
      inkColor,
    });

    for (const op of pagePlan.operations) {
      if (op.type === 'text') {
        drawStyledLine({
          page,
          text: op.text,
          x: op.x,
          y: op.y,
          fontSize: op.fontSize,
          pdfPrimary: op.bold ? pdfBold : pdfRegular,
          fkPrimary: op.bold ? fontSet.fkBold : fontSet.fkRegular,
          pdfMath,
          fkMath: fontSet.fkMath,
          color: inkColor,
          centered: op.centered,
          maxWidth: op.width,
          underline: op.underline,
          underlinePrefix: op.underlinePrefix,
        });
      } else if (op.type === 'code_bar') {
        page.drawRectangle({
          x: op.x,
          y: op.topY - op.height + 4,
          width: 3,
          height: op.height - 2,
          color: COLOR_CODE_BAR,
        });
      } else if (op.type === 'code_text') {
        drawStyledLine({
          page,
          text: op.text,
          x: op.x,
          y: op.y,
          fontSize: op.fontSize,
          pdfPrimary: pdfMono,
          fkPrimary: fontSet.fkMono,
          pdfMath,
          fkMath: fontSet.fkMath,
          color: inkColor,
        });
      } else if (op.type === 'box') {
        page.drawRectangle({
          x: op.x,
          y: op.y,
          width: op.width,
          height: op.height,
          borderColor: inkColor,
          borderWidth: 1.25,
          color: rgb(1, 1, 1),
          opacity: 0.45,
        });
      } else if (op.type === 'table_row') {
        let cellX = op.x;
        const padX = op.cellPadX ?? 8;
        const colWidths = op.colWidths ?? [];
        const wrappedCells = op.wrappedCells ?? [];

        for (let c = 0; c < wrappedCells.length; c += 1) {
          const colW = colWidths[c] ?? op.width / Math.max(1, wrappedCells.length);
          page.drawRectangle({
            x: cellX,
            y: op.yBottom,
            width: colW,
            height: op.height,
            borderColor: COLOR_RULED_LINE,
            borderWidth: 0.85,
            color: op.isHeader ? rgb(0.92, 0.945, 0.99) : undefined,
            opacity: op.isHeader ? 0.65 : undefined,
          });

          const cellLines = wrappedCells[c] ?? [''];
          for (let l = 0; l < cellLines.length; l += 1) {
            const lineBaseline = op.cellBaselines[l] ?? op.yBottom + 6;
            drawStyledLine({
              page,
              text: cellLines[l],
              x: cellX + padX,
              y: lineBaseline,
              fontSize: op.fontSize,
              pdfPrimary: op.isHeader ? pdfBold : pdfRegular,
              fkPrimary: op.isHeader ? fontSet.fkBold : fontSet.fkRegular,
              pdfMath,
              fkMath: fontSet.fkMath,
              color: inkColor,
            });
          }

          cellX += colW;
        }
      }
    }
  }

  const bytes = await pdfDoc.save();
  return {
    buffer: Buffer.from(bytes),
    pageCount: totalPages,
    layout,
  };
}
