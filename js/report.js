// The feedback report (answers of 2026-12-01): the session's review as a PDF, titled "yy/mm/dd hh:mm Mock Feedback"
// (when the session ended). A file name can't hold "/" or ":", so the file is "yy-mm-dd hh-mm Mock Feedback.pdf".
// The PDF is written here (no library: the app runs offline from a file): A4 pages of Helvetica text, wrapped,
// taken from the review as it's shown, so the two never disagree.

const PDF_PAGE = { w: 595, h: 842, margin: 50 };

function reportStamp(d) {
  const p = (x) => String(x).padStart(2, '0');
  return { yy: p(d.getFullYear() % 100), mm: p(d.getMonth() + 1), dd: p(d.getDate()), hh: p(d.getHours()), mi: p(d.getMinutes()) };
}
function reportTitle(d) { const s = reportStamp(d); return `${s.yy}/${s.mm}/${s.dd} ${s.hh}:${s.mi} Mock Feedback`; }
function reportFileName(d) { const s = reportStamp(d); return `${s.yy}-${s.mm}-${s.dd} ${s.hh}-${s.mi} Mock Feedback.pdf`; }

// The review as blocks of text: [{text, style: 'score' | 'h' | 'p' | 'note' | 'parts'}].
function reviewBlocks(el) {
  const out = [];
  const text = (n) => n.textContent.replace(/\s+/g, ' ').trim();
  const BLOCK = ['DIV', 'P', 'H3', 'H4', 'TABLE'];
  const isBlock = (n) => n.nodeType === 1 && BLOCK.includes(n.tagName);
  const walk = (n) => {
    if (n.nodeType !== 1) return;
    const c = n.classList;
    if (c.contains('sr-score')) out.push({ text: `Score: ${text(n)}`, style: 'score' });
    else if (n.tagName === 'H4' || n.tagName === 'H3') out.push({ text: text(n), style: 'h' });
    else if (c.contains('sr-note')) out.push({ text: text(n), style: 'note' });
    else if (c.contains('sr-parts')) out.push({ text: text(n), style: 'parts' });
    else if (![...n.childNodes].some(isBlock)) { if (text(n)) out.push({ text: text(n), style: 'p' }); }
    else { // mixed: runs of inline text are lines of their own, blocks are walked
      let run = '';
      const flush = () => { const t = run.replace(/\s+/g, ' ').trim(); if (t) out.push({ text: t, style: 'p' }); run = ''; };
      n.childNodes.forEach(ch => { if (isBlock(ch)) { flush(); walk(ch); } else run += ch.textContent; });
      flush();
    }
  };
  [...el.children].forEach(walk);
  return out;
}

// Helvetica's character set (WinAnsi): what the review uses outside it is spelt out.
const PDF_SUBS = { '✓': '[right]', '✗': '[wrong]', '−': '-', '≥': '>=', '≤': '<=', '√': 'sqrt ', '→': '->', '←': '<-', '…': '...' };
const PDF_WINANSI = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97 };
function pdfBytes(s) {
  s = [...s].map(ch => PDF_SUBS[ch] !== undefined ? PDF_SUBS[ch] : ch).join('');
  const out = [];
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (PDF_WINANSI[ch]) out.push(PDF_WINANSI[ch]);
    else if (c < 256) out.push(c);
    else out.push(63); // '?'
  }
  return out;
}
const pdfEscape = (bytes) => bytes.map(b => b === 40 || b === 41 || b === 92 ? [92, b] : [b]).flat();

// Word-wraps to the page width, measured with the browser's Helvetica (close enough to the PDF's).
function wrapText(text, font, size, width) {
  const ctx = (wrapText.c = wrapText.c || document.createElement('canvas').getContext('2d'));
  ctx.font = `${font === 'F2' ? 'bold ' : ''}${size}px Helvetica, Arial, sans-serif`;
  const lines = [];
  let line = '';
  text.split(' ').forEach(w => {
    const next = line ? `${line} ${w}` : w;
    if (ctx.measureText(next).width > width && line) { lines.push(line); line = w; } else line = next;
  });
  if (line) lines.push(line);
  return lines;
}

// The PDF itself, as bytes: a title, a subtitle, then the blocks.
function buildPdf(title, subtitle, blocks) {
  const { w, h, margin } = PDF_PAGE, width = w - 2 * margin;
  const STY = { title: ['F2', 18, 26], sub: ['F1', 10, 18], score: ['F2', 14, 22], h: ['F2', 12, 20], p: ['F1', 10, 14], note: ['F1', 10, 14], parts: ['F1', 10, 14] };
  const pages = [];
  let ops = [], y = h - margin;
  const newPage = () => { pages.push(ops); ops = []; y = h - margin; };
  const put = (text, style, indent) => {
    const [font, size, lead] = STY[style];
    if (style === 'h' || style === 'score') y -= 6; // a little space before a heading
    wrapText(text, font, size, width - indent).forEach(l => {
      if (y - lead < margin) newPage();
      y -= lead;
      ops.push({ font, size, x: margin + indent, y, bytes: pdfEscape(pdfBytes(l)) });
    });
  };
  put(title, 'title', 0);
  put(subtitle, 'sub', 0);
  blocks.forEach(b => put(b.text, b.style, b.style === 'note' ? 14 : b.style === 'parts' ? 6 : 0));
  pages.push(ops);

  // objects: 1 catalog, 2 pages, 3-4 fonts, then a page and its content per page
  const enc = (s) => [...s].map(c => c.charCodeAt(0));
  const objs = [];
  const n = pages.length, pageIds = pages.map((_, i) => 5 + 2 * i);
  objs[1] = enc('<< /Type /Catalog /Pages 2 0 R >>');
  objs[2] = enc(`<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${n} >>`);
  objs[3] = enc('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objs[4] = enc('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  pages.forEach((p, i) => {
    const content = [];
    p.forEach(o => { content.push(...enc(`BT /${o.font} ${o.size} Tf ${o.x} ${o.y.toFixed(1)} Td (`), ...o.bytes, ...enc(') Tj ET\n')); });
    content.push(...enc(`BT /F1 8 Tf ${w - margin - 40} ${margin / 2} Td (${i + 1} / ${n}) Tj ET\n`));
    objs[pageIds[i]] = enc(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageIds[i] + 1} 0 R >>`);
    objs[pageIds[i] + 1] = enc(`<< /Length ${content.length} >>\nstream\n`).concat(content, enc('\nendstream'));
  });
  const bytes = enc('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const offsets = [];
  for (let id = 1; id < objs.length; id++) {
    offsets[id] = bytes.length;
    bytes.push(...enc(`${id} 0 obj\n`), ...objs[id], ...enc('\nendobj\n'));
  }
  const xref = bytes.length;
  bytes.push(...enc(`xref\n0 ${objs.length}\n0000000000 65535 f \n`));
  for (let id = 1; id < objs.length; id++) bytes.push(...enc(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`));
  bytes.push(...enc(`trailer\n<< /Size ${objs.length} /Root 1 0 R /Info << /Title (`), ...pdfEscape(pdfBytes(title)), ...enc(`) >> >>\nstartxref\n${xref}\n%%EOF\n`));
  return new Uint8Array(bytes);
}

// The report for the session just reviewed: {title, fileName, bytes}.
function buildFeedbackReport() {
  const d = new Date(APP.script.endedAt || Date.now());
  const cfg = APP.config;
  const subtitle = `Session ${sessionLabel()} · ${APP.script.mode === 'edge' ? 'Edge' : 'Arbitrage'} mode · `
    + `${isFutureMode() ? 'future' : 'stock'} · ${totalSteps()} steps${cfg.mode === 'timed' ? ', timed' : ', step by step'}`;
  const title = reportTitle(d);
  return { title, fileName: reportFileName(d), bytes: buildPdf(title, subtitle, reviewBlocks(document.getElementById('simFinalStats'))) };
}

function downloadFeedbackReport() {
  const r = buildFeedbackReport();
  const url = URL.createObjectURL(new Blob([r.bytes], { type: 'application/pdf' }));
  const a = document.createElement('a');
  a.href = url; a.download = r.fileName;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return r;
}
