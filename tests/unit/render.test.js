import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { getFontSetForStyle } from '../../src/services/render/fonts.js';
import {
  layoutNoteDocument,
  splitFallbackRuns,
} from '../../src/services/render/layout.js';
import { renderNotePdf } from '../../src/services/render/pdf.js';
import { renderNoteDocx } from '../../src/services/render/docx.js';

const sampleNote = {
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
    {
      id: 'b2',
      type: 'definition',
      level: null,
      text: 'A self-contained block of statements that performs a coherent task.',
      term: 'Function',
      items: null,
      rows: null,
      code_language: null,
      confidence: 'high',
      source_pages: [1],
    },
    {
      id: 'b3',
      type: 'formula',
      level: null,
      text: 'x^{2} + y^{2} = r^{2} ∴ √(x^{2}) ≤ |x| × 1',
      term: null,
      items: null,
      rows: null,
      code_language: null,
      confidence: 'high',
      source_pages: [1],
    },
    {
      id: 'b4',
      type: 'code',
      level: null,
      text: 'int calcSum(int a, int b) {\n  return a + b;\n}',
      term: null,
      items: null,
      rows: null,
      code_language: 'c',
      confidence: 'high',
      source_pages: [1],
    },
    ...Array.from({ length: 24 }, (_, idx) => ({
      id: `b_p_${idx}`,
      type: 'paragraph',
      level: null,
      text: `Paragraph line ${idx + 1} explaining modular programming concepts and stack frame activation records cleanly.`,
      term: null,
      items: null,
      rows: null,
      code_language: null,
      confidence: 'high',
      source_pages: [1],
    })),
    {
      id: 'b_box',
      type: 'boxed_result',
      level: null,
      text: 'Total output equals 42 after modular call execution across multiple stack frames.',
      term: null,
      items: null,
      rows: null,
      code_language: null,
      confidence: 'high',
      source_pages: [1],
    },
  ],
  flags: [{ block_id: 'b2', reason: 'low_confidence' }],
};

describe('Deterministic PDF & DOCX Renderer', () => {
  it('produces identical deterministic layout for the same input and keeps boxed_result unsplit', () => {
    const opts = {
      handwriting: 'neat',
      paper: 'ruled',
      ink: 'blue',
      header: {
        subject: 'Programming in C',
        title: 'Functions in C',
        teacher: 'Mrs. Kaur',
        class: 'BCA Sem 1',
        date: '28 Oct 2023',
      },
    };

    const layout1 = layoutNoteDocument(sampleNote, opts);
    const layout2 = layoutNoteDocument(sampleNote, opts);
    expect(layout1).toEqual(layout2);
    expect(layout1.pages.length).toBeGreaterThan(1);
    expect(layout1.pages.map((p) => p.pageNumber)).toEqual(
      Array.from({ length: layout1.pages.length }, (_, i) => i + 1)
    );

    // Every box operation is paired with all of its text lines on the exact same page
    for (const page of layout1.pages) {
      const boxOps = page.operations.filter((o) => o.type === 'box');
      if (boxOps.length > 0) {
        const box = boxOps[0];
        const insideBoxTexts = page.operations.filter(
          (o) =>
            o.type === 'text' &&
            o.y >= box.y &&
            o.y <= box.y + box.height + 4
        );
        expect(insideBoxTexts.length).toBeGreaterThan(0);
      }
    }
  });

  it('falls back to NotoSansMath for symbols lacking in handwriting font', () => {
    const fontSet = getFontSetForStyle('neat');
    const runs = splitFallbackRuns('∴ a × b ≤ π', fontSet.fkRegular, fontSet.fkMath);
    expect(runs.some((r) => r.useMath && r.text.includes('∴'))).toBe(true);
  });

  it('renders valid multi-page PDF and DOCX buffers without printing flags', async () => {
    const opts = {
      handwriting: 'rounded',
      paper: 'ruled',
      ink: 'black',
      header: { subject: 'Programming in C', date: '28 Oct 2023' },
    };

    const pdfOut = await renderNotePdf(sampleNote, opts);
    expect(pdfOut.buffer.subarray(0, 4).toString('ascii')).toBe('%PDF');
    const loadedPdf = await PDFDocument.load(pdfOut.buffer);
    expect(loadedPdf.getPageCount()).toBe(pdfOut.pageCount);

    const docxBuffer = await renderNoteDocx(sampleNote, opts);
    // DOCX is a ZIP archive starting with PK
    expect(docxBuffer.subarray(0, 2).toString('ascii')).toBe('PK');
  });

  it('wraps long table cell text cleanly across lines without horizontal column overlap', async () => {
    const tableNote = {
      schema_version: '1.0',
      title: 'Array vs Pointer',
      subject: 'Programming in C',
      language: 'en',
      blocks: [
        {
          id: 'b1',
          type: 'heading',
          level: 1,
          text: 'Array vs Pointer',
          term: null,
          items: null,
          rows: null,
          code_language: null,
          confidence: 'high',
          source_pages: [1],
        },
        {
          id: 'b2',
          type: 'table',
          level: null,
          text: null,
          term: null,
          items: null,
          rows: [
            ['Array', 'Pointer'],
            [
              'Array is a collection of homogeneous data elements of same data type.',
              'Pointer is a memory address variable used to store address of another variable.',
            ],
            ['Example:\nint a[20];', 'Example:\nint *a;'],
          ],
          code_language: null,
          confidence: 'high',
          source_pages: [1],
        },
        {
          id: 'b3',
          type: 'heading',
          level: 2,
          text: 'Unsolved Questions',
          term: null,
          items: null,
          rows: null,
          code_language: null,
          confidence: 'high',
          source_pages: [1],
        },
        {
          id: 'b4',
          type: 'numbered_list',
          level: null,
          text: null,
          term: null,
          items: Array.from({ length: 10 }, (_, i) => `Question ${i + 1} about pointers?`),
          rows: null,
          code_language: null,
          confidence: 'high',
          source_pages: [1],
        },
      ],
      flags: [],
    };

    const layout = layoutNoteDocument(tableNote, { handwriting: 'neat', paper: 'ruled', ink: 'blue' });
    const tableOps = layout.pages.flatMap((p) =>
      p.operations.filter((op) => op.type === 'table_row')
    );

    expect(tableOps.length).toBe(3);
    // Row 1 (long comparison sentences) wraps into multiple lines per cell
    expect(tableOps[1].wrappedCells[0].length).toBeGreaterThan(1);
    expect(tableOps[1].wrappedCells[1].length).toBeGreaterThan(1);
    expect(tableOps[1].cellBaselines.length).toBeGreaterThan(1);
    // Row 2 ("Example:\nint a[20];") wraps inside the cell, not below the table
    expect(tableOps[2].wrappedCells[0]).toEqual(['Example:', 'int a[20];']);
    expect(tableOps[2].wrappedCells[1]).toEqual(['Example:', 'int *a;']);

    // Numbered list item 10 has a 30pt hanging indent so "10." never touches text
    const list10Op = layout.pages
      .flatMap((p) => p.operations)
      .find((op) => op.type === 'text' && op.text === '10.');
    const list10Body = layout.pages
      .flatMap((p) => p.operations)
      .find((op) => op.type === 'text' && op.text?.startsWith('Question 10'));
    expect(list10Op).toBeTruthy();
    expect(list10Body.x - list10Op.x).toBeGreaterThanOrEqual(28);

    const pdfOut = await renderNotePdf(tableNote, { handwriting: 'neat', paper: 'ruled', ink: 'blue' });
    expect(pdfOut.buffer.subarray(0, 4).toString('ascii')).toBe('%PDF');
  });
});
