import mammoth from 'mammoth';
import { parseScriptSegments } from './layout.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatRichHtml(text) {
  return parseScriptSegments(text)
    .map((seg) => {
      const safe = escapeHtml(seg.text).replace(/\n/g, '<br/>');
      if (seg.script === 'sup') return `<sup>${safe}</sup>`;
      if (seg.script === 'sub') return `<sub>${safe}</sub>`;
      return safe;
    })
    .join('');
}

function renderBlocksAsHtml(note = {}, options = {}) {
  const blocks = Array.isArray(note?.blocks) ? note.blocks : [];
  const headerSubject = options.header?.subject || note.subject || 'Notes';
  const headerTitle = options.header?.title || note.title || 'Study Notes';
  const headerTeacher = options.header?.teacher || '';
  const headerClass = options.header?.class || '';
  const headerDate = options.header?.date || '';

  const details = [
    headerTeacher ? `Faculty: ${headerTeacher}` : null,
    headerClass ? `Class: ${headerClass}` : null,
    headerSubject ? `Subject: ${headerSubject}` : null,
    headerDate ? `Date: ${headerDate}` : null,
  ].filter(Boolean);

  const parts = [
    `<h1 class="doc-title">${formatRichHtml(headerTitle)}</h1>`,
    details.length > 0
      ? `<p class="doc-meta">${escapeHtml(details.join('  |  '))}</p>`
      : '',
  ];

  for (const blk of blocks) {
    if (!blk || typeof blk !== 'object') continue;
    switch (blk.type) {
      case 'heading': {
        const tag = (blk.level || 1) <= 1 ? 'h2' : 'h3';
        parts.push(`<${tag}>${formatRichHtml(blk.text || '')}</${tag}>`);
        break;
      }
      case 'definition': {
        const term = blk.term ? `<strong>${formatRichHtml(blk.term)}:</strong> ` : '';
        parts.push(`<p>${term}${formatRichHtml(blk.text || '')}</p>`);
        break;
      }
      case 'bullet_list': {
        const items = Array.isArray(blk.items) ? blk.items : [];
        parts.push(
          `<ul>${items.map((it) => `<li>${formatRichHtml(it)}</li>`).join('')}</ul>`
        );
        break;
      }
      case 'numbered_list': {
        const items = Array.isArray(blk.items) ? blk.items : [];
        parts.push(
          `<ol>${items.map((it) => `<li>${formatRichHtml(it)}</li>`).join('')}</ol>`
        );
        break;
      }
      case 'table': {
        const rows = Array.isArray(blk.rows) ? blk.rows : [];
        if (rows.length > 0) {
          const rowsHtml = rows
            .map((row, rIdx) => {
              const cells = Array.isArray(row) ? row : [];
              const tag = rIdx === 0 ? 'th' : 'td';
              return `<tr>${cells
                .map((c) => `<${tag}>${formatRichHtml(c)}</${tag}>`)
                .join('')}</tr>`;
            })
            .join('');
          parts.push(`<table>${rowsHtml}</table>`);
        }
        break;
      }
      case 'code': {
        parts.push(`<pre><code>${escapeHtml(blk.text || '')}</code></pre>`);
        break;
      }
      case 'boxed_result': {
        parts.push(
          `<div class="boxed-result">∴ ${formatRichHtml(blk.text || '')}</div>`
        );
        break;
      }
      default: {
        parts.push(`<p>${formatRichHtml(blk.text || '')}</p>`);
        break;
      }
    }
  }
  return parts.join('\n');
}

export async function renderDocxHtmlPreview({ note, options = {}, docxBuffer = null }) {
  const inkHex = options.ink === 'black' ? '#1E2430' : '#1F3A8A';
  const title = options.header?.title || note?.title || 'Word Document';
  let bodyHtml = '';

  if (docxBuffer) {
    try {
      const converted = await mammoth.convertToHtml({ buffer: docxBuffer });
      bodyHtml = converted.value || '';
    } catch {
      bodyHtml = '';
    }
  }

  if (!bodyHtml.trim()) {
    bodyHtml = renderBlocksAsHtml(note, options);
  }

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=4.0" />
<title>${escapeHtml(title)}</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 14px;
    background: #EAEEF5;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: ${inkHex};
  }
  .doc-badge {
    max-width: 780px;
    margin: 0 auto 10px auto;
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 12px;
    color: #475569;
    font-weight: 600;
  }
  .pill {
    background: #1E40AF;
    color: #FFFFFF;
    padding: 3px 9px;
    border-radius: 999px;
    font-size: 11px;
    letter-spacing: 0.4px;
  }
  .page {
    max-width: 780px;
    margin: 0 auto 18px auto;
    background: #FFFFFF;
    padding: 28px 26px;
    border-radius: 6px;
    box-shadow: 0 3px 14px rgba(15, 23, 42, 0.12);
    line-height: 1.55;
    font-size: 15px;
    color: ${inkHex};
    overflow-wrap: break-word;
  }
  h1, h2, h3, .doc-title {
    color: ${inkHex};
    margin: 14px 0 8px 0;
    line-height: 1.3;
  }
  h1, .doc-title { font-size: 21px; text-align: center; text-decoration: underline; }
  h2 { font-size: 17px; border-bottom: 1.5px solid #CBD5E1; padding-bottom: 4px; }
  h3 { font-size: 15.5px; }
  .doc-meta { text-align: center; font-size: 13px; color: #475569; margin-bottom: 18px; }
  p { margin: 8px 0; }
  ul, ol { margin: 8px 0 12px 0; padding-left: 22px; }
  li { margin: 4px 0; }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 12px 0;
    font-size: 13.5px;
  }
  th, td {
    border: 1px solid #94A3B8;
    padding: 7px 9px;
    text-align: left;
    vertical-align: top;
  }
  th {
    background: #EFF6FF;
    font-weight: 700;
  }
  pre {
    background: #F8FAFC;
    border-left: 3px solid #60A5FA;
    padding: 10px 12px;
    border-radius: 4px;
    overflow-x: auto;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 13px;
    color: #0F172A;
  }
  .boxed-result {
    border: 1.5px solid ${inkHex};
    background: #FFFBEB;
    padding: 9px 12px;
    border-radius: 4px;
    font-weight: 700;
    margin: 12px 0;
  }
</style>
</head>
<body>
  <div class="doc-badge">
    <span>${escapeHtml(title)}</span>
    <span class="pill">DOCX VIEW</span>
  </div>
  <div class="page">
    ${bodyHtml}
  </div>
</body>
</html>`;
}

export function renderPdfHtmlPreview({ note, options = {} }) {
  const inkHex = options.ink === 'black' ? '#1E2430' : '#1F3A8A';
  const paper = options.paper || 'ruled';
  const paperBg =
    paper === 'plain' ? '#FFFDF7' : paper === 'grid' ? '#F8FAF9' : '#FBFAF7';
  const title = options.header?.title || note?.title || 'Handwritten PDF';
  const bodyHtml = renderBlocksAsHtml(note, options);

  const paperTexture =
    paper === 'ruled'
      ? `background-image: linear-gradient(to right, transparent 43px, rgba(200,69,59,0.55) 43px, rgba(200,69,59,0.55) 44.5px, transparent 44.5px), repeating-linear-gradient(to bottom, transparent, transparent 27px, rgba(191,208,234,0.85) 27px, rgba(191,208,234,0.85) 28px);`
      : paper === 'grid'
      ? `background-image: linear-gradient(to right, rgba(203,213,225,0.45) 1px, transparent 1px), linear-gradient(to bottom, rgba(203,213,225,0.45) 1px, transparent 1px); background-size: 24px 24px;`
      : '';

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=4.0" />
<title>${escapeHtml(title)}</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 14px;
    background: #E2E8F0;
    font-family: "Comic Sans MS", "Bradley Hand", -apple-system, sans-serif;
    color: ${inkHex};
  }
  .page {
    max-width: 780px;
    margin: 0 auto 18px auto;
    background-color: ${paperBg};
    ${paperTexture}
    padding: 26px 22px 32px ${paper === 'ruled' ? '58px' : '26px'};
    border-radius: 6px;
    box-shadow: 0 3px 14px rgba(15, 23, 42, 0.14);
    line-height: 28px;
    font-size: 15.5px;
    color: ${inkHex};
    overflow-wrap: break-word;
  }
  h1, .doc-title { font-size: 21px; text-align: center; text-decoration: underline; margin: 4px 0 6px 0; }
  h2 { font-size: 17.5px; margin: 14px 0 4px 0; text-decoration: underline; }
  h3 { font-size: 16px; margin: 10px 0 4px 0; }
  .doc-meta { text-align: center; font-size: 13px; color: #475569; margin-bottom: 14px; }
  p, ul, ol { margin: 6px 0; }
  ul, ol { padding-left: 20px; }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 10px 0;
    background: rgba(255,255,255,0.65);
    line-height: 1.4;
    font-size: 13.5px;
  }
  th, td { border: 1px solid ${inkHex}; padding: 6px 8px; text-align: left; }
  th { background: rgba(219, 234, 254, 0.65); font-weight: 700; }
  pre {
    background: rgba(248, 250, 252, 0.9);
    border-left: 3px solid #60A5FA;
    padding: 8px 12px;
    line-height: 1.45;
    font-family: ui-monospace, Menlo, monospace;
    font-size: 13px;
    overflow-x: auto;
  }
  .boxed-result {
    border: 1.5px solid ${inkHex};
    background: rgba(254, 249, 195, 0.65);
    padding: 6px 10px;
    border-radius: 4px;
    font-weight: 700;
    margin: 10px 0;
  }
</style>
</head>
<body>
  <div class="page">
    ${bodyHtml}
  </div>
</body>
</html>`;
}
