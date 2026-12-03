import {
  AlignmentType,
  BorderStyle,
  Document,
  Header,
  HeadingLevel,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  UnderlineType,
  WidthType,
} from 'docx';
import { getFontSetForStyle, loadFontBuffer } from './fonts.js';
import { parseScriptSegments } from './layout.js';

function makeStyledRuns(text, { fontName, colorHex, sizeHalfPt, bold = false, underline = false }) {
  const segs = parseScriptSegments(text);
  return segs.map(
    (seg) =>
      new TextRun({
        text: seg.text,
        font: fontName,
        color: colorHex,
        size: sizeHalfPt,
        bold,
        underline: underline ? { type: UnderlineType.SINGLE } : undefined,
        superScript: seg.script === 'sup',
        subScript: seg.script === 'sub',
      })
  );
}

export async function renderNoteDocx(note, options = {}) {
  const handwriting = options.handwriting || 'neat';
  const ink = options.ink || 'blue';
  const fontSet = getFontSetForStyle(handwriting);
  const fontName = fontSet.spec.familyName;
  const inkHex = ink === 'black' ? '1E2430' : '1F3A8A';

  const headerSubject = options.header?.subject || note.subject || 'Notes';
  const headerTitle = options.header?.title || note.title || 'Study Notes';
  const headerTeacher = options.header?.teacher || '';
  const headerClass = options.header?.class || '';
  const headerDate = options.header?.date || '';

  const children = [];

  // Centred underlined title
  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 120 },
      children: makeStyledRuns(headerTitle, {
        fontName,
        colorHex: inkHex,
        sizeHalfPt: 34,
        bold: true,
        underline: true,
      }),
    })
  );

  const details = [
    headerTeacher ? `Faculty: ${headerTeacher}` : null,
    headerClass ? `Class: ${headerClass}` : null,
    headerSubject ? `Subject: ${headerSubject}` : null,
    headerDate ? `Date: ${headerDate}` : null,
  ].filter(Boolean);

  if (details.length > 0) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 240 },
        children: makeStyledRuns(details.join('   |   '), {
          fontName,
          colorHex: '585F6C',
          sizeHalfPt: 22,
        }),
      })
    );
  }

  for (const blk of note.blocks ?? []) {
    switch (blk.type) {
      case 'heading': {
        const lvl = blk.level ?? 2;
        if (
          lvl === 1 &&
          blk.id === 'b1' &&
          blk.text?.trim().toLowerCase() === headerTitle.trim().toLowerCase()
        ) {
          break;
        }
        const headingMap = {
          1: HeadingLevel.HEADING_1,
          2: HeadingLevel.HEADING_2,
          3: HeadingLevel.HEADING_3,
        };
        children.push(
          new Paragraph({
            heading: headingMap[lvl] ?? HeadingLevel.HEADING_2,
            spacing: { before: 200, after: 100 },
            children: makeStyledRuns(blk.text ?? '', {
              fontName,
              colorHex: inkHex,
              sizeHalfPt: lvl === 1 ? 32 : lvl === 2 ? 28 : 26,
              bold: true,
              underline: lvl >= 2,
            }),
          })
        );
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
        children.push(
          new Paragraph({
            spacing: { after: 140 },
            children: makeStyledRuns(`${prefix}${blk.text ?? ''}`, {
              fontName,
              colorHex: inkHex,
              sizeHalfPt: 24,
            }),
          })
        );
        break;
      }

      case 'definition': {
        children.push(
          new Paragraph({
            spacing: { after: 140 },
            children: [
              ...makeStyledRuns(`${blk.term ?? ''}`, {
                fontName,
                colorHex: inkHex,
                sizeHalfPt: 24,
                bold: true,
                underline: true,
              }),
              ...makeStyledRuns(`: ${blk.text ?? ''}`, {
                fontName,
                colorHex: inkHex,
                sizeHalfPt: 24,
              }),
            ],
          })
        );
        break;
      }

      case 'bullet_list': {
        for (const item of blk.items ?? []) {
          children.push(
            new Paragraph({
              bullet: { level: 0 },
              spacing: { after: 80 },
              children: makeStyledRuns(item, {
                fontName,
                colorHex: inkHex,
                sizeHalfPt: 24,
              }),
            })
          );
        }
        break;
      }

      case 'numbered_list': {
        (blk.items ?? []).forEach((item, idx) => {
          children.push(
            new Paragraph({
              indent: { left: 360, hanging: 240 },
              spacing: { after: 80 },
              children: makeStyledRuns(`${idx + 1}. ${item}`, {
                fontName,
                colorHex: inkHex,
                sizeHalfPt: 24,
              }),
            })
          );
        });
        break;
      }

      case 'code': {
        const codeLines = String(blk.text ?? '').split('\n');
        for (const line of codeLines) {
          children.push(
            new Paragraph({
              indent: { left: 360 },
              border: {
                left: {
                  color: 'B0C6FF',
                  space: 8,
                  style: BorderStyle.SINGLE,
                  size: 18,
                },
              },
              shading: {
                type: ShadingType.CLEAR,
                fill: 'F5F7FD',
              },
              spacing: { after: 40 },
              children: [
                new TextRun({
                  text: line || ' ',
                  font: fontSet.spec.familyName === 'JetBrains Mono' ? 'JetBrains Mono' : 'JetBrains Mono',
                  color: inkHex,
                  size: 20,
                }),
              ],
            })
          );
        }
        break;
      }

      case 'formula': {
        children.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 120, after: 120 },
            children: makeStyledRuns(blk.text ?? '', {
              fontName,
              colorHex: inkHex,
              sizeHalfPt: 26,
              bold: true,
            }),
          })
        );
        break;
      }

      case 'boxed_result': {
        children.push(
          new Paragraph({
            spacing: { before: 120, after: 160 },
            border: {
              top: { color: inkHex, space: 6, style: BorderStyle.SINGLE, size: 12 },
              bottom: { color: inkHex, space: 6, style: BorderStyle.SINGLE, size: 12 },
              left: { color: inkHex, space: 8, style: BorderStyle.SINGLE, size: 12 },
              right: { color: inkHex, space: 8, style: BorderStyle.SINGLE, size: 12 },
            },
            children: makeStyledRuns(`∴ ${blk.text ?? ''}`, {
              fontName,
              colorHex: inkHex,
              sizeHalfPt: 24,
              bold: true,
            }),
          })
        );
        break;
      }

      case 'table': {
        const rows = (blk.rows ?? []).map(
          (row, rIdx) =>
            new TableRow({
              children: row.map(
                (cellText) =>
                  new TableCell({
                    children: [
                      new Paragraph({
                        children: makeStyledRuns(cellText, {
                          fontName,
                          colorHex: inkHex,
                          sizeHalfPt: 22,
                          bold: rIdx === 0,
                        }),
                      }),
                    ],
                  })
              ),
            })
        );
        if (rows.length > 0) {
          children.push(
            new Table({
              width: { size: 100, type: WidthType.PERCENTAGE },
              rows,
            })
          );
        }
        break;
      }
    }
  }

  const doc = new Document({
    fonts: [
      {
        name: fontName,
        data: loadFontBuffer(fontSet.regularFile),
        characterSet: '00',
      },
      {
        name: 'JetBrains Mono',
        data: loadFontBuffer(fontSet.monoFile),
        characterSet: '00',
      },
    ],
    sections: [
      {
        properties: {
          page: {
            margin: {
              top: 1440,
              bottom: 1440,
              right: 1150,
              left: 1800, // wider left margin like a physical notebook
            },
          },
        },
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                border: {
                  bottom: {
                    color: 'C8453B',
                    space: 4,
                    style: BorderStyle.SINGLE,
                    size: 12,
                  },
                },
                children: [
                  new TextRun({
                    text: `${headerSubject}    |    Page `,
                    font: fontName,
                    color: inkHex,
                    size: 22,
                  }),
                  new TextRun({
                    children: [PageNumber.CURRENT],
                    font: fontName,
                    color: inkHex,
                    size: 22,
                  }),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  });

  return Packer.toBuffer(doc);
}
