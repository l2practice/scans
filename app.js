/* DocConverter – chuyển tài liệu sang Markdown/Word/... + OCR tiếng Việt. Chạy 100% client-side. */
'use strict';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('libs/pdf.worker.min.js', location.href).href;

const $ = (s, r = document) => r.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v; else if (k.startsWith('on')) n[k] = v; else n.setAttribute(k, v);
  }
  kids.flat().forEach(c => n.append(c));
  return n;
};
const SVGNS = 'http://www.w3.org/2000/svg';
const ic = n => { const s = document.createElementNS(SVGNS, 'svg'); s.setAttribute('class', 'ic'); s.setAttribute('aria-hidden', 'true'); const u = document.createElementNS(SVGNS, 'use'); u.setAttribute('href', '#i-' + n); s.append(u); return s; };
const ib = (n, t) => [ic(n), t];
const setBtn = (b, n, t) => b.replaceChildren(ic(n), t);
const baseName = n => n.replace(/\.[^.]+$/, '');
const extOf = n => (n.match(/\.([^.]+)$/) || [, ''])[1].toLowerCase();
const fmtSize = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ================= Markdown helpers ================= */
const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*' });
td.use(turndownPluginGfm.gfm);
td.remove(['script', 'style', 'noscript']);

function htmlToMd(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,noscript,template').forEach(n => n.remove());
  return td.turndown(doc.body).replace(/\n{3,}/g, '\n\n').trim();
}
const mdCell = s => String(s ?? '').replace(/\r?\n/g, '<br>').replace(/\|/g, '\\|').trim();
function rowsToMd(rows) {
  rows = rows.map(r => r.slice());
  while (rows.length && rows[rows.length - 1].every(c => String(c ?? '').trim() === '')) rows.pop();
  if (!rows.length) return '';
  const w = Math.max(...rows.map(r => r.length));
  rows = rows.map(r => Array.from({ length: w }, (_, i) => mdCell(r[i])));
  const line = r => '| ' + r.join(' | ') + ' |';
  return [line(rows[0]), line(rows[0].map(() => '---')), ...rows.slice(1).map(line)].join('\n');
}
async function readText(file) {
  const buf = await file.arrayBuffer();
  for (const enc of ['utf-8', 'windows-1258', 'windows-1252']) {
    try { return new TextDecoder(enc, { fatal: true }).decode(buf); } catch { /* next */ }
  }
  return new TextDecoder('utf-8').decode(buf);
}

/* ================= OCR ================= */
const ocr = { worker: null, lang: null, onProgress: null };
async function getWorker(lang) {
  if (ocr.worker && ocr.lang === lang) return ocr.worker;
  if (ocr.worker) { await ocr.worker.terminate(); ocr.worker = null; }
  const abs = p => new URL(p, location.href).href;
  ocr.worker = await Tesseract.createWorker(lang, 1, {
    workerPath: abs('libs/tess/worker.min.js'),
    corePath: abs('libs/tess/'),
    langPath: abs('libs/tess/lang/'),
    gzip: true,
    logger: m => { if (m.status === 'recognizing text' && ocr.onProgress) ocr.onProgress(m.progress); },
  });
  ocr.lang = lang;
  return ocr.worker;
}

/* Gom pixel màu thành mảng (ô lưới 6px, nối khe hở nhỏ); chỉ làm trắng mảng cao >= ~4% cạnh ngắn và tỉ lệ rộng/cao <= 4 (con dấu tròn/vuông, chữ ký).
   Dòng chữ màu (rất dẹt) hoặc chữ nhỏ không bị xoá nữa – trước đây mọi pixel đỏ/cam đều bị xoá nên chữ đỏ, link cam bị đọc thành rác. */
function eraseInkBlobs(col, g, w, h) {
  const C = 6, gw = Math.ceil(w / C), gh = Math.ceil(h / C), cnt = new Uint16Array(gw * gh);
  for (let y = 0; y < h; y++) { const row = ((y / C) | 0) * gw; for (let x = 0; x < w; x++) if (col[y * w + x]) cnt[row + ((x / C) | 0)]++; }
  const on = new Uint8Array(gw * gh); for (let i = 0; i < on.length; i++) on[i] = cnt[i] >= C * C * 0.12 ? 1 : 0;
  const lab = new Int32Array(gw * gh), big = [0], minH = Math.max(70, Math.round(0.04 * Math.min(w, h))); let n = 0;
  for (let s0 = 0; s0 < on.length; s0++) {
    if (!on[s0] || lab[s0]) continue;
    n++; const st = [s0]; lab[s0] = n; let x0 = gw, x1 = 0, y0 = gh, y1 = 0;
    while (st.length) {
      const c = st.pop(), cx = c % gw, cy = (c / gw) | 0;
      if (cx < x0) x0 = cx; if (cx > x1) x1 = cx; if (cy < y0) y0 = cy; if (cy > y1) y1 = cy;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -2; dx <= 2; dx++) {
        const nx = cx + dx, ny = cy + dy; if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const k = ny * gw + nx; if (on[k] && !lab[k]) { lab[k] = n; st.push(k); }
      }
    }
    const bw = (x1 - x0 + 1) * C, bh = (y1 - y0 + 1) * C; big[n] = bh >= minH && bw / bh <= 4 ? 1 : 0;
  }
  if (!big.some(Boolean)) return;
  for (let y = 0; y < h; y++) { const row = ((y / C) | 0) * gw; for (let x = 0; x < w; x++) if (col[y * w + x] && big[lab[row + ((x / C) | 0)]]) g[y * w + x] = 255; }
}

/* Khử bóng (ngưỡng thích nghi) + loại dấu đỏ để OCR công văn chụp bằng điện thoại tốt hơn */
function preprocess(cv, cleanInk) {
  const w = cv.width, h = cv.height, ctx = cv.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, w, h), d = img.data;
  const g = new Uint8ClampedArray(w * h), col = new Uint8Array(w * h); let any = 0;
  for (let i = 0, p = 0; i < g.length; i++, p += 4) {
    const r = d[p], gg = d[p + 1], b = d[p + 2];
    if ((r > 150 && gg < 120 && b < 120) || (cleanInk && b > 90 && b - Math.max(r, gg) > 40)) { col[i] = 1; any = 1; } // pixel đỏ (và mực xanh chữ ký nếu bật lọc)
    g[i] = 0.299 * r + 0.587 * gg + 0.114 * b;
  }
  if (any) eraseInkBlobs(col, g, w, h); // chỉ xoá mảng màu LỚN và gần vuông (con dấu, chữ ký); chữ đỏ/xanh/cam bình thường (link, cảnh báo, tiêu đề) được giữ
  const W = w + 1, S = new Uint32Array(W * (h + 1));
  for (let y = 1; y <= h; y++) {
    let row = 0;
    for (let x = 1; x <= w; x++) { row += g[(y - 1) * w + x - 1]; S[y * W + x] = S[(y - 1) * W + x] + row; }
  }
  const r = Math.max(12, Math.round(Math.min(w, h) / 24));
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const sum = S[y1 * W + x1] - S[y0 * W + x1] - S[y1 * W + x0] + S[y0 * W + x0];
      const mean = sum / ((x1 - x0) * (y1 - y0));
      const v = g[y * w + x] < mean * 0.86 ? 0 : 255;
      const p = (y * w + x) * 4; d[p] = d[p + 1] = d[p + 2] = v; d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}


/* ===== Bộ dựng bố cục dùng chung cho OCR và PDF chữ =====
   Đầu vào: các dòng {y0,y1,segs:[{t,x0,x1,b,i,sz}],first}. Đầu ra: Markdown, có chèn HTML tối thiểu
   (<p align>, <table data-plain>, <b>, <i>) để bảo toàn căn lề, cột, thụt đầu dòng khi xuất Word. */
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const isUpper = t => { const l = t.replace(/[^\p{L}]/gu, ''); return l.length >= 3 && l === l.toUpperCase() && l !== l.toLowerCase(); };
const median = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

function mergeRows(lines) {
  const medH = median(lines.map(l => l.y1 - l.y0)) || 12;
  lines = [...lines].sort((a, b) => (a.y0 + a.y1) - (b.y0 + b.y1));
  const rows = [];
  for (const l of lines) {
    const cy = (l.y0 + l.y1) / 2, r = rows[rows.length - 1];
    if (r && Math.abs(cy - r.cy) < medH * 0.5) {
      r.segs.push(...l.segs); r.y0 = Math.min(r.y0, l.y0); r.y1 = Math.max(r.y1, l.y1); r.cy = (r.y0 + r.y1) / 2;
    } else rows.push({ ...l, segs: [...l.segs], cy });
  }
  rows.forEach(r => r.segs.sort((a, b) => a.x0 - b.x0));
  return rows;
}

function layoutToMd(lines, W, o) {
  // hình (từ PDF): gom các hình nằm ngang hàng thành một hàng; chèn vào dòng theo vị trí dọc
  const imgs = lines.filter(l => l.img).sort((a, b) => a.y0 - b.y0 || a.img.x0 - b.img.x0), imgRows = [];
  for (const im of imgs) { const r = imgRows[imgRows.length - 1]; if (r && Math.min(r.y1, im.y1) - Math.max(r.y0, im.y0) > 0.5 * Math.min(r.y1 - r.y0, im.y1 - im.y0)) { r.imgs.push(im.img); r.y0 = Math.min(r.y0, im.y0); r.y1 = Math.max(r.y1, im.y1); } else imgRows.push({ y0: im.y0, y1: im.y1, imgs: [im.img] }); }
  const raws = lines.filter(l => l.raw);
  lines = lines.filter(l => l.segs && l.segs.length);
  if (!lines.length && !imgRows.length && !raws.length) return '';
  const medH = median(lines.map(l => l.y1 - l.y0)) || 12;
  const x0s = [], x1s = [];
  lines.forEach(l => l.segs.forEach(s => { x0s.push(s.x0); x1s.push(s.x1); }));
  x0s.sort((a, b) => a - b); x1s.sort((a, b) => a - b);
  // lề = cụm giá trị bị LẶP LẠI ở rìa (văn bản căn đều tạo ra cột lề phải thẳng); không có thì dùng phân vị 10%/90%
  const edge = (xs, hi) => {
    if (!xs.length) return hi ? (W || 600) : 0;
    const tol = Math.max(3, medH * 0.3), cl = [];
    for (const x of xs) { const c = cl[cl.length - 1]; if (c && x - c.max <= tol) { c.max = x; c.n++; c.sum += x; } else cl.push({ max: x, n: 1, sum: x }); }
    const ok = cl.filter(c => c.n >= Math.max(2, Math.round(xs.length * 0.05)));
    if (ok.length) { const c = hi ? ok[ok.length - 1] : ok[0]; return c.sum / c.n; }
    return xs[Math.floor(xs.length * (hi ? 0.9 : 0.1))];
  };
  const pct = (xs, q, d) => xs.length ? xs[Math.floor(xs.length * q)] : d;
  const L = o.pt ? edge(x0s, false) : pct(x0s, 0.1, 0), R = o.pt ? edge(x1s, true) : pct(x1s, 0.9, W || 600), CW = Math.max(R - L, 1); // PDF chữ: lề theo cụm lặp; ảnh quét: phân vị (nhiễu hơn)
  const tblMid = t => {
    const m = t.rows.filter(r => r.length === 2 && r[0].x0 !== null && r[1].x0 !== null).map(r => (r[0].x1 + r[1].x0) / 2);
    return m.length ? m.reduce((a, b) => a + b) / m.length : null;
  };

  // 1) chia dòng thành khối: dòng đơn / hàng của bảng (nhiều cột đứng cạnh nhau)
  const blocks = []; let prev = null;
  for (const ln of [...lines, ...raws.map(r => ({ ...r, segs: [], isRaw: true })), ...imgRows.map(r => ({ ...r, segs: [], isImg: true }))].sort((a, b) => a.y0 - b.y0)) {
    if (ln.isImg) { blocks.push({ type: 'img', imgs: ln.imgs }); prev = ln; continue; }
    if (ln.isRaw) { blocks.push({ type: 'raw', md: ln.raw }); prev = ln; continue; }
    const gap = prev ? ln.y0 - prev.y1 : 1e9; prev = ln;
    let segs = ln.segs; const last = blocks[blocks.length - 1];
    if (!o.rich && segs.length > 1) segs = [{ ...segs[0], t: segs.map(s => s.t).join('  '), x1: segs[segs.length - 1].x1 }];
    if (segs.length >= 2) {
      const sameCols = last && last.type === 'table' && last.cols === segs.length && last.rows[last.rows.length - 1].every((q, i) => q.x0 === null || Math.abs(q.x0 - segs[i].x0) < CW * 0.08);
      if (last && last.type === 'table' && last.cols === segs.length && (gap < medH * 1.2 || ((o.pt || o.grid) && sameCols && gap < medH * 2.4))) { last.rows.push(segs); last.y1 = ln.y1; } // PDF: hàng bảng có đệm rộng vẫn là một bảng nếu các cột thẳng hàng
      else blocks.push({ type: 'table', cols: segs.length, rows: [segs], y0: ln.y0, y1: ln.y1 });
      continue;
    }
    const s = segs[0];
    if (last && last.type === 'table' && last.cols === 2 && gap < medH * 0.8) {
      const mid = tblMid(last);
      if (mid !== null) {
        if (s.x1 <= mid + CW * 0.02) { last.rows.push([s, { t: '', x0: null }]); last.y1 = ln.y1; continue; }
        if (s.x0 >= mid - CW * 0.02) { last.rows.push([{ t: '', x0: null }, s]); last.y1 = ln.y1; continue; }
      }
    }
    blocks.push({ type: 'line', s, gap, first: ln.first });
  }

  // các đoạn (runs) cùng kiểu liền nhau gộp thành một cặp thẻ; khoảng trắng đứng NGOÀI thẻ
  const runsOf = s => {
    const rs = s.runs && s.runs.length ? s.runs : [{ t: s.t, b: s.b, i: s.i }], out = [];
    for (const r of rs) { const k = out[out.length - 1]; if (k && k.b === !!r.b && k.i === !!r.i && k.c === (r.c || '') && k.m === !!r.m) k.t += r.t; else out.push({ t: r.t, b: !!r.b, i: !!r.i, c: r.c || '', m: !!r.m }); }
    return out;
  };
  const fmt = (s, fo = {}) => {
    if (o.rich && o.boldCaps && isUpper(s.t) && s.t.length < 90 && !fo.noBold) return `<b>${esc(s.t)}</b>`;
    return runsOf(s).map(r => {
      const lead = r.t.match(/^\s*/)[0], trail = r.t.match(/\s*$/)[0], core = r.t.trim(); if (!core) return r.t;
      const bold = r.b && !fo.noBold;
      if (o.rich) {
        let t = esc(core);
        if (r.c) t = `<span data-c="${r.c}">${t}</span>`;
        if (r.m) t = `<span data-f="m">${t}</span>`;
        return lead + (bold && r.i ? `<b><i>${t}</i></b>` : bold ? `<b>${t}</b>` : r.i ? `<i>${t}</i>` : t) + trail;
      }
      return lead + (bold && r.i ? `***${core}***` : bold ? `**${core}**` : r.i ? `*${core}*` : core) + trail;
    }).join('');
  };
  // PDF: các hàng bảng không đường kẻ có số ô khác nhau (ô trống) bị tách thành nhiều bảng → gộp lại và chia cột theo KHOẢNG TRỐNG mà không dòng nào cắt qua
  // (cách của sniplite: ranh giới cột là dải dọc không có chữ ở ít nhất hai hàng, hai bên đều có chữ)
  const gridCuts = rows => {
    const segs = rows.flatMap(r => r.filter(q => q.x0 !== null && q.t)).sort((a, b) => a.x0 - b.x0); if (segs.length < 4) return null;
    const iv = []; for (const q of segs) { const l = iv[iv.length - 1]; if (l && q.x0 <= l.e + medH * 0.45) l.e = Math.max(l.e, q.x1); else iv.push({ s: q.x0, e: q.x1 }); }
    if (iv.length < 3) return null;
    const hit = (r, v) => r.some(q => q.x0 !== null && q.t && q.x1 >= v.s - 1 && q.x0 <= v.e + 1);
    // hai khoảng liền kề KHÔNG bao giờ cùng xuất hiện trong một hàng (tiêu đề căn giữa và số căn phải của cùng một cột) → gộp thành một cột; ranh giới thật = có ≥2 hàng mà cả hai bên đều có chữ
    for (;;) { let bk = -1, bv = 2; for (let k = 0; k + 1 < iv.length; k++) { const c = rows.filter(r => hit(r, iv[k]) && hit(r, iv[k + 1])).length; if (c < bv) { bv = c; bk = k; } } if (bk < 0) break; iv.splice(bk, 2, { s: iv[bk].s, e: iv[bk + 1].e }); } // gộp cặp ít cùng hàng nhất trước (tiêu đề thuộc cột có SỐ ở gần nó nhất theo hàng)
    const cuts = []; for (let k = 0; k + 1 < iv.length; k++) cuts.push((iv[k].e + iv[k + 1].s) / 2);
    return cuts.length >= 2 ? cuts : null;
  };
  if (o.pt || o.grid) {
    for (let i = 0; i + 1 < blocks.length;) {
      const a = blocks[i], b = blocks[i + 1];
      if (a.type === 'table' && b.type === 'table' && b.y0 - a.y1 < medH * 2.4) {
        const rows = [...a.rows, ...b.rows], cuts = gridCuts(rows);
        if (cuts) { blocks.splice(i, 2, { type: 'table', cols: cuts.length + 1, rows, y0: a.y0, y1: b.y1, cuts }); continue; }
      }
      i++;
    }
    blocks.forEach(b => { if (b.type === 'table' && !b.cuts && b.rows.length >= 2) { const c = gridCuts(b.rows); if (c && c.length + 1 !== b.cols) { b.cuts = c; b.cols = c.length + 1; } } });
  }
  const emitGrid = t => {
    const cuts = t.cuts, nc = cuts.length + 1, colOf = q => { const cx = (q.x0 + q.x1) / 2; let j = 0; while (j < cuts.length && cx > cuts[j]) j++; return j; };
    const bounds = [Math.min(...t.rows.flat().filter(q => q.x0 !== null).map(q => q.x0)), ...cuts, Math.max(...t.rows.flat().filter(q => q.x0 !== null).map(q => q.x1))];
    const grid = t.rows.map(r => { const cell = Array.from({ length: nc }, () => []); r.forEach(q => { if (q.x0 !== null && q.t) cell[colOf(q)].push(q); }); return cell; });
    const al = Array.from({ length: nc }, (_, j) => { const xs = (grid.length >= 3 ? grid.slice(1) : grid).flatMap(r => r[j]); if (xs.length < 2) return 'left'; const sd = a => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length); }, sl = sd(xs.map(q => q.x0)), sr = sd(xs.map(q => q.x1)), sc = sd(xs.map(q => (q.x0 + q.x1) / 2)); return sl <= sr && sl <= sc ? 'left' : sr <= sc ? 'right' : 'center'; });
    const widths = bounds.slice(1).map((b2, j) => Math.max(5, Math.round((b2 - bounds[j]) / Math.max(1, bounds[nc] - bounds[0]) * 100)));
    const trs = grid.map(r => '<tr>' + r.map((cs, j) => `<td align="${al[j]}">${cs.map(fmt).join(' ')}</td>`).join('') + '</tr>').join('');
    return `<table data-plain="1" data-widths="${widths.join(',')}"><tbody>${trs}</tbody></table>`;
  };
  const emitTable = t => {
    if (t.cuts) return emitGrid(t);
    const mid = t.cols === 2 ? tblMid(t) : null;
    const bounds = mid !== null ? [L, mid, R] : Array.from({ length: t.cols + 1 }, (_, i) => L + CW * i / t.cols);
    const widths = bounds.slice(1).map((b, i) => Math.max(8, Math.round((b - bounds[i]) / CW * 100)));
    const rows = t.rows.map(r => '<tr>' + r.map((s, i) => {
      const lo = bounds[i], hi = bounds[i + 1], w = hi - lo; let al = 'left';
      if (s.x0 !== null && s.t) {
        const gl = s.x0 - lo, gr = hi - s.x1;
        if (Math.abs(gl - gr) < w * 0.12 && gl > w * 0.05) al = 'center'; else if (gl > gr * 2 + w * 0.05) al = 'right';
      }
      return `<td align="${al}">${s.t ? fmt(s) : ''}</td>`;
    }).join('') + '</tr>').join('');
    return `<table data-plain="1" data-widths="${widths.join(',')}"><tbody>${rows}</tbody></table>`;
  };
  const emitPara = p => {
    if (p.head) {
      if (!o.rich) return '#'.repeat(p.head) + ' ' + p.lines.map(l => l.t).join(' ');
      const hasFmt = p.lines.some(l => l.runs && l.runs.some(r => r.c || r.m));
      if (!o.pt && !hasFmt && p.align === 'left') return '#'.repeat(p.head) + ' ' + p.lines.map(l => l.t).join(' ');
      const sz = o.pt ? Math.round(median(p.lines.map(l => l.sz || 0).filter(Boolean)) * 2) / 2 : 0;
      return `<h${p.head}${p.align !== 'left' ? ` align="${p.align}"` : ''}${sz ? ` data-sz="${sz}"` : ''}>${p.lines.map(l => fmt(l, { noBold: true })).join(' ')}</h${p.head}>`;
    }
    let align = p.align;
    if (align === 'left' && p.lines.length >= 2) {
      const nl = p.lines.slice(0, -1);
      if (nl.filter(l => l.x1 >= R - CW * 0.04).length / nl.length >= 0.6) align = 'justify';
    }
    const brk = align === 'center' || o.keepBr;
    let text;
    if (brk) text = p.lines.map(fmt).join(o.rich ? '<br>' : '  \n');
    else text = p.lines.map(fmt).reduce((a, b) => /\p{Ll}-$/u.test(a) && /^\p{Ll}/u.test(b) ? a.slice(0, -1) + b : a + ' ' + b);
    const boldAny = p.lines.some(l => l.b || (l.runs && l.runs.some(r => r.b)));
    const psz = o.pt && o.body ? (() => { const v = median(p.lines.map(l => l.sz || 0).filter(Boolean)); return v && (v / o.body > 1.12 || v / o.body < 0.88) ? Math.round(v * 2) / 2 : 0; })() : 0;
    if (o.rich && (align !== 'left' || p.indent || p.bullet || boldAny || psz || /<b>|<i>|<span/.test(text) || brk && p.lines.length > 1)) {
      return `<p${align !== 'left' ? ` align="${align}"` : ''}${p.indent ? ' data-indent="1"' : ''}${psz ? ` data-sz="${psz}"` : ''}>${text}</p>`;
    }
    return text;
  };

  // 2) gộp dòng thành đoạn, nhận diện căn lề / thụt đầu dòng / tiêu đề
  const gaps = blocks.filter(b => b.type === 'line' && b.gap < 1e8 && b.gap >= 0).map(b => b.gap).sort((a, b) => a - b);
  const baseGap = gaps.length >= 4 ? Math.max(medH * 0.1, gaps[Math.floor(gaps.length * 0.4)]) : medH * 0.25, joinGap = Math.max(medH * 0.35, baseGap * 1.4); // khoảng cách dòng trong một đoạn (đo ngay trên trang) so với khoảng ngắt đoạn
  const out = []; let para = null;
  const flush = () => { if (para) { out.push(emitPara(para)); para = null; } };
  const bulletRe = /^([-–•●▪+*]|\d{1,2}[.)]|[a-zđ][.)])\s/i;
  const imgTag = (im, f) => `<img data-img="${im.id}" data-w="${Math.min(1, f).toFixed(3)}" alt="Hình">`;
  const emitImgs = b => {
    if (b.imgs.length === 1) {
      const im = b.imgs[0], cx = (im.x0 + im.x1) / 2, ctr = (L + R) / 2; let al = 'left';
      if (Math.abs(cx - ctr) < CW * 0.07) al = 'center'; else if (R - im.x1 < CW * 0.04 && im.x0 - L > CW * 0.3) al = 'right';
      return `<p${al !== 'left' ? ` align="${al}"` : ''}>${imgTag(im, (im.x1 - im.x0) / CW)}</p>`;
    }
    const x0 = Math.min(...b.imgs.map(i => i.x0)), x1 = Math.max(...b.imgs.map(i => i.x1)), tot = Math.max(x1 - x0, 1);
    return `<table data-plain="1" data-widths="${b.imgs.map(i => Math.max(8, Math.round((i.x1 - i.x0) / tot * 100))).join(',')}"><tbody><tr>${b.imgs.map(i => `<td align="center">${imgTag(i, 0.97)}</td>`).join('')}</tr></tbody></table>`;
  };
  for (const b of blocks) {
    if (b.type === 'img') { flush(); out.push(emitImgs(b)); continue; }
    if (b.type === 'raw') { flush(); out.push(b.md); continue; }
    if (b.type === 'table') { flush(); out.push(emitTable(b)); continue; }
    const s = b.s, gl = s.x0 - L, gr = R - s.x1;
    let align = 'left';
    if (Math.abs(gl - gr) < CW * 0.06 && gl > CW * 0.08) align = 'center';
    else if (gr < CW * 0.03 && gl > CW * 0.35) align = 'right';
    const indent = align === 'left' && gl > CW * 0.025 && gl < CW * 0.25;
    const bullet = bulletRe.test(s.t);
    let head = 0;
    if (o.body && s.sz && (align === 'left' || (o.pt && align === 'center'))) { const r = s.sz / o.body, allB = s.runs && s.runs.length && s.runs.reduce((a, x) => a + (x.b ? x.t.length : 0), 0) >= s.t.length * 0.75; if ((r >= 1.3 || (r >= 1.1 && allB && s.t.length < 90)) && s.t.length < 140) head = r >= 1.8 ? 1 : r >= 1.45 ? 2 : 3; }
    const pl = para && para.lines[para.lines.length - 1];
    let join = false;
    if (para && head && para.head === head && b.gap < medH * 0.6) join = true;
    else if (para && !head && !para.head && !bullet && !b.first && para.align === align && b.gap < joinGap) {
      if (align === 'center') join = !(pl.sz && s.sz && (s.sz / pl.sz > 1.2 || s.sz / pl.sz < 0.83)) && !(pl.runs && s.runs && pl.runs.every(r => r.b) !== s.runs.every(r => r.b));
      else if (align === 'left' && !indent) join = pl.x1 >= R - CW * 0.25;
    }
    if (join) para.lines.push(s); else { flush(); para = { lines: [s], align, indent, bullet, head }; }
  }
  flush();
  return out.join('\n\n');
}

/* Dòng từ Tesseract → cấu trúc chung (tách cột theo khoảng trống lớn giữa các từ) */
/* Dòng chữ rất to (tiêu đề) Tesseract đọc kém dấu (ĐỀ CƯƠNG → DE CUONG): cắt dòng từ ảnh xám gốc, thu nhỏ về cao ~34px rồi đọc lại ở chế độ 1 dòng;
   chỉ nhận khi nhiều chữ có dấu hơn / ít âm tiết lạ hơn. */
async function rereadBigLines(worker, paras, src) {
  const lines = paras.flatMap(p => p.lines || []).filter(l => l.words && l.words.length);
  if (lines.length < 3) return 0;
  const hs = lines.map(l => l.bbox.y1 - l.bbox.y0), body = median(hs), big = lines.filter(l => { const h = l.bbox.y1 - l.bbox.y0; return h >= 40 && h >= body * 1.3 && h <= 220; }).slice(0, 12);
  const sus = lines.filter(l => !big.includes(l) && l.words.length >= 2 && lineBad((l.text || '').trim()) >= 1 && l.bbox.y1 - l.bbox.y0 >= 10).slice(0, 40); // dòng có chữ nghi sai (từ điển âm tiết): đọc lại ở cỡ chuẩn
  if (!big.length && !sus.length) return 0;
  let n = 0; const marks = t => (t.match(/[̀-ͯđĐƠơƯư]|[ăâêôơưđĂÂÊÔƠƯĐ]/g) || []).length + (t.normalize('NFD').match(/[̀-ͯ]/g) || []).length;
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '7' });
    for (const l of [...big, ...sus]) {
      const isBig = big.includes(l), bb = l.bbox, lh = bb.y1 - bb.y0, pad = Math.round(lh * 0.3), x0 = Math.max(0, bb.x0 - pad), y0 = Math.max(0, bb.y0 - pad), x1 = Math.min(src.width, bb.x1 + pad), y1 = Math.min(src.height, bb.y1 + pad);
      const k = Math.min(4, Math.max(0.3, (isBig ? 34 : 40) / lh)), cw = Math.round((x1 - x0) * k), ch = Math.round((y1 - y0) * k); if (cw < 20 || ch < 12) continue;
      const cv = el('canvas'); cv.width = cw; cv.height = ch; const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cw, ch); g.imageSmoothingQuality = 'high'; g.drawImage(src, x0, y0, x1 - x0, y1 - y0, 0, 0, cw, ch);
      const { data } = await worker.recognize(cv); cv.width = cv.height = 0;
      const ws = ((data.blocks || []).flatMap(b => b.paragraphs || []).flatMap(q => q.lines || [])).flatMap(q => q.words || []).filter(w => w.text && w.text.trim());
      if (!ws.length) continue;
      const text = ws.map(w => w.text.trim()).join(' '), old = (l.text || '').trim(), lt = t => t.replace(/[^\p{L}\p{N}]/gu, '').length;
      if (lt(text) < lt(old) * 0.8) continue;
      const better = isBig ? (marks(text) > marks(old) || lineBad(text) < lineBad(old) || data.confidence > l.confidence + 6) : (lineBad(text) < lineBad(old) && lt(text) >= lt(old) * 0.9);
      if (!better) continue;
      l.words = ws.map(w => ({ ...w, bbox: { x0: x0 + w.bbox.x0 / k, y0: y0 + w.bbox.y0 / k, x1: x0 + w.bbox.x1 / k, y1: y0 + w.bbox.y1 / k } }));
      l.text = text + '\n'; l.confidence = data.confidence; n++;
    }
  } catch (e) { console.warn('rereadBigLines:', e.message); }
  finally { await worker.setParameters({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: '' }); }
  return n;
}
function lineBad(t) { return viReady() ? VI.scan(t, { withSuggestion: false }).length + VI.asciiSuspects(t).length : 0; }

/* Dấu đầu dòng (•, ●, -): Tesseract hay đọc thành chữ lạ (s, e, ©) hoặc bỏ mất. Nhận biết bằng hình: vật nhỏ, gọn, nằm trước từ đầu dòng
   (hoặc chính "từ" đầu là một ký tự lẻ). Dòng được đánh dấu l._bullet; ocrLines đặt lại "• " ở đầu dòng. */
function detectBullets(paras, src) {
  const g = src.getContext('2d', { willReadFrequently: true });
  for (const p of paras) for (const l of (p.lines || [])) {
    const ws = (l.words || []).filter(w => w.text && w.text.trim()).sort((a, b) => a.bbox.x0 - b.bbox.x0); if (ws.length < 2) continue;
    const lh = median(ws.map(w => w.bbox.y1 - w.bbox.y0)); if (!(lh >= 10)) continue;
    const f = ws[0], nx = ws[1], ft = f.text.trim(), gap = nx.bbox.x0 - f.bbox.x1, fw = f.bbox.x1 - f.bbox.x0, fh = f.bbox.y1 - f.bbox.y0;
    if (ft.length <= 2 && !/^[-–—*+|¦\[\](){}\\/_=]$/.test(ft) && !/^\d+[.)]?$|^[A-Za-zĐđ][.)]$/.test(ft) && /^[•●○◦▪■□·∙»«©®¢¤°eosSOcC]$/u.test(ft) && fw < lh * 1.1 && fh < lh * 1.3 && gap > lh * 0.35) { l._bullet = true; l.words = l.words.filter(w => w !== f); continue; }
    const rx0 = Math.max(0, Math.floor(f.bbox.x0 - lh * 3.2)), rx1 = Math.floor(f.bbox.x0 - lh * 0.2), ry0 = Math.max(0, Math.floor(l.bbox.y0)), ry1 = Math.min(src.height, Math.ceil(l.bbox.y1)), W = rx1 - rx0, H = ry1 - ry0;
    if (W < lh * 0.5 || H < 6) continue;
    const d = g.getImageData(rx0, ry0, W, H).data; let mn = 255, mx = 0; const gr = new Uint8Array(W * H);
    for (let i = 0, q = 0; i < gr.length; i++, q += 4) { const v = (d[q] * 77 + d[q + 1] * 151 + d[q + 2] * 28) >> 8; gr[i] = v; if (v < mn) mn = v; if (v > mx) mx = v; }
    if (mx - mn < 60) continue;
    const thr = (mn + mx) / 2; let x0 = W, x1 = -1, y0 = H, y1 = -1, cnt = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (gr[y * W + x] < thr) { cnt++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1, cy = (y0 + y1) / 2;
    if (cnt >= lh * lh * 0.02 && cnt <= lh * lh * 0.6 && bw >= lh * 0.12 && bw <= lh * 0.75 && bh >= lh * 0.12 && bh <= lh * 0.75 && cy >= H * 0.3 && cy <= H * 0.9 && cnt >= bw * bh * 0.45 && bw / bh >= 0.5 && bw / bh <= 2.2 && x0 > 0 && y0 > 0 && x1 < W - 1 && y1 < H - 1) l._bullet = true; // vật nhỏ, gần vuông/tròn, không chạm mép vùng (loại đường viền khung, con dấu)
  }
}

/* Nhận diện in đậm / in nghiêng từ HÌNH ẢNH (Tesseract LSTM không báo font): với mỗi từ ≥3 chữ,
   - độ dày nét = 2·diện tích mực / chu vi mực, chuẩn hoá theo chiều cao từ; từ dày hơn hẳn mức trung vị của trang → đậm;
   - độ nghiêng: thử "kéo thẳng" các nét đứng (cắt xiên); nếu cột mực sắc nét hơn rõ rệt khi kéo thẳng → nghiêng. */
function annotateWords(paras, cv) {
  const g = cv.getContext('2d', { willReadFrequently: true }), words = [];
  paras.forEach(p => (p.lines || []).forEach(l => (l.words || []).forEach(w => {
    const t = (w.text || '').trim(), bw = w.bbox.x1 - w.bbox.x0, bh = w.bbox.y1 - w.bbox.y0;
    if (t.replace(/[^\p{L}\p{N}]/gu, '').length >= 3 && bw >= 12 && bh >= 9 && bw * bh < 3e5 && w.confidence >= 55) words.push(w);
  })));
  if (words.length < 8) return;
  for (const w of words) {
    const x0 = Math.max(0, Math.floor(w.bbox.x0)), y0 = Math.max(0, Math.floor(w.bbox.y0)), W = Math.min(cv.width, Math.ceil(w.bbox.x1)) - x0, H = Math.min(cv.height, Math.ceil(w.bbox.y1)) - y0;
    if (W < 6 || H < 6) continue;
    const d = g.getImageData(x0, y0, W, H).data, gr = new Uint8Array(W * H), hist = new Uint32Array(256);
    for (let i = 0, q = 0; i < gr.length; i++, q += 4) { const v = (d[q] * 77 + d[q + 1] * 151 + d[q + 2] * 28) >> 8; gr[i] = v; hist[v]++; }
    // nền = phân vị 85%, mực = phân vị 3%: độ đậm D ∈ [0,1] theo thang xám (độ chính xác dưới điểm ảnh, không nhị phân hoá)
    let acc = 0, bg = 255, fg = 0; for (let t = 0; t < 256; t++) { acc += hist[t]; if (acc >= W * H * 0.03 && fg === 0) fg = t; if (acc >= W * H * 0.85) { bg = t; break; } }
    if (bg - fg < 50) continue;
    const D = new Float32Array(W * H); let area = 0;
    for (let i = 0; i < D.length; i++) { const v = (bg - gr[i]) / (bg - fg); D[i] = v < 0 ? 0 : v > 1 ? 1 : v; area += D[i]; }
    if (area < 12) continue;
    // chu vi hiệu dụng = tổng biến thiên (|∂x|+|∂y|); nét rộng w, dài L: diện tích ≈ wL, biến thiên ≈ 2L → w ≈ 2·diện tích / biến thiên
    let tv = 0;
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; tv += Math.abs(D[i + 1] - D[i - 1]) * 0.5 + Math.abs(D[i + W] - D[i - W]) * 0.5; }
    w._swpx0 = tv > 0 ? 2 * area / tv : 0;
    { // độ rộng NÉT ĐỨNG: tích phân độ đậm của các đoạn mực ngắn (≤ 0.3H) nằm ngang trong dải giữa chữ; lấy trung vị (nét mảnh/serif ít ảnh hưởng)
      const runs = [], ya = Math.floor(H * 0.4), yb = Math.ceil(H * 0.8), maxLen = Math.max(4, H * 0.3);
      for (let y = ya; y < yb; y++) { let len = 0, sum = 0; for (let x = 0; x <= W; x++) { const v = x < W ? D[y * W + x] : 0; if (v > 0.2) { len++; sum += v; } else { if (len && len <= maxLen) runs.push(sum); len = 0; sum = 0; } } }
      runs.sort((p, q) => p - q); w._swpx = runs.length >= 3 ? runs[runs.length >> 1] : 0;
    }
    // độ nghiêng: so độ "nhọn" của hình chiếu cột khi cắt xiên với các góc 0 / 0.14 / 0.24 (trên độ đậm D)
    const sharp = k => { const pad = Math.ceil(k * H) + 2, col = new Float32Array(W + pad); for (let y = 0; y < H; y++) { const sh = Math.round(k * (H - 1 - y)); for (let x = 0; x < W; x++) col[x + pad - sh - 1] += D[y * W + x]; } let sq = 0; for (const c of col) sq += c * c; return sq; };
    const s0 = sharp(0); w._slant = Math.max(sharp(0.14), sharp(0.24)) / (s0 || 1);
  }
  // chuẩn hoá độ dày nét theo chiều cao TRUNG VỊ của dòng (từ có dấu/đuôi chữ cao hơn không làm lệch)
  const lineWords = [];
  paras.forEach(p => (p.lines || []).forEach(l => { const ws = (l.words || []).filter(w => w.text && w.text.trim()); if (ws.length) lineWords.push(ws); }));
  for (const ws of lineWords) { const lh = median(ws.map(w => w.bbox.y1 - w.bbox.y0)); for (const w of ws) if (w._swpx) w._sw = w._swpx / lh; }
  const sws = words.map(w => w._sw).filter(v => v > 0).sort((a, b) => a - b); if (sws.length < 8) return;
  const med = sws[sws.length >> 1], rel = sws.map(v => Math.abs(v - med)).sort((x, y) => x - y), sigma = 1.4826 * rel[rel.length >> 1]; // độ nhiễu của trang (ảnh nghiêng/mờ/JPEG → ngưỡng cao hơn)
  const thrW = Math.max(med * 1.3, med + 3 * sigma), thrL = Math.max(med * 1.3, med + 2 * sigma);
  const noisy = sigma > med * 0.12; // ảnh nghiêng/mờ/nhiều phông: độ dày nét không đáng tin → bỏ nhận diện in đậm (đo: trang tốt 0.04–0.09, ảnh nghiêng 0.24)
  for (const w of words) { w._b = !noisy && w._sw > thrW; w._i = w._slant > 1.0; }
  // làm mượt theo dòng: trung vị cả dòng cao (≥3 từ) → cả dòng đậm; nghiêng: phần lớn chữ → cả dòng; từ ngắn kẹp giữa hai từ cùng kiểu → theo kiểu đó
  const letters = w => (w.text || '').replace(/[^\p{L}\p{N}]/gu, '').length, inSet = new Set(words);
  for (const ws of lineWords) {
    const ann = ws.filter(w => inSet.has(w) && w._sw > 0);
    if (!noisy && ann.length >= 3) { const m = ann.map(w => w._sw).sort((x, y) => x - y)[ann.length >> 1]; if (m > thrL) ws.forEach(w => { w._b = true; }); }
    for (const key of ['_b', '_i']) {
      const a2 = ws.filter(w => inSet.has(w)), tot = a2.reduce((q, w) => q + letters(w), 0), hit = a2.reduce((q, w) => q + (w[key] ? letters(w) : 0), 0);
      if (key === '_i' && a2.length >= 2 && tot && hit / tot >= 0.5) { ws.forEach(w => { w[key] = true; }); continue; }
      for (let k = 1; k < ws.length - 1; k++) if (!ws[k][key] && letters(ws[k]) <= 3 && ws[k - 1][key] && ws[k + 1][key]) ws[k][key] = true;
    }
  }
}

function ocrLines(paras, clean) {
  // clean: loại từ/dòng "rác" do chữ ký, con dấu, hình, đường kẻ bị đọc nhầm thành chữ (độ tin cậy thấp, toàn ký hiệu, ký tự lẻ)
  const okWord = w => {
    const t = (w.text || '').trim(); if (!t) return false; if (!clean) return true;
    const alnum = t.replace(/[^\p{L}\p{N}]/gu, '').length;
    if (!alnum) return w.confidence >= 50 && /^[-–—/.,:;()]$/.test(t);   // ký hiệu lẻ: chỉ giữ dấu gạch/ngắt câu đọc chắc
    if (w.confidence < 20 && alnum <= 3 && !/^\d+$/.test(t)) return false; // mảnh vụn độ tin cậy rất thấp
    return true;                                                           // chữ cái / chữ số đơn lẻ (a, I…) luôn giữ
  };
  const raw = [];
  paras.forEach((p, pi) => (p.lines || []).forEach((l, li) => {
    const all = (l.words || []).filter(w => (w.text || '').trim());
    const ws = all.filter(okWord).sort((a, b) => a.bbox.x0 - b.bbox.x0);
    if (clean && all.length && (!ws.length || (ws.length <= 1 && all.length - ws.length >= 2))) return;
    const t = (clean && all.length ? ws.map(w => w.text.trim()).join(' ') : (l.text || '')).trim();
    if (t.replace(/[^\p{L}\p{N}]/gu, '').length < 2) return;
    if (l.confidence < (clean ? 45 : 35) && t.replace(/\s/g, '').length < 12) return;
    const bb = l.bbox;
    raw.push({ y0: bb.y0, y1: bb.y1, first: li === 0 && pi > 0, l, t, ws, bb });
  }));
  if (!raw.length) return [];
  const medH = median(raw.map(r => r.y1 - r.y0)) || 30;
  raw.forEach(r => {
    const ws = clean ? r.ws : (r.l.words || []).filter(w => w.text && w.text.trim()).sort((a, b) => a.bbox.x0 - b.bbox.x0);
    if (!ws.length) { r.segs = [{ t: r.t, x0: r.bb.x0, x1: r.bb.x1 }]; return; }
    const segs = []; let cur = null;
    for (const w of ws) {
      if (cur && w.bbox.x0 - cur.x1 > medH * 2.5) { segs.push(cur); cur = null; }
      const wt = w.text.trim(), wb = !!w._b, wi = !!w._i, wh = w.bbox.y1 - w.bbox.y0;
      if (!cur) cur = { t: wt, x0: w.bbox.x0, x1: w.bbox.x1, runs: [{ t: wt, b: wb, i: wi }], hs: [wh] };
      else { cur.t += ' ' + wt; cur.x1 = w.bbox.x1; cur.runs.push({ t: ' ' + wt, b: wb, i: wi }); cur.hs.push(wh); }
    }
    segs.push(cur); r.segs = segs;
    segs.forEach(sg => { if (sg.hs) { sg.sz = [...sg.hs].sort((a, b) => a - b)[Math.min(sg.hs.length - 1, Math.floor(sg.hs.length * 0.7))]; delete sg.hs; } });
    if (r.l._bullet && segs[0]) { segs[0].t = '• ' + segs[0].t; segs[0].runs.unshift({ t: '• ', b: false, i: false }); }
  });
  return mergeRows(raw);
}

/* ===== OCR bằng AI (Gemini / Claude): đọc cả chữ viết tay và dựng lại bố cục ===== */
const AI_DEFAULTS = { gemini: 'gemini-flash-latest', claude: 'claude-sonnet-5-5' };
function aiPrompt(layout, kind) {
  if (kind === 'free') return 'Đây là ảnh trang ghi chép / bài giải viết tay (có thể kèm sơ đồ, mũi tên, bảng, công thức, phần tô sáng). Hãy chép lại TOÀN BỘ nội dung một cách chính xác, giữ nguyên ngôn ngữ gốc (Anh/Việt), số liệu, đơn vị, dấu thập phân và dấu ngăn cách hàng nghìn như tác giả viết. Quy tắc: (1) Đọc từ trên xuống dưới, mỗi dòng/phép tính là một dòng riêng (cách nhau bằng dòng trống). (2) Giữ nguyên ký hiệu (×, −, =, /, %, ~); phân số viết dạng a / b. (3) Sơ đồ (cây, luồng, mũi tên) không vẽ lại được: hãy diễn đạt thành bảng Markdown hoặc danh sách thụt lề, nêu đủ quan hệ "nguồn → đích", nhãn trên mũi tên (tỉ lệ %, chi phí…) và ghi chú đi kèm, đặt dưới một dòng tiêu đề **Sơ đồ**. (4) Chữ/số được tô sáng (highlight) bọc trong <mark>…</mark>. (5) Bảng có đường kẻ: chép thành <table border="1"> HTML — MỖI <tr> trên một dòng, không có dòng trống bên trong bảng; chép ĐỦ mọi hàng và mọi cột (kể cả ô trống, tuyệt đối không bỏ cột); ô gộp dùng rowspan/colspan; ô tiêu đề dùng <th>; số liệu giữ nguyên từng chữ số. (6) Công thức, phương trình, ký hiệu toán/khoa học (phân số, căn, tích phân, tổng, chỉ số trên/dưới, chữ Hy Lạp, ≤ ≥ ≠ ± × ÷…): viết bằng LaTeX, đặt trong \\( … \\) khi nằm giữa dòng chữ, hoặc \\[ … \\] khi đứng riêng một dòng; KHÔNG dùng $…$ và KHÔNG bọc trong khối code; chỗ không đọc được ghi [?]. (7) Chữ không đọc được ghi [?]. KHÔNG giải bài, KHÔNG bình luận, KHÔNG dùng code fence.';
  let p = 'Bạn là công cụ OCR cho văn bản hành chính tiếng Việt. Chép lại CHÍNH XÁC toàn bộ chữ trong ảnh, kể cả chữ viết tay, số hiệu, ngày tháng, ghi chú bên lề, chữ trong con dấu và chữ ký (nếu đọc được). Giữ nguyên tiếng Việt có dấu, KHÔNG dịch, KHÔNG sửa chính tả, KHÔNG thêm bình luận. Chữ không đọc được thì ghi [?]. Chữ viết tay đặt trong *…* khi cần phân biệt với chữ in. Chỉ trả về nội dung, không dùng code fence.\nCông thức, phương trình, ký hiệu toán/khoa học (phân số, căn, tích phân, tổng, chỉ số trên/dưới, chữ Hy Lạp, ≤ ≥ ≠ ± × ÷…): viết bằng LaTeX, đặt trong \\( … \\) khi nằm giữa dòng chữ, hoặc \\[ … \\] khi đứng riêng một dòng; KHÔNG dùng $…$ và KHÔNG bọc trong khối code; chỗ không đọc được ghi [?].\n';
  p += layout
    ? 'Dựng lại bố cục bằng Markdown kèm HTML tối giản: đoạn căn giữa → <p align="center">…</p> (xuống dòng bằng <br>); căn phải → <p align="right">; căn đều hai bên → <p align="justify">; đoạn thụt đầu dòng thêm data-indent="1" (ví dụ <p align="justify" data-indent="1">); chữ đậm <b>…</b>, nghiêng <i>…</i>. Phần đầu văn bản gồm hai khối đứng cạnh nhau (tên cơ quan | quốc hiệu, tiêu ngữ; hoặc "Số: …" | "Địa danh, ngày…"; hoặc "Nơi nhận" | chức danh người ký) phải dùng bảng không viền: <table data-plain="1" data-widths="45,55"><tbody><tr><td align="center"><b>…</b><br>…</td><td align="center">…</td></tr></tbody></table> (data-widths là % chiều rộng mỗi cột). Bảng có đường kẻ: chép thành <table border="1"> HTML — MỖI <tr> trên một dòng, không có dòng trống bên trong bảng; chép ĐỦ mọi hàng và mọi cột (kể cả ô trống, tuyệt đối không bỏ cột); ô gộp dùng rowspan/colspan; ô tiêu đề dùng <th>; số liệu giữ nguyên từng chữ số. Không dùng thêm thẻ nào khác. Khi ảnh có nhiều trang/ngắt trang rõ ràng, không cần đánh dấu.'
    : 'Định dạng đầu ra là Markdown thuần (tiêu đề #, **đậm**, danh sách, bảng Markdown). Không dùng HTML.';
  return p;
}
const AI_FALLBACK = { gemini: ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-2.5-flash'], claude: ['claude-haiku-5-5', 'claude-sonnet-5-5'] };
const aiNote = m => { const st = $('#aiState'); if (st) { st.textContent = m; st.className = 'badge warn'; } };
function aiModelList(engine) { try { return JSON.parse(localStorage.getItem('dc_models_' + engine) || '[]'); } catch { return []; } }
function aiFallbacks(engine, cur) {
  const lst = aiModelList(engine).filter(m => /flash|haiku|sonnet/i.test(m) && !/image|tts|live|audio|embed|robot|vision/i.test(m));
  return [...new Set([...lst, ...AI_FALLBACK[engine]])].filter(m => m !== cur).slice(0, 3);
}
async function aiOnce(opts, model, prompt, b64, maxTok) {
  const key = opts.aiKey; let res, data;
  const RETRY = [429, 500, 502, 503, 504];
  for (let k = 0; ; k++) {
    if (opts.engine === 'gemini') {
      const parts = [{ text: prompt }]; if (b64) parts.push({ inline_data: { mime_type: 'image/jpeg', data: b64 } });
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0, maxOutputTokens: Math.max(maxTok, 8192) } }),
      });
    } else {
      const content = []; if (b64) content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64 } });
      content.push({ type: 'text', text: prompt });
      res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
        body: JSON.stringify({ model, max_tokens: maxTok, messages: [{ role: 'user', content }] }),
      });
    }
    data = await res.json().catch(() => ({}));
    if (res.ok) {
      const text = opts.engine === 'gemini' ? (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('') : (data.content || []).map(c => c.text || '').join('');
      return { ok: true, text };
    }
    if (RETRY.includes(res.status) && k < 3) { aiNote(`${model}: máy chủ quá tải (${res.status}), thử lại lần ${k + 1}…`); await sleep([2500, 6000, 12000][k]); continue; }
    return { ok: false, status: res.status, msg: data.error?.message || data.error?.status || 'không rõ' };
  }
}
async function aiCall(opts, prompt, b64, maxTok = 16000) {
  if (!opts.aiKey) throw new Error('Chưa nhập API key cho chế độ AI (khung "AI").');
  const first = opts.aiModel || AI_DEFAULTS[opts.engine], tried = [first];
  const queue = [first, ...aiFallbacks(opts.engine, first)];
  let last;
  for (const model of queue) {
    if (model !== first) aiNote(`Đang thử model dự phòng: ${model}…`);
    const r = await aiOnce(opts, model, prompt, b64, maxTok);
    if (r.ok) { if (model !== first) aiNote(`Đã dùng model dự phòng: ${model} (model "${first}" đang lỗi)`); else applyEngine(); return r.text; }
    last = { ...r, model };
    const switchable = [429, 500, 502, 503, 504, 404].includes(r.status) || (r.status === 403 && /model|no longer|not available|not found/i.test(r.msg)) || (r.status === 400 && /model/i.test(r.msg));
    if (!switchable) break;
  }
  const nm = opts.engine === 'gemini' ? 'Gemini' : 'Claude';
  const hint = [429, 500, 502, 503, 504].includes(last.status) ? ` → ${nm} đang quá tải hoặc hết lượt. App đã tự thử lại và thử model dự phòng nhưng chưa được: hãy đợi vài phút, hoặc bấm nút làm mới cạnh ô model để chọn model khác.` : ([403, 404].includes(last.status) ? ' → Model này không dùng được với key của bạn: bấm nút làm mới cạnh ô model để tải danh sách model dùng được.' : '');
  throw new Error(`${nm} lỗi ${last.status} (${last.model}): ${last.msg}${hint}`);
}
async function aiListModels(opts) {
  if (!opts.aiKey) throw new Error('Chưa có API key');
  let out = [];
  if (opts.engine === 'gemini') {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': opts.aiKey } });
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`Gemini lỗi ${r.status}: ${d.error?.message || ''}`);
    out = (d.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent') && /^models\/gemini/.test(m.name)).map(m => m.name.replace(/^models\//, ''));
  } else {
    const r = await fetch('https://api.anthropic.com/v1/models?limit=100', { headers: { 'x-api-key': opts.aiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } });
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`Claude lỗi ${r.status}: ${d.error?.message || ''}`);
    out = (d.data || []).map(m => m.id);
  }
  return out.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}
const stripFence = t => t.trim().replace(/^```[a-z]*\n/i, '').replace(/\n```$/, '').trim();
async function aiOcr(cv, opts) {
  const k = Math.min(1, 2200 / Math.max(cv.width, cv.height));
  const c2 = el('canvas'); c2.width = Math.round(cv.width * k); c2.height = Math.round(cv.height * k);
  c2.getContext('2d').drawImage(cv, 0, 0, c2.width, c2.height);
  const b64 = c2.toDataURL('image/jpeg', 0.88).split(',')[1];
  const md = stripFence(await aiCall(opts, aiPrompt(opts.layout, opts.kind), b64));
  return { md, conf: null };
}
/* Nhờ AI soát lỗi chính tả do OCR nhưng giữ nguyên toàn bộ thẻ định dạng */
async function aiPolish(md, opts) {
  const p = 'Dưới đây là văn bản tiếng Việt do OCR, có thể sai dấu/ký tự. Hãy sửa lỗi OCR (sai dấu, nhầm chữ, dính/tách chữ, số hiệu) dựa trên ngữ cảnh. GIỮ NGUYÊN mọi thẻ HTML/Markdown, cấu trúc đoạn và thứ tự; không thêm, không bớt, không diễn đạt lại. Chỗ không chắc giữ nguyên. Chỉ trả về văn bản đã sửa, không code fence.\n\n' + md;
  return stripFence(await aiCall(opts, p, null));
}


/* ===== Bảng không đường kẻ có CỘT SỐ THỨ TỰ bên trái (bảng từ vựng, danh mục…): cột số là mốc hàng; cột chia theo khoảng trống chữ ===== */
function numberedGrid(paras, layout) {
  const ws = [];
  for (const p of paras) for (const l of p.lines || []) for (const w of l.words || []) { const t = (w.text || '').trim(); if (t && w.bbox) ws.push({ t, conf: w.confidence == null ? 100 : w.confidence, x0: w.bbox.x0, x1: w.bbox.x1, y0: w.bbox.y0, y1: w.bbox.y1, cy: (w.bbox.y0 + w.bbox.y1) / 2, cx: (w.bbox.x0 + w.bbox.x1) / 2 }); }
  if (ws.length < 24) return null;
  const hs = ws.map(w => w.y1 - w.y0).sort((a, b) => a - b), mh = hs[hs.length >> 1] || 20;
  // 1) cột số: các từ ngắn thẳng cột, cách đều nhau theo chiều dọc, đa số là chữ số
  const cand = ws.filter(w => w.t.length <= 2 && w.x1 - w.x0 < mh * 2.6).sort((a, b) => a.cx - b.cx), groups = [];
  for (const w of cand) { const g = groups[groups.length - 1]; if (g && w.cx - g[g.length - 1].cx <= mh * 1.4) g.push(w); else groups.push([w]); }
  let anchors = null;
  for (const g of groups.sort((a, b) => a.reduce((s, w) => s + w.cx, 0) / a.length - b.reduce((s, w) => s + w.cx, 0) / b.length)) {
    const s = g.sort((a, b) => a.cy - b.cy), u = []; for (const w of s) if (!u.length || w.cy - u[u.length - 1].cy >= mh * 1.4) u.push(w);
    if (u.length < 5) continue;
    const dy = u.slice(1).map((w, i) => w.cy - u[i].cy), m = dy.slice().sort((x, y) => x - y)[dy.length >> 1];
    if (dy.filter(d => d > m * 0.5 && d < m * 1.9).length < dy.length * 0.8) continue;
    if (u.filter(w => /^\d{1,2}$/.test(w.t)).length < u.length * 0.6) continue;
    // số bị bỏ sót (nền xám đậm…): chèn mốc ảo vào khoảng trống cách đều
    const out = [u[0]]; for (let i = 1; i < u.length; i++) { const d = u[i].cy - u[i - 1].cy, k = Math.round(d / m); if (k >= 2 && k <= 8) for (let j = 1; j < k; j++) out.push({ t: '', cy: u[i - 1].cy + d * j / k, x0: u[i].x0, x1: u[i].x1, cx: u[i].cx, syn: true }); out.push(u[i]); }
    anchors = out; break;
  }
  if (!anchors) return null;
  const n = anchors.length, ax1 = Math.max(...anchors.map(w => w.x1)), ax0 = Math.min(...anchors.map(w => w.x0)), cyA = anchors.map(w => w.cy);
  const top = i => i === 0 ? cyA[0] - (cyA[1] - cyA[0]) / 2 : (cyA[i - 1] + cyA[i]) / 2, bot = i => i === n - 1 ? cyA[i] + (cyA[i] - cyA[i - 1]) / 2 : (cyA[i] + cyA[i + 1]) / 2;
  const yT = top(0), yB = bot(n - 1), isA = new Set(anchors);
  // 2) dòng tiêu đề: dòng chữ sát ngay phía trên hàng đầu
  const above = ws.filter(w => w.cy < yT && w.x0 > ax1 - mh * 0.5).sort((a, b) => b.cy - a.cy);
  let head = []; if (above.length && yT - above[0].cy < mh * 3) head = above.filter(w => Math.abs(w.cy - above[0].cy) < mh * 0.8);
  const body = ws.filter(w => w.cy >= yT && w.cy < yB && !isA.has(w) && w.x0 > ax1 - mh * 0.5);
  if (body.length < n) return null;
  // 3) cột: hợp các đoạn chữ, tách ở khoảng trống rộng
  const iv = [...body, ...head].sort((a, b) => a.x0 - b.x0).reduce((o, w) => { const l = o[o.length - 1]; if (l && w.x0 - l.e <= mh * 0.45) l.e = Math.max(l.e, w.x1); else o.push({ s: w.x0, e: w.x1 }); return o; }, []);
  if (iv.length < 2 || iv.length > 8) return null;
  const cuts = iv.slice(1).map((v, i) => (iv[i].e + v.s) / 2), colOf = w => { let j = 0; while (j < cuts.length && w.cx > cuts[j]) j++; return j; };
  const nc = iv.length, cell = ws2 => { const ls = []; for (const w of ws2.sort((a, b) => a.cy - b.cy || a.x0 - b.x0)) { const l = ls[ls.length - 1]; if (l && Math.abs(w.cy - l.cy) < mh * 0.6) l.w.push(w); else ls.push({ cy: w.cy, w: [w] }); } return ls.map(l => l.w.sort((a, b) => a.x0 - b.x0).map(w => w.t).join(' ')); };
  const real = anchors.filter(w => !w.syn).length, seqOk = anchors.filter((w, i) => !w.syn && w.t === String(i + 1)).length >= real * 0.6;
  const mean = a => a.length ? a.reduce((s, w) => s + w.conf, 0) / a.length : 100, rowWords = [];
  const rows = anchors.map((w, i) => { const t0 = top(i), t1 = bot(i), r = [[seqOk ? String(i + 1) : w.t]], ww = []; for (let j = 0; j < nc; j++) { const cw = body.filter(x => x.cy >= t0 && x.cy < t1 && colOf(x) === j); ww.push(cw); r.push(cell(cw)); } rowWords.push(ww); return r; });
  if (rows.filter(r => r.slice(1).some(c => c.length)).length < n * 0.7) return null;
  const hrow = head.length ? [[''], ...Array.from({ length: nc }, (_, j) => cell(head.filter(x => colOf(x) === j)))] : null;
  const y0 = head.length ? Math.min(...head.map(w => w.y0)) : yT;
  const L = ax0, R = Math.max(...iv.map(v => v.e)), bounds = [L, (ax1 + iv[0].s) / 2, ...cuts, R], widths = bounds.slice(1).map((b, i) => Math.max(4, Math.round((b - bounds[i]) / (R - L) * 100)));
  // ô đọc kém (độ tin cậy thấp, thường là nền xám đậm): cắt riêng từng ô để đọc lại
  const cb = [(ax1 + iv[0].s) / 2, ...cuts, R + mh * 0.5], redo = [];
  rows.forEach((r, i) => {
    const all = rowWords[i].flat(); if (!all.length) return;
    const ya = Math.min(...all.map(x => x.y0)) - 4, yb = Math.max(...all.map(x => x.y1)) + 4;
    for (let j = 0; j < nc; j++) { const cw = rowWords[i][j]; if (cw.length ? mean(cw) >= 82 : true) continue; redo.push({ r: i, c: j, box: { x0: cb[j], y0: ya, x1: cb[j + 1], y1: yb } }); }
  });
  const toMd = () => {
    const txt = c => c.join(' ');
    if (!layout) { const all = [...(hrow ? [hrow] : []), ...rows].map(r => r.map(txt)); return rowsToMd(hrow ? all : [all[0].map(() => ''), ...all]); }
    const tr = (r, tag) => '<tr>' + r.map(c => `<${tag}>${c.map(esc).join('<br>')}</${tag}>`).join('') + '</tr>';
    return `<table data-widths="${widths.join(',')}">\n${hrow ? tr(hrow, 'th') + '\n' : ''}${rows.map(r => tr(r, 'td')).join('\n')}\n</table>`;
  };
  return { rows, redo, toMd, y0, y1: yB };
}
/* ===== Bảng: lưới + ô gộp (dùng cho Word, Excel, Markdown) ===== */
function tableGrid(t) {
  const trs = [...t.querySelectorAll('tr')], occ = [], cells = []; let nc = 0;
  trs.forEach((tr, i) => {
    occ[i] = occ[i] || []; let c = 0;
    [...tr.children].forEach(el => {
      if (!/^T[DH]$/.test(el.tagName)) return;
      while (occ[i][c]) c++;
      const rs = Math.max(1, parseInt(el.getAttribute('rowspan')) || 1), cs = Math.max(1, parseInt(el.getAttribute('colspan')) || 1);
      for (let a = 0; a < rs; a++) { occ[i + a] = occ[i + a] || []; for (let b = 0; b < cs; b++) occ[i + a][c + b] = true; }
      cells.push({ el, r: i, c, rs, cs }); c += cs; nc = Math.max(nc, c);
    });
  });
  return { cells, nc, nr: trs.length };
}
const wideCols = doc => Math.max(0, ...[...doc.querySelectorAll('table:not([data-plain])')].map(t => tableGrid(t).nc));
function runsFromEl(el, sz, bold, font) {
  const out = [];
  const walk = (n, st) => n.childNodes.forEach(c => {
    if (c.nodeType === 3) { const t = c.textContent.replace(/\s+/g, ' '); if (t.trim() || t === ' ') out.push(new docx.TextRun({ text: t, font: font || 'Times New Roman', size: sz, bold: st.b, italics: st.i, highlight: st.hl ? 'yellow' : undefined })); }
    else if (c.nodeType === 1) walk(c, { b: st.b || /^(B|STRONG)$/.test(c.tagName), i: st.i || /^(I|EM)$/.test(c.tagName), hl: st.hl || c.tagName === 'MARK' });
  });
  walk(el, { b: bold }); return out;
}
function fitColumns(tw, need) { // mỗi cột ≥ độ rộng cần cho từ dài nhất; phần thiếu lấy bớt từ các cột còn dư (tổng giữ nguyên)
  let lack = 0, spare = 0; tw.forEach((w, j) => { if (w < need[j]) lack += need[j] - w; else spare += w - need[j]; });
  return lack > 0 && spare > lack ? tw.map((w, j) => w < need[j] ? need[j] : Math.round(w - (w - need[j]) / spare * lack)) : tw;
}
function tableDocx(t, o = {}) {
  const D = docx, g = tableGrid(t); if (!g.cells.length) return [];
  const nc = g.nc, total = o.textW || 9355;
  const dsz = parseFloat(t.getAttribute('data-sz')), sz = dsz > 0 ? Math.round(dsz * 2 * 0.95) : (o.sz || (nc <= 6 ? 22 : nc <= 9 ? 20 : nc <= 14 ? 18 : nc <= 20 ? 16 : 14));   // cỡ chữ đo ngay trong bảng của PDF
  let ws = (t.getAttribute('data-widths') || '').split(',').map(Number).filter(Boolean);
  if (ws.length !== nc) { ws = Array(nc).fill(3); g.cells.forEach(c => { if (c.cs === 1) ws[c.c] = Math.max(ws[c.c], Math.min(40, c.el.textContent.trim().length)); }); }
  const sum = ws.reduce((a, b) => a + b, 0); let tw = ws.map(x => Math.max(260, Math.round(x / sum * total)));
  { const need = Array(nc).fill(0); g.cells.forEach(c => { if (c.cs !== 1) return; const tok = c.el.textContent.split(/\s+/).reduce((m, x) => Math.max(m, x.length), 0); need[c.c] = Math.max(need[c.c], Math.ceil(tok * (sz / 2) * 0.62 * 20 + 150)); }); tw = fitColumns(tw, need); }
  const bd = { style: D.BorderStyle.SINGLE, size: 4, color: '000000' };
  const AL = { left: D.AlignmentType.LEFT, center: D.AlignmentType.CENTER, right: D.AlignmentType.RIGHT, justify: D.AlignmentType.JUSTIFIED };
  const rows = [];
  for (let i = 0; i < g.nr; i++) {
    const cs = g.cells.filter(c => c.r === i); if (!cs.length) continue;
    rows.push(new D.TableRow({
      cantSplit: true, tableHeader: i < 3 && cs.every(c => c.el.tagName === 'TH'),
      children: cs.map(c => {
        const th = c.el.tagName === 'TH', al = c.el.getAttribute('align') || (th ? 'center' : '');
        const w = tw.slice(c.c, c.c + c.cs).reduce((a, b) => a + b, 0);
        const paras = c.el.innerHTML.split(/<br\s*\/?>/i).map(hh => { const d = document.createElement('div'); d.innerHTML = hh; return new D.Paragraph({ alignment: AL[al], run: { size: sz }, spacing: { before: 0, after: 0, line: 240, lineRule: D.LineRuleType.AUTO }, children: runsFromEl(d, sz, th, o.font) }); });
        return new D.TableCell({
          columnSpan: c.cs > 1 ? c.cs : undefined, rowSpan: c.rs > 1 ? c.rs : undefined, width: { size: w, type: D.WidthType.DXA },
          verticalAlign: D.VerticalAlign.CENTER, shading: th ? { type: D.ShadingType.CLEAR, fill: 'EDEDED' } : undefined,
          margins: { top: nc >= 12 ? 12 : 30, bottom: nc >= 12 ? 12 : 30, left: 50, right: 50 }, children: paras,
        });
      }),
    }));
  }
  return [new D.Table({ width: { size: tw.reduce((a, b) => a + b, 0), type: D.WidthType.DXA }, columnWidths: tw, borders: { top: bd, bottom: bd, left: bd, right: bd, insideHorizontal: bd, insideVertical: bd }, rows }), new D.Paragraph({ children: [] })];
}
function tableAoa(t) {
  const g = tableGrid(t), aoa = Array.from({ length: g.nr }, () => Array(g.nc).fill('')), merges = [];
  g.cells.forEach(c => {
    aoa[c.r][c.c] = c.el.textContent.replace(/\s+/g, ' ').trim();
    if (c.rs > 1 || c.cs > 1) merges.push({ s: { r: c.r, c: c.c }, e: { r: Math.min(g.nr - 1, c.r + c.rs - 1), c: c.c + c.cs - 1 } });
  });
  return { aoa, merges };
}
function gridToMd(t, texts, opt = {}) {
  const cells = t.cells.map((c, i) => ({ ...c, text: texts[i] || '' }));
  if (!opt.html && !cells.some(c => c.rs > 1 || c.cs > 1)) {
    const rows = Array.from({ length: t.nr }, () => Array(t.nc).fill(''));
    cells.forEach(c => { rows[c.r0][c.c0] = c.text; }); return rowsToMd(rows);
  }
  const total = t.X[t.X.length - 1] - t.X[0], ws = t.X.slice(1).map((x, i) => Math.max(1, Math.round((x - t.X[i]) / total * 100)));
  let hdr = 0;
  for (let r = 0; r < t.nr && hdr < 4; r++) { if (cells.filter(c => c.r0 === r).some(c => /^[\d.,]+$/.test(c.text.trim()))) break; hdr = r + 1; }
  hdr = Math.max(hdr, 1);
  const rows = [];
  for (let r = 0; r < t.nr; r++) {
    const rc = cells.filter(c => c.r0 === r).sort((a, b) => a.c0 - b.c0), tag = r < hdr ? 'th' : 'td';
    rows.push('<tr>' + rc.map(c => `<${tag}${c.rs > 1 ? ` rowspan="${c.rs}"` : ''}${c.cs > 1 ? ` colspan="${c.cs}"` : ''}>${esc(c.text)}</${tag}>`).join('') + '</tr>');
  }
  return `<table data-widths="${ws.join(',')}"${opt.sz ? ` data-sz="${opt.sz}"` : ''}>\n${rows.join('\n')}\n</table>`;
}
/* ===== Đọc bảng bằng MỘT lượt OCR cả bảng (đã xoá đường kẻ) rồi chia chữ vào lưới =====
   Đọc từng ô riêng (ocrCells) rất dễ ra rác trên ảnh chụp: ô nhỏ, còn dính nét kẻ, ảnh mờ. Đọc cả bảng cho chữ sạch và có toạ độ;
   lưới kẻ chỉ dùng để chia hàng/cột; ô gộp suy ra từ CHỮ (một cụm chữ vắt qua ranh giới cột mà không có đường kẻ chặn); số điểm sửa theo định dạng cột. */
async function ocrTableWords(src, t, opts, mult = 1) {
  const rowsH = t.Y.slice(1).map((y, i) => y - t.Y[i]).sort((a, b) => a - b), medRow = rowsH[rowsH.length >> 1] || 30;
  const S = Math.max(1, Math.min(2.6, 36 / medRow)) * mult;   // hàng cao ~36px sau khi phóng là cỡ Tesseract đọc ổn định nhất (đo: phóng thêm lên 2× lại kém đi)
  const pad = 8;
  const x0 = Math.max(0, Math.floor(t.x0 - pad)), y0 = Math.max(0, Math.floor(t.y0 - pad)), x1 = Math.min(src.width, Math.ceil(t.x1 + pad)), y1 = Math.min(src.height, Math.ceil(t.y1 + pad)), w = x1 - x0, h = y1 - y0;
  const cw = Math.round(w * S), ch = Math.round(h * S); if (cw * ch > 3.2e7) return null;
  const c = el('canvas'); c.width = cw; c.height = ch; const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, cw, ch); g.imageSmoothingQuality = 'high'; g.drawImage(src, x0, y0, w, h, 0, 0, cw, ch);
  // xoá đường kẻ: điểm TỐI nằm trong đoạn tối liên tục dài (ngang ≥ ~40px, dọc ≥ ~0.7 chiều cao hàng — nét chữ ngắn hơn nhiều) → trắng
  const id = g.getImageData(0, 0, cw, ch), d = id.data, N = cw * ch, gr = new Uint8Array(N), hist = new Uint32Array(256);
  for (let i = 0, q = 0; i < N; i++, q += 4) { const v = (d[q] * 77 + d[q + 1] * 151 + d[q + 2] * 28) >> 8; gr[i] = v; hist[v]++; }
  let acc = 0, bg = 255; for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= N * 0.3) { bg = v; break; } }   // độ sáng của nền giấy (phân vị 70%)
  const dark = new Uint8Array(N), kill = new Uint8Array(N), thr = bg * 0.74; for (let i = 0; i < N; i++) dark[i] = gr[i] < thr ? 1 : 0;
  const hmin = Math.round(40 * S), vmin = Math.round(Math.max(22, medRow * 0.7) * S);
  for (let y = 0; y < ch; y++) { let run = 0; for (let x = 0; x <= cw; x++) { if (x < cw && dark[y * cw + x]) run++; else { if (run >= hmin) for (let q = x - run; q < x; q++) kill[y * cw + q] = 1; run = 0; } } }
  for (let x = 0; x < cw; x++) { let run = 0; for (let y = 0; y <= ch; y++) { if (y < ch && dark[y * cw + x]) run++; else { if (run >= vmin) for (let q = y - run; q < y; q++) kill[q * cw + x] = 1; run = 0; } } }
  const fillv = Math.min(255, Math.round(bg));
  for (let y = 1; y < ch - 1; y++) for (let x = 1; x < cw - 1; x++) if (kill[y * cw + x]) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const j = ((y + dy) * cw + x + dx) * 4; if (d[j] < fillv) { d[j] = d[j + 1] = d[j + 2] = fillv; } }
  g.putImageData(id, 0, 0);
  const worker = await getWorker(opts.lang), saved = ocr.onProgress; ocr.onProgress = null;
  let data; try { await worker.setParameters({ tessedit_pageseg_mode: '6' }); ({ data } = await worker.recognize(c)); } finally { await worker.setParameters({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: '' }); ocr.onProgress = saved; }
  const words = [];
  (data.blocks || []).forEach(b => (b.paragraphs || []).forEach(pa => (pa.lines || []).forEach(l => (l.words || []).forEach(wd => {
    const tx = (wd.text || '').trim(); if (!tx || (/^[|¦\\/_—–[\]{}()=~`'’‘.,:;]{1,2}$/.test(tx) && wd.confidence < 85)) return;
    words.push({ t: tx, x0: x0 + wd.bbox.x0 / S, x1: x0 + wd.bbox.x1 / S, y0: y0 + wd.bbox.y0 / S, y1: y0 + wd.bbox.y1 / S, conf: wd.confidence });
  }))));
  return { words, conf: data.confidence, canvas: c, S, ox: x0, oy: y0 };
}
/* Điểm/số: cột nào phần lớn là "d.d" (hoặc "dd.dd") thì ô "80", "100", "9:0", "90]" được sửa theo cùng định dạng */
function harmonizeNumbers(grid) {
  const nr = grid.length, nc = grid[0] ? grid[0].length : 0;
  for (let c = 0; c < nc; c++) {
    const vals = grid.map(r => r[c]).filter(v => v && v.trim()); if (vals.length < 4) continue;
    const dec = vals.filter(v => /^\d{1,2}[.,]\d{1,2}$/.test(v.trim())); if (dec.length / vals.length < 0.5) continue;
    const dp = {}; dec.forEach(v => { const k = v.trim().split(/[.,]/)[1].length; dp[k] = (dp[k] || 0) + 1; }); const d = +Object.entries(dp).sort((a, b) => b[1] - a[1])[0][0];
    for (let r = 0; r < nr; r++) {
      const v = grid[r][c]; if (!v) continue; const z = v.trim().replace(/[|\][)(}{!]+$/, '').replace(/^[|\][)(}{!]+/, '').replace(/[:;,]/, '.').replace(/\s+/g, '');
      if (/^\d{1,2}[.]\d{1,2}$/.test(z)) { grid[r][c] = z; continue; }
      if (/^\d+$/.test(z) && z.length >= d + 1 && z.length <= d + 2) grid[r][c] = z.slice(0, z.length - d) + '.' + z.slice(z.length - d); // "80" → "8.0", "100" → "10.0"
    }
  }
}
const cleanCell = t => t.replace(/\s+/g, ' ').replace(/^[|¦\[\]{}!_~\s]+|[|¦\[\]{}!_~\s]+$/g, '').replace(/^\)|\($/g, '').trim();
/* Cột số (điểm, tín chỉ…): ô trống hoặc đọc ra rác nhưng có mực → đọc lại riêng ô đó chỉ với bộ chữ số (chính xác hơn nhiều với chữ số nghiêng/nhỏ) */
async function refineNumericCells(tw, cells, opts) {
  const isNum = x => /^\d+([.,]\d+)?$/.test(x.trim()), byCol = new Map();
  cells.filter(c => c.cs === 1 && c.rs === 1).forEach(c => { if (!byCol.has(c.c0)) byCol.set(c.c0, []); byCol.get(c.c0).push(c); });
  const worker = await getWorker(opts.lang), saved = ocr.onProgress; ocr.onProgress = null; let fixed = 0;
  try {
    await worker.setParameters({ tessedit_char_whitelist: '0123456789.,', tessedit_pageseg_mode: '7' });
    for (const col of byCol.values()) {
      const filled = col.filter(c => c.text.trim()); if (filled.length < 4 || filled.filter(c => isNum(c.text)).length / filled.length < 0.6) continue;
      const dec = filled.filter(c => /^\d{1,2}[.,]\d{1,2}$/.test(c.text.trim())), dd = {}; dec.forEach(c => { const k = c.text.trim().split(/[.,]/)[1].length; dd[k] = (dd[k] || 0) + 1; });
      const decCol = dec.length / filled.length >= 0.5, dN = decCol ? +Object.entries(dd).sort((a, b) => b[1] - a[1])[0][0] : 0;
      const fits = x => decCol ? new RegExp('^\\d{1,2}[.,]\\d{' + dN + '}$').test(x.trim()) : /^\d{1,3}$/.test(x.trim());   // đúng định dạng của cột thì giữ, ngược lại (trống/rác/dính ô bên cạnh) đọc lại
      for (const c of col) {
        if (fits(c.text) || c.y1 - c.y0 < 12) continue;
        const S = tw.S, ins = 4, sx = Math.round((c.x0 - tw.ox) * S + ins * S), sy = Math.round((c.y0 - tw.oy) * S + ins * S), sw = Math.round((c.x1 - c.x0) * S - 2 * ins * S), sh = Math.round((c.y1 - c.y0) * S - 2 * ins * S); if (sw < 12 || sh < 12) continue;
        const k = 1.5, cc = el('canvas'); cc.width = Math.round(sw * k) + 30; cc.height = Math.round(sh * k) + 30; const cx = cc.getContext('2d', { willReadFrequently: true }); cx.imageSmoothingQuality = 'high'; cx.fillStyle = '#fff'; cx.fillRect(0, 0, cc.width, cc.height); cx.drawImage(tw.canvas, sx, sy, sw, sh, 15, 15, sw * k, sh * k);
        const d = cx.getImageData(0, 0, cc.width, cc.height).data; let mn = 255, mx = 0; for (let i = 0; i < d.length; i += 4) { const v = (d[i] * 77 + d[i + 1] * 151 + d[i + 2] * 28) >> 8; if (v < mn) mn = v; if (v > mx) mx = v; }
        if (mx - mn < 70) { cc.width = 0; continue; } // ô thật sự trống
        const { data } = await worker.recognize(cc); cc.width = 0; const z = (data.text || '').replace(/\s+/g, '');
        if (/^\d+([.,]\d+)?$/.test(z) && data.confidence > 55) { c.text = z; fixed++; }
      }
    }
  } finally { await worker.setParameters({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: '' }); ocr.onProgress = saved; }
  return fixed;
}
/* Hai lượt OCR ở hai cỡ phóng khác nhau (Tesseract khá "nhiễu" theo cỡ): với mỗi ô chọn bản tốt hơn — đúng định dạng cột số, ít âm tiết lạ, ít ký tự rác */
function mergeCellPasses(a, b) {
  const key = c => c.r0 + ',' + c.c0 + ',' + c.rs + ',' + c.cs, mb = new Map(b.map(c => [key(c), c])), byCol = new Map();
  a.forEach(c => { if (c.cs === 1 && c.rs === 1) { if (!byCol.has(c.c0)) byCol.set(c.c0, []); byCol.get(c.c0).push(c); } });
  const colInfo = new Map();
  for (const [j, col] of byCol) { const filled = col.filter(c => c.text.trim()); if (filled.length < 4) continue; const dec = filled.filter(c => /^\d{1,2}[.,]\d{1,2}$/.test(c.text.trim())).length, int = filled.filter(c => /^\d{1,3}$/.test(c.text.trim())).length; if ((dec + int) / filled.length >= 0.5) colInfo.set(j, dec >= int ? 'dec' : 'int'); }
  const score = (c, kind) => {
    const t = c.text.trim(); let sc = 0;
    if (kind) { if (kind === 'dec' ? /^\d{1,2}[.,]\d{1,2}$/.test(t) : /^\d{1,3}$/.test(t)) sc += 4; else if (t) sc -= 2; return sc; }
    if (!t) return -0.5; const bad = viReady() ? VI.scan(t, { withSuggestion: false }).length + VI.asciiSuspects(t).length : 0, junk = (t.match(/[^\p{L}\p{N}\s.,:;/()%+\-–"'&]/gu) || []).length;
    return Math.min(t.length, 24) * 0.08 - 2 * bad - junk;
  };
  return a.map(c => { const o = mb.get(key(c)); if (!o) return c; const kind = c.cs === 1 ? colInfo.get(c.c0) : null; return score(o, kind) > score(c, kind) + 0.4 ? { ...c, text: o.text } : c; });
}
/* Ô "yếu" sau lượt quét cả bảng (trống mà có mực, rác, sai định dạng cột số, âm tiết lạ) → đọc lại RIÊNG ô đó như cách cũ (phóng 2–3×, bộ chữ số cho ô số)
   rồi chọn bản tốt hơn. Bảng nhỏ/sạch (nhiều cột) cho kết quả cũ gần như nguyên vẹn; bảng ảnh chụp chỉ phải đọc lại vài ô. */
async function refineWeakCells(bin, cells, opts) {
  const byCol = new Map(); cells.forEach(c => { if (c.cs === 1 && c.rs === 1) { if (!byCol.has(c.c0)) byCol.set(c.c0, []); byCol.get(c.c0).push(c); } });
  const kinds = new Map();
  for (const [j, col] of byCol) { const f = col.filter(c => c.text.trim()); if (f.length < 4) continue; const dec = f.filter(c => /^\d{1,2}[.,]\d{1,2}$/.test(c.text.trim())).length, int = f.filter(c => /^\d{1,3}$/.test(c.text.trim())).length; if ((dec + int) / f.length >= 0.5) kinds.set(j, dec >= int ? 'dec' : 'int'); }
  const q = (c, kind) => { const t = c.text.trim(); if (kind) return (kind === 'dec' ? /^\d{1,2}[.,]\d{1,2}$/.test(t) : /^\d{1,3}$/.test(t)) ? 3 : (t ? -2 : -1); if (!t) return -0.5; const bad = viReady() ? VI.scan(t, { withSuggestion: false }).length + VI.asciiSuspects(t).length : 0, junk = (t.match(/[^\p{L}\p{N}\s.,:;/()%+\-–"'&]/gu) || []).length; return Math.min(t.length, 24) * 0.08 - 2 * bad - junk; };
  const g = bin.getContext('2d', { willReadFrequently: true }), worker = await getWorker(opts.lang), saved = ocr.onProgress; ocr.onProgress = null; let n = 0;
  const cleanT = x => x.replace(/\s*\n\s*/g, ' ').replace(/^[|\[\]{}\\_—\s]+|[|\[\]{}\\_—\s]+$/g, '').trim();
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '6' });
    for (const c of cells) {
      const kind = c.cs === 1 ? kinds.get(c.c0) : null, cur = q(c, kind);
      if (cur >= (kind ? 3 : 0.4) && c.text.trim()) continue;                     // ô tốt rồi
      const ins = 3, x = Math.round(c.x0 + ins), y = Math.round(c.y0 + ins), w = Math.round(c.x1 - c.x0 - 2 * ins), h = Math.round(c.y1 - c.y0 - 2 * ins); if (w < 8 || h < 8) continue;
      const d = g.getImageData(x, y, w, h).data; let ink = 0; for (let p = 0; p < d.length; p += 4) if (d[p] < 140) ink++;
      if (ink / (w * h) < 0.003) continue;                                         // ô thật sự trống
      const k = h < 45 ? 3 : h < 90 ? 2 : 1, cc = el('canvas'); cc.width = (w + 20) * k; cc.height = (h + 20) * k; const cx = cc.getContext('2d'); cx.imageSmoothingQuality = 'high'; cx.fillStyle = '#fff'; cx.fillRect(0, 0, cc.width, cc.height); cx.drawImage(bin, x, y, w, h, 10 * k, 10 * k, w * k, h * k);
      const { data } = await worker.recognize(cc); let tx = cleanT(data.text || '');
      const mostlyNum = tx && /\d/.test(tx) && tx.length <= 14 && tx.replace(/[\d\s.,|\/()%-]/g, '').length <= 2 && !/^[A-Za-zĐđ]{2,}\d+$/.test(tx);
      if (kind || mostlyNum || (!tx && w < 130)) {
        await worker.setParameters({ tessedit_char_whitelist: '0123456789.,/-%()', tessedit_pageseg_mode: '7' });
        const r2 = await worker.recognize(cc); const t2 = cleanT(r2.data.text || '').replace(/\s+/g, '');
        await worker.setParameters({ tessedit_char_whitelist: '', tessedit_pageseg_mode: '6' });
        if (t2 && (kind || mostlyNum || r2.data.confidence > 82)) tx = t2;
      }
      cc.width = 0;
      if (q({ text: tx }, kind) > cur + 0.3) { c.text = tx; n++; }
    }
  } finally { await worker.setParameters({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: '' }); ocr.onProgress = saved; }
  return n;
}
/* Bảng PDF dựng sạch: ô gộp lấy theo ĐƯỜNG KẺ (chính xác tuyệt đối), chữ lấy từ lớp chữ gán theo tâm vào từng ô */
function tableFromLineCells(t, words) {
  const hs = words.map(w => w.y1 - w.y0).sort((a, b) => a - b), medH = hs[hs.length >> 1] || 12;
  const cells = t.cells.map(c => ({ r0: c.r0, c0: c.c0, rs: c.rs, cs: c.cs, x0: c.x0, x1: c.x1, y0: c.y0, y1: c.y1, ws: [] }));
  for (const w of words) { const cx = (w.x0 + w.x1) / 2, cy = (w.y0 + w.y1) / 2, c = cells.find(q => cx >= q.x0 && cx < q.x1 && cy >= q.y0 && cy < q.y1) || cells.find(q => cx >= q.x0 - 2 && cx <= q.x1 + 2 && cy >= q.y0 - 2 && cy <= q.y1 + 2); if (c) c.ws.push(w); }
  return cells.map(c => {
    const lines = []; for (const w of c.ws.sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2)) { const cy = (w.y0 + w.y1) / 2, l = lines.find(q => Math.abs(q.cy - cy) < medH * 0.55); if (l) { l.ws.push(w); l.cy = (l.cy * (l.ws.length - 1) + cy) / l.ws.length; } else lines.push({ cy, ws: [w] }); }
    const text = lines.map(l => l.ws.sort((a, b) => a.x0 - b.x0).map(w => w.t).join(' ')).join(' ').replace(/\s+/g, ' ').trim();
    return { r0: c.r0, c0: c.c0, rs: c.rs, cs: c.cs, x0: c.x0, x1: c.x1, y0: c.y0, y1: c.y1, text };
  });
}
function tableFromWords(t, words) {
  const nr = t.Y.length - 1, nc = t.X.length - 1; if (nr < 1 || nc < 1 || !words.length) return null;
  const hs = words.map(w => w.y1 - w.y0).sort((a, b) => a - b), medH = hs[hs.length >> 1] || 14;
  const colOf = x => { for (let j = 0; j < nc; j++) if (x < t.X[j + 1]) return j; return nc - 1; }, rowOf = y => { for (let i = 0; i < nr; i++) if (y < t.Y[i + 1]) return i; return nr - 1; };
  const vBlock = (j, i) => (t.vSegs || []).some(sg => Math.abs(sg.pos - t.X[j]) <= Math.max(6, medH * 0.5) && sg.c0 <= t.Y[i] + 3 && sg.c1 >= t.Y[i + 1] - 3);   // có đường kẻ dọc thật ở ranh giới j trong hàng i?
  const hBlock = (i, j0, j1) => (t.hSegs || []).some(sg => Math.abs(sg.pos - t.Y[i]) <= Math.max(6, medH * 0.5) && sg.c0 <= t.X[j0] + 3 && sg.c1 >= t.X[j1 + 1] - 3);
  const perRow = Array.from({ length: nr }, () => []); for (const w of words) perRow[rowOf((w.y0 + w.y1) / 2)].push(w);
  const grid = Array.from({ length: nr }, () => Array(nc).fill('')), span = Array.from({ length: nr }, () => Array(nc).fill(null));
  for (let i = 0; i < nr; i++) {
    const rw = perRow[i]; if (!rw.length) continue;
    const lines = []; for (const w of rw.slice().sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2)) { const cy = (w.y0 + w.y1) / 2, l = lines.find(q => Math.abs(q.cy - cy) < medH * 0.55); if (l) { l.ws.push(w); l.cy = (l.cy * (l.ws.length - 1) + cy) / l.ws.length; } else lines.push({ cy, ws: [w] }); }
    const phrases = [], crosses = (a, b) => { for (let j = a + 1; j <= b; j++) if (vBlock(j, i)) return true; return false; };
    for (const l of lines) { let cur = null; for (const w of l.ws.sort((a, b) => a.x0 - b.x0)) { const j0 = colOf((w.x0 + w.x1) / 2); if (cur && w.x0 - cur.x1 < medH * 1.1 && !crosses(cur.cEnd, j0)) { cur.t += ' ' + w.t; cur.x1 = w.x1; cur.cEnd = j0; } else { cur = { t: w.t, x0: w.x0, x1: w.x1, c0: j0, cEnd: j0, ln: l }; phrases.push(cur); } } }
    const byCol = Array.from({ length: nc }, () => []); phrases.forEach(ph => byCol[ph.c0].push(ph));
    for (let j = 0; j < nc; j++) {
      if (!byCol[j].length) continue;
      const parts = byCol[j].sort((a, b) => (a.ln.cy - b.ln.cy) || a.x0 - b.x0); grid[i][j] = parts.map(q => q.t).join(' ');
      const reach = Math.max(...parts.map(q => q.cEnd)); span[i][j] = { cs: 1, rs: 1 };
      if (reach > j) { let free = true; for (let k = j + 1; k <= reach; k++) if (byCol[k].length) free = false; if (free) span[i][j].cs = reach - j + 1; }
    }
  }
  const covered = Array.from({ length: nr }, () => Array(nc).fill(false));
  for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) {
    if (covered[i][j] || !span[i][j]) continue; const sp = span[i][j]; let rs = 1;
    while (i + rs < nr && !hBlock(i + rs, j, j + sp.cs - 1)) { let empty = true; for (let k = j; k < j + sp.cs; k++) if (grid[i + rs][k]) empty = false; if (!empty) break; rs++; } // ô trên có chữ, ô dưới trống và không có kẻ ngang ngăn → gộp dọc
    sp.rs = rs; for (let a = i; a < i + rs; a++) for (let b = j; b < j + sp.cs; b++) if (a !== i || b !== j) covered[a][b] = true;
  }
  harmonizeNumbers(grid);
  const out = [];
  for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) {
    if (covered[i][j]) continue; const sp = span[i][j] || { cs: 1, rs: 1 };
    out.push({ r0: i, c0: j, rs: sp.rs, cs: sp.cs, x0: t.X[j], x1: t.X[j + sp.cs], y0: t.Y[i], y1: t.Y[i + sp.rs], text: cleanCell(grid[i][j] || '') });
  }
  return out;
}
async function ocrCells(cv, t, opts, done, total) {
  const worker = await getWorker(opts.lang), saved = ocr.onProgress; ocr.onProgress = null;
  await worker.setParameters({ tessedit_pageseg_mode: '6' });
  const g = cv.getContext('2d', { willReadFrequently: true }), texts = [];
  const clean = x => x.replace(/\s*\n\s*/g, ' ').replace(/^[|\[\]{}\\_—\s]+|[|\[\]{}\\_—\s]+$/g, '').trim();
  try {
    for (const [i, c] of t.cells.entries()) {
      saved && saved(0.3 + 0.7 * (done + i) / total);
      const ins = 3, x = Math.round(c.x0 + ins), y = Math.round(c.y0 + ins), w = Math.round(c.x1 - c.x0 - 2 * ins), h = Math.round(c.y1 - c.y0 - 2 * ins);
      if (w < 8 || h < 8) { texts.push(''); continue; }
      const d = g.getImageData(x, y, w, h).data; let ink = 0;
      for (let p = 0; p < d.length; p += 4) if (d[p] < 140) ink++;
      if (ink / (w * h) < 0.003) { texts.push(''); continue; }
      const k = h < 45 ? 3 : h < 90 ? 2 : 1, cc = el('canvas'); cc.width = (w + 20) * k; cc.height = (h + 20) * k;
      const cx = cc.getContext('2d'); cx.imageSmoothingQuality = 'high'; cx.fillStyle = '#fff'; cx.fillRect(0, 0, cc.width, cc.height); cx.drawImage(cv, x, y, w, h, 10 * k, 10 * k, w * k, h * k);
      const { data } = await worker.recognize(cc); let tx = clean(data.text || '');
      // ô nghi là số: OCR lại chỉ với bộ chữ số (chính xác hơn nhiều cho cột tiết, hệ số, tổng)
      const mostlyNum = tx && /\d/.test(tx) && tx.length <= 14 && tx.replace(/[\d\s.,|\/()%-]/g, '').length <= 2 && !/^[A-Za-zĐđ]{2,}\d+$/.test(tx);
      if (mostlyNum || (!tx && w < 130)) {
        await worker.setParameters({ tessedit_char_whitelist: '0123456789.,/-%()', tessedit_pageseg_mode: '7' });
        const r2 = await worker.recognize(cc); const t2 = clean(r2.data.text || '').replace(/\s+/g, '');
        await worker.setParameters({ tessedit_char_whitelist: '', tessedit_pageseg_mode: '6' });
        if (t2 && (mostlyNum || r2.data.confidence > 82)) tx = t2;
      }
      texts.push(tx); cc.width = 0;
    }
  } finally { await worker.setParameters({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: '' }); ocr.onProgress = saved; } // '6' = mặc định của tesseract.js; đặt '3' làm các lượt quét SAU một ảnh có bảng đọc ra rỗng/thiếu chữ
  return texts;
}
async function canvasPic(cv, maxDim = 1400, q = 0.72) {
  const k = Math.min(1, maxDim / Math.max(cv.width, cv.height)), c = el('canvas'); c.width = Math.round(cv.width * k); c.height = Math.round(cv.height * k);
  c.getContext('2d').drawImage(cv, 0, 0, c.width, c.height);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', q)); c.width = 0;
  return { data: new Uint8Array(await blob.arrayBuffer()), w: Math.round(cv.width * k), h: Math.round(cv.height * k) };
}

/* Chỉ dùng AI để đọc cả ảnh khi: chọn chế độ "AI đọc toàn bộ" hoặc tài liệu viết tay (Tesseract không đọc được). Mặc định: Tesseract đọc, AI chỉ sửa. */
const useAiOcr = opts => opts.engine !== 'tess' && (opts.aiMode === 'full' || opts.kind === 'free');

/* Hình/biểu đồ/ảnh chụp trong TRANG QUÉT: ô lưới 12px "hoạt động" nếu có nhiều màu hoặc nhiều cạnh nét (bóng đổ mịn, nền giấy thì không);
   gom thành mảng; mảng nào ít được chữ OCR phủ lên (≤12% diện tích) và đủ lớn thì là hình. Chữ do OCR đọc ra bên trong hình (nhãn biểu đồ) bị bỏ. */
/* Ảnh chụp có nền ngoài tờ giấy (chăn, bàn…): hoa văn bị đọc thành vài chữ rác ngoài rìa. Bỏ các dòng ngắn, độ tin cậy thấp nằm ngoài vùng chữ chắc chắn. */
function dropEdgeJunk(paras, W, H) {
  const lt = x => (x || '').replace(/[^\p{L}\p{N}]/gu, '').length, gw = paras.flatMap(p => p.lines || []).flatMap(l => l.words || []).filter(w => w.confidence >= 90 && lt(w.text) >= 3);
  if (gw.length < 30) return 0;
  const xs0 = gw.map(w => w.bbox.x0).sort((a, b) => a - b), xs1 = gw.map(w => w.bbox.x1).sort((a, b) => a - b), ys1 = gw.map(w => w.bbox.y1).sort((a, b) => a - b);
  const x0 = xs0[Math.floor(gw.length * 0.02)], x1 = xs1[Math.floor(gw.length * 0.98)], y1 = ys1[Math.floor(gw.length * 0.99)]; let n = 0;   // vùng chữ chắc chắn (từ độ tin cậy ≥90)
  const junk = bb => bb.x1 < x0 - W * 0.01 || bb.x0 > x1 + W * 0.01 || bb.y0 > y1 + H * 0.03;
  for (const p of paras) {
    p.lines = (p.lines || []).filter(l => {
      if (l.words) { const keep = l.words.filter(w => !(w.confidence < 75 && lt(w.text) <= 4 && junk(w.bbox))); n += l.words.length - keep.length; l.words = keep; if (!keep.length) return false; }
      const out = l.confidence < 70 && lt(l.text) < 8 && junk(l.bbox); if (out) n++; return !out;
    });
  }
  return n;
}
async function findFigures(src, paras, tables) {
  const w = src.width, h = src.height, C = 12, gw = Math.ceil(w / C), gh = Math.ceil(h / C);
  const d = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data, act = new Uint8Array(gw * gh);
  for (let cy = 0; cy < gh; cy++) for (let cx = 0; cx < gw; cx++) {
    let col = 0, edge = 0, n = 0; const x0 = cx * C, y0 = cy * C, x1 = Math.min(w - 1, x0 + C), y1 = Math.min(h - 1, y0 + C);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 4, r = d[i], g = d[i + 1], b = d[i + 2]; n++;
      if (Math.max(r, g, b) - Math.min(r, g, b) > 45) col++;
      const j = i + 4, k = i + w * 4; if (x + 1 < w && y + 1 < h && Math.abs(r - d[j]) + Math.abs(g - d[j + 1]) + Math.abs(b - d[j + 2]) + Math.abs(r - d[k]) + Math.abs(g - d[k + 1]) + Math.abs(b - d[k + 2]) > 130) edge++;
    }
    act[cy * gw + cx] = col > n * 0.3 ? 2 : edge > n * 0.1 ? 1 : 0;   // 2 = nhiều màu (logo, con dấu, ảnh)
  }
  const words = []; paras.forEach(p => (p.lines || []).forEach(l => (l.words || []).forEach(wd => { if (wd.confidence >= 50 && (wd.text || '').replace(/[^\p{L}\p{N}]/gu, '').length >= 2) words.push(wd.bbox); })));
  const lab = new Int32Array(gw * gh), out = []; let n = 0;
  for (let s0 = 0; s0 < act.length; s0++) {
    if (!act[s0] || lab[s0]) continue;
    n++; const st = [s0]; lab[s0] = n; let a0 = gw, a1 = 0, b0 = gh, b1 = 0, cells = 0, colCells = 0;
    while (st.length) {
      const c = st.pop(), cx = c % gw, cy = (c / gw) | 0; cells++; if (act[c] === 2) colCells++;
      if (cx < a0) a0 = cx; if (cx > a1) a1 = cx; if (cy < b0) b0 = cy; if (cy > b1) b1 = cy;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const nx = cx + dx, ny = cy + dy; if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue; const k = ny * gw + nx; if (act[k] && !lab[k]) { lab[k] = n; st.push(k); } }
    }
    const x0 = a0 * C, y0 = b0 * C, x1 = Math.min(w, (a1 + 1) * C), y1 = Math.min(h, (b1 + 1) * C), bw = x1 - x0, bh = y1 - y0, area = bw * bh;
    if (bw < 60 || bh < 50 || area < w * h * 0.004 || cells * C * C < area * 0.3) continue;   // ≥0.4% trang: giữ cả logo, con dấu, chữ ký
    if (bw > w * 0.92 && bh > h * 0.85) continue;                                  // cả trang (nền, viền): không phải hình
    let tcov = 0; for (const bb of words) { const ox = Math.min(bb.x1, x1) - Math.max(bb.x0, x0), oy = Math.min(bb.y1, y1) - Math.max(bb.y0, y0); if (ox > 0 && oy > 0) tcov += ox * oy; }
    if (tcov > area * (colCells / cells > 0.4 ? 0.4 : 0.12)) continue;              // chủ yếu là chữ (vùng nhiều màu như logo thì dung sai cao hơn: OCR hay đọc ra vài chữ rác trong logo)
    if ((tables || []).some(t => Math.min(t.x1, x1) - Math.max(t.x0, x0) > 0.5 * bw && Math.min(t.y1, y1) - Math.max(t.y0, y0) > 0.5 * bh)) continue;
    out.push({ x0, y0, x1, y1 });
  }
  return out.sort((a, b) => a.y0 - b.y0);
}
async function readLineRegion(src, f, opts) { // đọc một vùng hẹp như MỘT dòng chữ (PSM 7); trả về null nếu không đủ chắc là chữ
  const pad = 10, x = Math.max(0, Math.round(f.x0 - pad)), y = Math.max(0, Math.round(f.y0 - pad)), w = Math.min(src.width - x, Math.round(f.x1 - f.x0 + 2 * pad)), h = Math.min(src.height - y, Math.round(f.y1 - f.y0 + 2 * pad)), k = h < 80 ? 2 : 1;
  const c = el('canvas'); c.width = w * k; c.height = h * k; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = 'high'; g.drawImage(src, x, y, w, h, 0, 0, c.width, c.height);
  const worker = await getWorker(opts.lang), saved = ocr.onProgress; ocr.onProgress = null; let r = null;
  try { await worker.setParameters({ tessedit_pageseg_mode: '7' }); const { data } = await worker.recognize(c); const t = (data.text || '').replace(/\s+/g, ' ').trim(), letters = t.replace(/[^\p{L}\p{N}]/gu, '').length; if (data.confidence >= 75 && letters >= 4 && letters >= t.replace(/\s/g, '').length * 0.6) r = { text: t, conf: data.confidence }; }
  catch { } finally { await worker.setParameters({ tessedit_pageseg_mode: '6' }); ocr.onProgress = saved; c.width = 0; }
  return r;
}
async function ocrCanvas(cv, opts) {
  if (useAiOcr(opts)) return aiOcr(cv, opts);
  const tables = opts.tables ? TBL.detect(cv) : []; // dò khung bảng trên ảnh gốc (trước khi nhị phân hoá)
  let gray = null;
  if (opts.pre) { gray = el('canvas'); gray.width = cv.width; gray.height = cv.height; gray.getContext('2d').drawImage(cv, 0, 0); preprocess(cv, opts.clean); } // giữ bản xám gốc để đo nét/nghiêng (in đậm, in nghiêng)
  const worker = await getWorker(opts.lang);
  let work = cv;
  if (tables.length) { // làm trắng vùng bảng để OCR phần chữ còn lại; bảng sẽ OCR theo từng ô
    work = el('canvas'); work.width = cv.width; work.height = cv.height;
    const g = work.getContext('2d'); g.drawImage(cv, 0, 0); g.fillStyle = '#fff';
    tables.forEach(t => g.fillRect(t.x0 - 6, t.y0 - 6, t.x1 - t.x0 + 12, t.y1 - t.y0 + 12));
  }
  const { data } = await worker.recognize(work);
  if (work !== cv) work.width = 0;
  const allParas = (data.blocks || []).length ? data.blocks.flatMap(b => b.paragraphs || []) : (data.paragraphs || []);
  const junkBlock = b => { // vùng Tesseract nhận là hình/nhiễu/đường kẻ VÀ nội dung đúng là rác (độ tin cậy thấp / ít chữ cái)
    if (!/IMAGE|NOISE|LINE/i.test(b.blocktype || '')) return false;
    const ws = (b.paragraphs || []).flatMap(p => (p.lines || []).flatMap(l => l.words || [])), txt = ws.map(w => w.text).join('');
    const letters = txt.replace(/[^\p{L}\p{N}]/gu, '').length, mean = ws.length ? ws.reduce((a, w) => a + w.confidence, 0) / ws.length : 0;
    return mean < 55 || letters < txt.length * 0.5 || letters < 6;
  };
  const paras = opts.clean && (data.blocks || []).length ? data.blocks.filter(b => !junkBlock(b)).flatMap(b => b.paragraphs || []) : allParas;
  if (gray && opts.lang && /vie/.test(opts.lang)) await rereadBigLines(worker, paras, gray);
  if (gray) detectBullets(paras, gray);
  dropEdgeJunk(paras, cv.width, cv.height);
  annotateWords(paras, gray || cv);
  let lines = ocrLines(paras, opts.clean);
  if (opts.clean) { // van an toàn: nếu lọc làm mất >15% chữ so với không lọc thì coi là lọc quá tay → giữ bản không lọc
    const cnt = ls => ls.reduce((a, l) => a + l.segs.reduce((b, sg) => b + sg.t.replace(/[^\p{L}\p{N}]/gu, '').length, 0), 0);
    const base = ocrLines(allParas, false);
    if (cnt(lines) < cnt(base) * 0.85) lines = base;
  }
  let ngRange = null;
  if (!tables.length) { // bảng không đường kẻ có cột số thứ tự: dựng lại theo cột/hàng thay vì để chữ bị chẻ thành nhiều bảng nhỏ
    try {
      const ng = numberedGrid(paras, opts.layout);
      if (ng) {
        if (ng.redo.length && ng.redo.length <= 40 && !useAiOcr(opts)) { // đọc lại riêng từng ô kém (cắt ô, phóng to) thay vì tin lượt đọc cả trang
          const tx = await ocrCells(gray || cv, { cells: ng.redo.map(x => x.box) }, opts, 0, ng.redo.length);
          ng.redo.forEach((x, k) => { const t = (tx[k] || '').trim(); if (t) ng.rows[x.r][x.c + 1] = [t]; });
        }
        ngRange = { y0: ng.y0, y1: ng.y1 };
        lines = lines.filter(l => { const c = (l.y0 + l.y1) / 2; return c < ng.y0 || c > ng.y1; }); lines.push({ y0: ng.y0, y1: ng.y1, raw: ng.toMd(), segs: [] });
      }
    } catch (e) { console.warn('bảng có cột số:', e.message); }
  }
  let figCount = 0;
  if (opts.keepImg) {
    try {
      const figs = (await findFigures(gray || cv, paras, tables)).filter(f => !ngRange || (f.y0 + f.y1) / 2 < ngRange.y0 || (f.y0 + f.y1) / 2 > ngRange.y1);
      if (figs.length) {
        const keep = lines.filter(l => !figs.some(f => { const cy = (l.y0 + l.y1) / 2, cx = (Math.min(...l.segs.map(q => q.x0)) + Math.max(...l.segs.map(q => q.x1))) / 2; return cy >= f.y0 && cy <= f.y1 && cx >= f.x0 && cx <= f.x1; }));
        lines = keep;
        const asText = [];
        for (const f of figs) { // vùng "hình" là một dòng ngắn nằm ngang (tiêu đề chữ to, đậm mà lượt đọc cả trang bỏ sót) → đọc lại như một dòng chữ
          const bw = f.x1 - f.x0, bh = f.y1 - f.y0; if (bw < bh * 4 || bh > 140 || opts.lang == null) continue;
          const r = await readLineRegion(cv, f, opts); if (r) { asText.push(f); lines.push({ y0: f.y0, y1: f.y1, segs: [{ t: r.text, x0: f.x0, x1: f.x1, runs: [{ t: r.text, b: true, i: false }], sz: bh * 0.7, b: true }] }); }
        }
        for (const f of figs) { if (asText.includes(f)) continue; const c = await cropImg(gray || cv, 1, f); if (!c) continue; const id = newImgId(); IMGS.set(id, c); lines.push({ y0: f.y0, y1: f.y1, segs: [], img: { id, x0: f.x0, x1: f.x1, w: c.w, h: c.h } }); figCount++; }
      }
    } catch (e) { console.warn('dò hình:', e.message); }
  }
  const lo = { rich: opts.layout, keepBr: opts.keepBr, grid: opts.layout, boldCaps: true, body: median(lines.map(l => median(l.segs.map(sg => sg.sz || 0).filter(Boolean)) || 0).filter(Boolean)) };
  const lay = ls => ls.length ? layoutToMd(ls, cv.width, lo) : '';
  let md;
  if (!tables.length) {
    if (lines.length) md = lay(lines);
    else md = (data.text || '').split(/\n\s*\n/).map(x => x.split('\n').map(s => s.trim()).filter(Boolean).join(' ')).filter(Boolean).join('\n\n');
  } else {
    const parts = []; let rest = lines, done = 0; const total = tables.reduce((a, t) => a + t.cells.length, 0);
    for (const t of tables) {
      const cy = l => (l.y0 + l.y1) / 2, before = rest.filter(l => cy(l) < t.y0); rest = rest.filter(l => cy(l) >= t.y0);
      parts.push(lay(before));
      let tmd = null, twRef = null;
      const rowH = t.Y.slice(1).map((y, i) => y - t.Y[i]).sort((a, b) => a - b), medRowH = rowH[rowH.length >> 1] || 0;
      if (opts.tableWords !== false && !window.__noTW && t.nr >= 2 && t.nc >= 2 && t.nc <= 16 && medRowH >= 28) { // ô đủ lớn (ảnh chụp, bảng thưa); bảng nhỏ/dày nhiều cột giữ cách đọc từng ô vì đo thấy chính xác hơn // cách mới: một lượt OCR cả bảng; lỗi/quá ít chữ thì quay về đọc từng ô
        try { const tw = await ocrTableWords(gray || cv, t, opts); twRef = tw; if (tw && tw.words.length >= Math.max(6, t.nr)) { let cl = tableFromWords(t, tw.words); if (cl && cl.some(c => c.text)) { if (opts.tablePasses !== 1) { try { const tw2 = await ocrTableWords(gray || cv, t, opts, 1.5); const cl2 = tw2 && tableFromWords(t, tw2.words); if (cl2) { cl = mergeCellPasses(cl, cl2); if (tw2.canvas) tw2.canvas.width = tw2.canvas.height = 0; } } catch (e) { console.warn('lượt 2:', e.message); } } await refineNumericCells(tw, cl, opts); await refineWeakCells(cv, cl, opts); tmd = gridToMd({ ...t, cells: cl }, cl.map(c => c.text)); } } } catch (e) { console.warn('bảng theo chữ:', e.message); }
      }
      if (tmd === null && twRef) { /* giữ để giải phóng bên dưới */ }
      if (twRef && twRef.canvas) twRef.canvas.width = twRef.canvas.height = 0;
      parts.push(tmd || gridToMd(t, await ocrCells(cv, t, opts, done, total))); done += t.cells.length;
    }
    parts.push(lay(rest)); md = parts.filter(Boolean).join('\n\n');
  }
  if (gray) gray.width = gray.height = 0;
  const hs = lines.map(l => l.y1 - l.y0).filter(h => h > 0);
  return { md, conf: data.confidence, tables: tables.length, textH: hs.length >= 3 ? median(hs) : null };
}

/* ================= PDF ================= */
/* ===== PDF có lớp chữ → dòng có toạ độ, đậm/nghiêng (từ tên font) ===== */
const famOf = nm => /mono|courier|consolas|menlo|lucida console/i.test(nm) ? 'mono' : /calibri/i.test(nm) ? 'Calibri' : /verdana/i.test(nm) ? 'Verdana' : /tahoma/i.test(nm) ? 'Tahoma' : /segoe/i.test(nm) ? 'Segoe UI' : /arial|helvet|liberation ?sans|dejavu ?sans|open ?sans|roboto|noto ?sans|sans|nimbus ?sans|gothic/i.test(nm) ? 'Arial' : /times|serif|georgia|garamond|cambria|palatino|minion|roman|nimbus ?rom|book/i.test(nm) ? 'Times New Roman' : '';
const hex2 = v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
/* màu chữ: lấy mẫu từ trang đã dựng — điểm mực (tối hơn nền) đậm nhất; chỉ trả về nếu khác đen đáng kể */
function inkColor(pg, x0, y0, x1, y1) {
  const { data, w, h } = pg; x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(w, Math.ceil(x1)); y1 = Math.min(h, Math.ceil(y1));
  if (x1 - x0 < 2 || y1 - y0 < 2) return '';
  const lum = [], px = []; let bg = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * w + x) * 4, l = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114; lum.push(l); px.push(i); if (l > bg) bg = l; }
  const idx = lum.map((l, k) => k).filter(k => lum[k] < bg - 90).sort((p, q) => lum[p] - lum[q]);
  if (idx.length < 6) return '';
  const take = idx.slice(0, Math.max(4, Math.round(idx.length * 0.3))); let r = 0, g = 0, b = 0;
  for (const k of take) { r += data[px[k]]; g += data[px[k] + 1]; b += data[px[k] + 2]; } r /= take.length; g /= take.length; b /= take.length;
  const chroma = Math.max(r, g, b) - Math.min(r, g, b), l = r * 0.299 + g * 0.587 + b * 0.114;
  if (chroma < 55 && l < 85) return '';             // đen/xám đậm: màu mặc định
  if (chroma < 55) return hex2(l) + hex2(l) + hex2(l); // xám nhạt
  return hex2(r) + hex2(g) + hex2(b);
}
/* vật tròn nhỏ ngay trước đầu dòng (dấu đầu dòng vẽ bằng đồ hoạ, không có trong lớp chữ) */
function bulletBefore(pg, x, ytop, ybot, lh) {
  const { data, w, h } = pg, rx0 = Math.max(0, Math.floor(x - lh * 3.2)), rx1 = Math.floor(x - lh * 0.2), ry0 = Math.max(0, Math.floor(ytop)), ry1 = Math.min(h, Math.ceil(ybot)), W = rx1 - rx0, H = ry1 - ry0;
  if (W < lh * 0.5 || H < 6) return false;
  let mn = 255, mx = 0; const g = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let xx = 0; xx < W; xx++) { const i = ((ry0 + y) * w + rx0 + xx) * 4, v = (data[i] * 77 + data[i + 1] * 151 + data[i + 2] * 28) >> 8; g[y * W + xx] = v; if (v < mn) mn = v; if (v > mx) mx = v; }
  if (mx - mn < 60) return false;
  const thr = (mn + mx) / 2; let x0 = W, x1 = -1, y0 = H, y1 = -1, cnt = 0;
  for (let y = 0; y < H; y++) for (let xx = 0; xx < W; xx++) if (g[y * W + xx] < thr) { cnt++; if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1, cy = (y0 + y1) / 2;
  return cnt >= lh * lh * 0.02 && cnt <= lh * lh * 0.6 && bw >= lh * 0.12 && bw <= lh * 0.75 && bh >= lh * 0.12 && bh <= lh * 0.75 && cy >= H * 0.3 && cy <= H * 0.9 && cnt >= bw * bh * 0.45 && bw / bh >= 0.5 && bw / bh <= 2.2 && x0 > 0 && y0 > 0 && x1 < W - 1 && y1 < H - 1;
}
/* pdf.js gộp cả dòng thành một mục chữ nên chữ màu giữa dòng bị lẫn: tách mục theo TỪ (dò khoảng trống mực trên ảnh trang), lấy màu từng từ;
   chỉ tách khi số từ dò được khớp số từ của chuỗi và có ít nhất hai màu khác nhau. */
function splitByColor(pg, it, sc, base) {
  const toks = it.s.trim().split(/\s+/);
  if (toks.length < 2 || it.s.length > 400) return null;
  const x0 = Math.max(0, Math.floor(it.x * sc)), x1 = Math.min(pg.w, Math.ceil((it.x + it.w) * sc)), y0 = Math.max(0, Math.floor((base - it.sz * 0.8) * sc)), y1 = Math.min(pg.h, Math.ceil((base + it.sz * 0.22) * sc));
  if (x1 - x0 < 8 || y1 - y0 < 4) return null;
  const { data, w } = pg, ink = new Uint8Array(x1 - x0);
  for (let x = x0; x < x1; x++) for (let y = y0; y < y1; y++) { const i = (y * w + x) * 4; if (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114 < 170) { ink[x - x0] = 1; break; } }
  const gapMin = Math.max(2, Math.round(it.sz * sc * 0.17)), words = []; let cur = null, gap = 0;
  for (let k = 0; k < ink.length; k++) { if (ink[k]) { if (cur && gap >= gapMin) { words.push(cur); cur = null; } if (!cur) cur = { a: k, b: k }; cur.b = k; gap = 0; } else gap++; }
  if (cur) words.push(cur);
  if (words.length !== toks.length) return null;
  const cols = words.map(wd => inkColor(pg, x0 + wd.a - 1, y0, x0 + wd.b + 2, y1));
  if (cols.every(c => c === cols[0])) return { common: cols[0] };
  const out = []; let k = 0;
  while (k < words.length) { let j = k; while (j + 1 < words.length && cols[j + 1] === cols[k]) j++; out.push({ s: toks.slice(k, j + 1).join(' '), x: (x0 + words[k].a) / sc, w: (words[j].b - words[k].a + 1) / sc, c: cols[k] }); k = j + 1; }
  return { parts: out };
}
async function pdfPageLines(page, tc, pg, skip) {
  try { await page.getOperatorList(); } catch { /* không bắt buộc */ }
  const [vx0, vy0, vx1, vy1] = page.view, W = vx1 - vx0, H = vy1 - vy0, cache = {}, sc = pg ? pg.sc : 1;
  const fstyle = fn => {
    if (fn in cache) return cache[fn];
    let r = { b: false, i: false, fam: '' };
    try { const nm = page.commonObjs.get(fn)?.name || ''; r = { b: /bold|black|heavy|semibold/i.test(nm), i: /italic|oblique/i.test(nm), fam: famOf(nm) }; } catch { }
    return cache[fn] = r;
  };
  const BUL = /[•●▪■‣⁃]/g, famN = {};
  const its = tc.items.filter(i => i.str && i.str.trim()).flatMap(i => {
    const sz = Math.hypot(i.transform[0], i.transform[1]) || i.height || 10, st = fstyle(i.fontName);
    const x = i.transform[4] - vx0, base = H - (i.transform[5] - vy0), str = i.str.replace(BUL, '•');
    if (st.fam) famN[st.fam] = (famN[st.fam] || 0) + str.length;
    const it0 = { s: str, x, base, w: i.width, sz, b: st.b, i: st.i, m: st.fam === 'mono', c: '' };
    if (!pg) return [it0];
    const sp = splitByColor(pg, it0, sc, base);
    if (sp && sp.parts) return sp.parts.map(q => ({ ...it0, s: q.s, x: q.x, w: q.w, c: q.c }));
    it0.c = sp ? sp.common : inkColor(pg, x * sc, (base - sz * 0.75) * sc, (x + i.width) * sc, (base + sz * 0.1) * sc);
    return [it0];
  }).filter(i => !(skip && skip(i)));
  its.sort((a, b) => a.base - b.base || a.x - b.x);
  const groups = [];
  for (const it of its) {
    const g = groups[groups.length - 1];
    if (g && Math.abs(g.base - it.base) <= Math.max(g.sz, it.sz) * 0.5) g.items.push(it);
    else groups.push({ base: it.base, sz: it.sz, items: [it] });
  }
  const hist = {}, lines = [];
  for (const g of groups) {
    g.items.sort((a, b) => a.x - b.x);
    const segs = []; let cur = null, end = null;
    for (const it of g.items) {
      const gap = end === null ? 0 : it.x - end;
      if (cur && gap > Math.max(it.sz * 3, W * 0.04)) { segs.push(cur); cur = null; }
      let sp = '';
      if (!cur) cur = { t: '', x0: it.x, x1: it.x, bc: 0, ic: 0, n: 0, sz: 0, runs: [] };
      else if (gap > it.sz * 0.2 && !/\s$/.test(cur.t) && !/^\s/.test(it.s)) { cur.t += ' '; sp = ' '; }
      cur.t += it.s; cur.x1 = it.x + it.w; end = cur.x1;
      cur.runs.push({ t: sp + it.s, b: it.b, i: it.i, c: it.c, m: it.m });
      const n = it.s.length; cur.n += n; cur.bc += it.b ? n : 0; cur.ic += it.i ? n : 0; cur.sz += it.sz * n;
    }
    segs.push(cur);
    segs.forEach(s => {
      s.t = s.t.trim(); s.b = s.bc / s.n > 0.6; s.i = s.ic / s.n > 0.6; s.sz = s.sz / s.n;
      if (s.runs.length) { s.runs[0].t = s.runs[0].t.replace(/^\s+/, ''); s.runs[s.runs.length - 1].t = s.runs[s.runs.length - 1].t.replace(/\s+$/, ''); }
      const k = Math.round(s.sz); hist[k] = (hist[k] || 0) + s.t.length;
    });
    const sz = Math.max(...segs.map(s => s.sz)), f0 = segs[0];
    if (pg && f0 && f0.t && !/^[•●○▪■\d]/.test(f0.t) && bulletBefore(pg, f0.x0 * sc, (g.base - sz * 0.85) * sc, (g.base + sz * 0.25) * sc, sz * sc)) { f0.t = '• ' + f0.t; f0.runs.unshift({ t: '• ', b: false, i: false, c: '', m: false }); }
    lines.push({ y0: g.base - sz * 0.85, y1: g.base + sz * 0.25, segs: segs.filter(s => s.t) });
  }
  const top = Object.entries(hist).sort((a, b) => b[1] - a[1])[0], fam = Object.entries(famN).filter(([k]) => k !== 'mono').sort((a, b) => b[1] - a[1])[0];
  return { lines: lines.filter(l => l.segs.length), body: top ? +top[0] : 10, W, H, items: its, fam: fam ? fam[0] : '' };
}

/* ================= Kiểm tra âm tiết tiếng Việt (vi-syllables.js + vi-data.js) ================= */
let viOk = false;
function viWordsReady() { if (window.VI && !VI.wordsReady() && globalThis.VI_WORDS) { try { VI.initWords(globalThis.VI_WORDS.words); } catch (e) { console.warn('vi-words:', e); } } return !!(window.VI && VI.wordsReady()); }
function viReady() { if (!viOk && window.VI && globalThis.VI_DATA) { try { VI.init(globalThis.VI_DATA.syllables); if (globalThis.VI_FREQ) VI.initFreq(globalThis.VI_FREQ.freq); viOk = VI.ready(); } catch (e) { console.error(e); } } return viOk; }
const mdTextMap = (md, fn) => md.split(/(<!--[\s\S]*?-->|<[^>]+>)/).map((x, i) => i % 2 ? x : fn(x)).join(''); // chỉ đụng vào chữ, giữ nguyên thẻ/chú thích
const mdPlainText = md => md.replace(/<!--[\s\S]*?-->|<[^>]+>/g, ' ');
const joinPages = (it, out, marks) => ((marks ? out.map(p => `<!-- Trang ${p.n} -->\n\n${p.md}`).join('\n\n') : out[0].md).trim() + '\n');
function viProcess(it, o) { // tự sửa âm tiết vô nghĩa (chỉ khi có ứng viên duy nhất) + đo chất lượng từng trang OCR
  it.viPage = {}; if (!viReady() || !it.md.trim()) return '';
  const marks = /<!--\s*Trang\s+\d+\s*-->/.test(it.md), pages = splitPages(it.md), log = [], out = []; let tot = 0, ok = 0; const low = [];
  for (const pg of pages) {
    let md = pg.md;
    if (it.ocrPages ? it.ocrPages.includes(pg.n) : it.isOcr) {
      if (!useAiOcr(o)) md = mdTextMap(md, x => { const r = VI.autoCorrect(x); r.changes.forEach(c => log.push({ page: pg.n, where: c.orig, fix: c.fixed, src: 'vi' })); return r.text; });
      const txt = mdPlainText(md), q = VI.validRatio(txt);
      it.viPage[pg.n] = { ratio: q.ratio, total: q.total, sym: VI.symbolSuspects(txt).length + VI.asciiSuspects(txt).length + VI.freqSuspects(txt).length, risky: /<table|\|/.test(md) || (md.match(/\d/g) || []).length >= 12 };
      tot += q.total; ok += q.valid; if (q.total >= 20 && q.ratio < 0.85) low.push(pg.n);
    }
    out.push({ n: pg.n, md });
  }
  if (log.length) { it.mdBeforeAI = it.mdBeforeAI || it.md; it.md = joinPages(it, out, marks); it.fixLog = [...(it.fixLog || []), ...log]; renderFixLog(it); }
  if (low.length) it.warn = ((it.warn || '') + ` Trang ${low.join(', ')} có nhiều âm tiết lạ – hãy soát lại.`).trim();
  return (log.length ? ` · tự sửa ${log.length} âm tiết` : '') + (tot >= 20 ? ` · chính tả ~${Math.round(ok / tot * 100)}%` : '');
}
function viMark(root) { // tô sáng trong Xem trước: âm tiết lạ (vàng) và ký hiệu đáng ngờ (đỏ); không đụng tới file xuất
  if (!viReady()) return;
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), nodes = []; let n, cnt = 0;
  while ((n = w.nextNode())) if (!n.parentElement.closest('pre,code,.math,mjx-container')) nodes.push(n);
  for (const node of nodes) {
    if (cnt > 1500) break;
    const t = node.nodeValue; if (t.length < 2) continue;
    viWordsReady(); const pairs = VI.asciiPairSuspects(t), fs = new Map(VI.freqSuspects(t).map(x => [x.start, x])), asc = VI.asciiSuspects(t), ascAt = new Set(asc.map(x => x.start));
    const ms = [...pairs.map(x => ({ s: x.start, e: x.end, c: 'vi-sus', tip: 'Mất dấu? Có thể là: ' + x.suggestion + ' (từ điển từ ghép)' })), ...VI.scan(t).map(x => ({ s: x.start, e: x.end, c: 'vi-sus', tip: x.suggestion ? 'Gợi ý: ' + x.suggestion : 'Âm tiết lạ – có thể OCR sai' })),
      ...asc.map(x => ({ s: x.start, e: x.end, c: 'vi-sus', tip: 'Chữ không dấu vô nghĩa – có thể OCR nhầm/mất dấu' + (fs.has(x.start) ? '. Có thể là: ' + fs.get(x.start).suggestions.join(', ') : '') })),
      ...[...fs.values()].filter(x => !ascAt.has(x.start)).map(x => ({ s: x.start, e: x.end, c: 'vi-soft', tip: 'Có thể mất dấu: ' + x.suggestions.join(', ') + ' (gợi ý theo tần suất, không chắc chắn)' })),
      ...VI.symbolSuspects(t).filter(x => !/ngoặc đơn/.test(x.reason)).map(x => ({ s: x.start, e: x.end, c: 'vi-sym', tip: x.reason }))].sort((a, b) => a.s - b.s || b.e - a.e);
    if (!ms.length) continue;
    const f = document.createDocumentFragment(); let at = 0;
    for (const m of ms) {
      if (m.s < at) continue; cnt++;
      if (m.s > at) f.append(t.slice(at, m.s));
      f.append(el('mark', { class: m.c, title: m.tip }, t.slice(m.s, m.e))); at = m.e;
    }
    if (at < t.length) f.append(t.slice(at));
    node.replaceWith(f);
  }
}
/* ================= Hình trong PDF → Word/HTML ================= */
const IMGS = new Map(); // id -> { bytes, mime, w, h, url }  (hình cắt từ trang PDF; md chỉ giữ thẻ <img data-img="id">)
const newImgId = () => 'i' + Math.random().toString(36).slice(2, 9);
const imgUrl = e => e.url || (e.url = URL.createObjectURL(new Blob([e.bytes], { type: e.mime })));
function imgDataUrl(e) { let b = ''; for (let i = 0; i < e.bytes.length; i += 8192) b += String.fromCharCode(...e.bytes.subarray(i, i + 8192)); return `data:${e.mime};base64,` + btoa(b); }
function resolveImgs(root) { root.querySelectorAll('img[data-img]').forEach(im => { const e = IMGS.get(im.getAttribute('data-img')); if (e) im.src = imgUrl(e); }); }

/* Vị trí các hình trên trang (điểm, gốc trên-trái): theo dõi ma trận biến đổi trong danh sách lệnh của pdf.js */
async function pdfImageBoxes(page, vp) {
  const OPS = pdfjsLib.OPS; let ol; try { ol = await page.getOperatorList(); } catch { return []; }
  const mul = (A, B) => [A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1], A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3], A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5]];
  const imgOps = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageXObjectRepeat, OPS.paintJpegXObject].filter(x => x !== undefined));
  let ctm = [1, 0, 0, 1, 0, 0]; const stack = [], boxes = [];
  ol.fnArray.forEach((fn, i) => {
    const a = ol.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform) ctm = mul(ctm, a);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (a && a[0]) ctm = mul(ctm, a[0]); }
    else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (imgOps.has(fn)) {
      const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => vp.convertToViewportPoint(ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]));
      boxes.push({ x0: Math.min(...pts.map(q => q[0])), x1: Math.max(...pts.map(q => q[0])), y0: Math.min(...pts.map(q => q[1])), y1: Math.max(...pts.map(q => q[1])) });
    }
  });
  const W = vp.width, H = vp.height, out = [];
  for (const b of boxes) {
    const w = b.x1 - b.x0, h = b.y1 - b.y0;
    if (w < 22 || h < 22 || w * h < W * H * 0.004) continue;            // biểu tượng nhỏ, đường kẻ
    if (w * h > W * H * 0.8) continue;                                    // ảnh phủ cả trang (bản scan): để OCR xử lý
    if (out.some(o => Math.abs(o.x0 - b.x0) < 3 && Math.abs(o.y0 - b.y0) < 3 && Math.abs(o.x1 - b.x1) < 3 && Math.abs(o.y1 - b.y1) < 3)) continue;
    out.push(b);
  }
  return out.sort((p, q) => p.y0 - q.y0 || p.x0 - q.x0);
}
/* Hình vector (biểu đồ, sơ đồ vẽ bằng nét): ý tưởng của Luka-Loop figure_detector – gom các nét vẽ thành cụm (dung sai 5pt), loại đường kẻ trang trí/nền/khung bảng/khung chữ,
   kéo thêm nhãn trục ngắn sát mép, ghép chú thích "Hình/Figure/Biểu đồ/Sơ đồ n", gộp mảnh cùng một chú thích. Trả về các hộp (toạ độ viewport scale 1) + số chữ nằm trong. */
const FIG_CAP = /^\s*(hình|hình ảnh|biểu đồ|sơ đồ|figure|fig\.?|chart|diagram|scheme)\s*\d+/i;
async function pdfVectorBoxes(page, vp, tc, avoid) {
  const OPS = pdfjsLib.OPS; let ol; try { ol = await page.getOperatorList(); } catch { return []; }
  const mul = (A, B) => [A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1], A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3], A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5]];
  const paint = new Set([OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].filter(x => x !== undefined));
  const W = vp.width, H = vp.height; let ctm = [1, 0, 0, 1, 0, 0], pend = null; const stack = [], items = [];
  const bboxOf = (ops, co) => { // hộp của đường dẫn (trước CTM) + số đoạn cong
    const P = []; let k = 0, curves = 0;
    for (const o of ops) {
      if (o === OPS.moveTo || o === OPS.lineTo) { P.push([co[k], co[k + 1]]); k += 2; }
      else if (o === OPS.curveTo) { P.push([co[k], co[k + 1]], [co[k + 2], co[k + 3]], [co[k + 4], co[k + 5]]); k += 6; curves++; }
      else if (o === OPS.curveTo2 || o === OPS.curveTo3) { P.push([co[k], co[k + 1]], [co[k + 2], co[k + 3]]); k += 4; curves++; }
      else if (o === OPS.rectangle) { P.push([co[k], co[k + 1]], [co[k] + co[k + 2], co[k + 1] + co[k + 3]]); k += 4; }
    }
    return P.length ? { P, curves } : null;
  };
  ol.fnArray.forEach((fn, i) => {
    const a = ol.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform) ctm = mul(ctm, a);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (a && a[0]) ctm = mul(ctm, a[0]); }
    else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (fn === OPS.constructPath) { const r = a && Array.isArray(a[0]) ? bboxOf(a[0], a[1]) : null; if (r) { const q = r.P.map(([x, y]) => vp.convertToViewportPoint(ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5])); const b = { x0: Math.min(...q.map(p => p[0])), x1: Math.max(...q.map(p => p[0])), y0: Math.min(...q.map(p => p[1])), y1: Math.max(...q.map(p => p[1])), cv: r.curves, n: 1 }; pend = pend ? { x0: Math.min(pend.x0, b.x0), x1: Math.max(pend.x1, b.x1), y0: Math.min(pend.y0, b.y0), y1: Math.max(pend.y1, b.y1), cv: pend.cv + b.cv, n: pend.n + 1 } : b; } }
    else if (fn === OPS.endPath) pend = null;
    else if (paint.has(fn) && pend) { items.push(pend); pend = null; }
  });
  const ok = items.filter(b => { const w = b.x1 - b.x0, h = b.y1 - b.y0; if (w * h > W * H * 0.7) return false; if (h <= 4 && w >= W * 0.62) return false; if (w <= 4 && h >= H * 0.45) return false; if (h <= 40 && b.y1 < 48) return false; if (b.y0 > H - 40 && h <= 28) return false; return !(avoid || []).some(t => b.x0 >= t.x0 - 3 && b.x1 <= t.x1 + 3 && b.y0 >= t.y0 - 3 && b.y1 <= t.y1 + 3); });
  if (ok.length < 4 || ok.length > 6000) return [];
  const T = 5, par = ok.map((_, i) => i), find = i => par[i] === i ? i : (par[i] = find(par[i]));
  ok.sort((p, q) => p.x0 - q.x0); const oks = ok.map((b, i) => ({ ...b, i }));
  for (let i = 0; i < oks.length; i++) for (let j = i + 1; j < oks.length && oks[j].x0 <= oks[i].x1 + T; j++) { const A = oks[i], B = oks[j]; if (B.y0 <= A.y1 + T && A.y0 <= B.y1 + T) { const x = find(i), y = find(j); if (x !== y) par[y] = x; } }
  const groups = {}; oks.forEach((b, i) => { (groups[find(i)] = groups[find(i)] || []).push(b); });
  let cands = Object.values(groups).map(g => ({ x0: Math.min(...g.map(b => b.x0)), x1: Math.max(...g.map(b => b.x1)), y0: Math.min(...g.map(b => b.y0)), y1: Math.max(...g.map(b => b.y1)), n: g.reduce((s, b) => s + b.n, 0), cv: g.reduce((s, b) => s + b.cv, 0), thin: g.filter(b => Math.min(b.x1 - b.x0, b.y1 - b.y0) <= 1.5).length, cnt: g.length }));
  // chữ của trang (toạ độ viewport)
  const tx = tc.items.filter(i => i.str && i.str.trim()).map(i => { const sz = Math.hypot(i.transform[0], i.transform[1]) || i.height || 10, [x, y] = vp.convertToViewportPoint(i.transform[4], i.transform[5]); return { s: i.str.trim(), x0: x, x1: x + i.width, y0: y - sz * 0.8, y1: y + sz * 0.2, sz }; });
  const caps = tx.filter(t => FIG_CAP.test(t.s));
  const inside = (b, t, m = 0) => (t.x0 + t.x1) / 2 >= b.x0 - m && (t.x0 + t.x1) / 2 <= b.x1 + m && (t.y0 + t.y1) / 2 >= b.y0 - m && (t.y0 + t.y1) / 2 <= b.y1 + m;
  const capOf = b => caps.find(c => c.x1 > b.x0 && c.x0 < b.x1 && ((c.y0 >= b.y1 - 14 && c.y0 - b.y1 <= 96) || (c.y1 <= b.y0 + 14 && b.y0 - c.y1 <= 68)));
  for (const b of cands) b.cap = capOf(b) || null;
  for (let ch = true; ch;) { ch = false; for (const b of cands) if (!b.cap) for (const s of cands) { if (!s.cap || s === b) continue; const gx = Math.max(b.x0, s.x0) - Math.min(b.x1, s.x1), ov = Math.min(b.y1, s.y1) - Math.max(b.y0, s.y0); if (gx <= 74 && ov >= 0.5 * Math.min(b.y1 - b.y0, s.y1 - s.y0) && Math.abs(b.y1 - s.y1) <= 40 && !tx.some(t => !FIG_CAP.test(t.s) && t.s.split(/\s+/).length > 3 && t.x0 > Math.min(b.x1, s.x1) && t.x1 < Math.max(b.x0, s.x0) && t.y0 < Math.max(b.y1, s.y1) && t.y1 > Math.min(b.y0, s.y0))) { b.cap = s.cap; ch = true; break; } } }
  cands = cands.filter(b => {
    const w = b.x1 - b.x0, h = b.y1 - b.y0, cap = b.cap;
    const words = tx.filter(t => inside(b, t)).reduce((s, t) => s + t.s.split(/\s+/).length, 0);
    if (!cap && (w < 42 || h < 42)) return false;
    if (cap && (w < 24 || h < 24)) return false;
    if (b.cnt < 3 && !cap) return false;                                   // hình/khung đơn giản
    if (b.thin >= b.cnt * 0.9 && b.cv < 3 && !cap) return false;           // chỉ toàn đường kẻ mảnh → lưới bảng
    if (b.cnt <= 4 && words >= 12) return false;                           // khung chữ
    if (words > 120 && !cap) return false;                                 // bảng/đoạn văn có nền
    if (words > 200) return false;
    return true;
  });
  // gộp mảnh cùng một chú thích hoặc chạm nhau
  for (let ch = true; ch;) { ch = false; outer: for (let i = 0; i < cands.length; i++) for (let j = i + 1; j < cands.length; j++) { const A = cands[i], B = cands[j]; const gx = Math.max(A.x0, B.x0) - Math.min(A.x1, B.x1), gy = Math.max(A.y0, B.y0) - Math.min(A.y1, B.y1), same = A.cap && A.cap === B.cap; if ((same && Math.max(gx, gy) <= 74) || (Math.max(gx, gy) <= 4)) { cands[i] = { x0: Math.min(A.x0, B.x0), x1: Math.max(A.x1, B.x1), y0: Math.min(A.y0, B.y0), y1: Math.max(A.y1, B.y1), n: A.n + B.n, cv: A.cv + B.cv, thin: A.thin + B.thin, cnt: A.cnt + B.cnt, cap: A.cap || B.cap }; cands.splice(j, 1); ch = true; break outer; } } }
  // nhãn trục: chữ ngắn (≤3 từ) sát mép khung
  for (const b of cands) for (let k = 0; k < 2; k++) for (const t of tx) { if (t.s.split(/\s+/).length > 3 || FIG_CAP.test(t.s) || inside(b, t)) continue; const cx = (t.x0 + t.x1) / 2, cy = (t.y0 + t.y1) / 2; const nearX = cx >= b.x0 - 4 && cx <= b.x1 + 4, nearY = cy >= b.y0 - 4 && cy <= b.y1 + 4; if ((nearX && (t.y0 >= b.y1 - 2 && t.y0 - b.y1 <= 16 || t.y1 <= b.y0 + 2 && b.y0 - t.y1 <= 14)) || (nearY && (b.x0 - t.x1 <= 16 && t.x1 <= b.x0 + 2 || t.x0 - b.x1 <= 16 && t.x0 >= b.x1 - 2))) { b.x0 = Math.min(b.x0, t.x0); b.x1 = Math.max(b.x1, t.x1); b.y0 = Math.min(b.y0, t.y0); b.y1 = Math.max(b.y1, t.y1); } }
  return cands.map(b => ({ x0: Math.max(0, b.x0 - 2), x1: Math.min(W, b.x1 + 2), y0: Math.max(0, b.y0 - 2), y1: Math.min(H, b.y1 + 2), vec: true }));
}
async function cropImg(cv, sc, b) { // cắt từ trang đã dựng: giữ đúng hiển thị (mặt nạ, xoay, cắt xén)
  const x0 = Math.max(0, Math.round(b.x0 * sc)), y0 = Math.max(0, Math.round(b.y0 * sc)), w = Math.min(cv.width - x0, Math.round((b.x1 - b.x0) * sc)), h = Math.min(cv.height - y0, Math.round((b.y1 - b.y0) * sc));
  if (w < 8 || h < 8) return null;
  const c = el('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(cv, x0, y0, w, h, 0, 0, w, h);
  const jpg = w * h > 250000, blob = await new Promise(r => c.toBlob(r, jpg ? 'image/jpeg' : 'image/png', 0.92)); c.width = c.height = 0;
  return blob ? { bytes: new Uint8Array(await blob.arrayBuffer()), mime: jpg ? 'image/jpeg' : 'image/png', w, h } : null;
}
async function pdfRenderPage(page) { // dựng trang một lần để lấy hình, bảng, màu chữ, dấu đầu dòng
  const vp = page.getViewport({ scale: 1 }), sc = Math.min(3, Math.max(1.5, 1500 / vp.width)), vps = page.getViewport({ scale: sc }), cv = el('canvas'); cv.width = Math.round(vps.width); cv.height = Math.round(vps.height);
  const g = cv.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
  await page.render({ canvasContext: g, viewport: vps }).promise;
  return { cv, sc, w: cv.width, h: cv.height, data: g.getImageData(0, 0, cv.width, cv.height).data };
}
async function pdfPageImages(page, pg, extra) { // → [{y0,y1,img:{id,x0,x1,w,h}}] để chèn vào dòng của trang
  const vp = page.getViewport({ scale: 1 }), rb = await pdfImageBoxes(page, vp), ar = b => (b.x1 - b.x0) * (b.y1 - b.y0), olap = (p, q) => Math.max(0, Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0)) * Math.max(0, Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0)), boxes = rb.concat((extra || []).filter(v => !rb.some(r => olap(v, r) >= ar(v) * 0.5))), out = [];
  for (const b of boxes) { const c = await cropImg(pg.cv, pg.sc, b); if (!c) continue; const id = newImgId(); IMGS.set(id, c); out.push({ y0: b.y0, y1: b.y1, img: { id, x0: b.x0, x1: b.x1, w: c.w, h: c.h } }); }
  return out;
}

/* Đầu/chân trang lặp lại (ý của Luka-Loop running_heads): hàng trên cùng (≤14% trang) và dưới cùng (≥88%) có cùng chữ (số → #) ở ≥2 trang khác trong ±8 trang, cùng độ cao ±3pt.
   Hàng toàn số (số trang) giữ phép thử "phải đổi giữa các trang" – nhãn số giống hệt nhau không tính. Trả về Map trang → [base y] của các hàng cần bỏ. */
async function pdfRunningHeads(pdf) {
  const N = pdf.numPages, rows = {};
  if (N < 3 || N > 600) return new Map();
  for (let n = 1; n <= N; n++) {
    const page = await pdf.getPage(n), tc = await page.getTextContent(), [vx0, vy0, vx1, vy1] = page.view, H = vy1 - vy0;
    const its = tc.items.filter(i => i.str && i.str.trim()).map(i => ({ s: i.str.trim(), x: i.transform[4], b: H - (i.transform[5] - vy0) })).sort((a, b) => a.b - b.b || a.x - b.x);
    const rs = [];
    for (const it of its) { const r = rs[rs.length - 1]; if (r && Math.abs(r.b - it.b) <= 3) r.t.push(it); else rs.push({ b: it.b, t: [it] }); }
    const pick = []; const top = rs.filter(r => r.b <= H * 0.14).slice(0, 2), bot = rs.filter(r => r.b >= H * 0.88).slice(-2);
    for (const r of [...top, ...bot]) { const raw = r.t.sort((a, b) => a.x - b.x).map(q => q.s).join(' ').replace(/\s+/g, ' '); if (raw.split(' ').length > 16) continue; pick.push({ b: r.b, raw, key: raw.replace(/\d+/g, '#') }); }
    rows[n] = pick; page.cleanup();
  }
  const out = new Map();
  for (let n = 1; n <= N; n++) for (const r of rows[n]) {
    const same = []; for (let m = Math.max(1, n - 8); m <= Math.min(N, n + 8); m++) if (m !== n) { const q = rows[m].find(x => x.key === r.key && Math.abs(x.b - r.b) <= 3); if (q) same.push(q); }
    if (same.length < 2) continue;
    if (r.key.replace(/[^A-Za-zÀ-ỹ]/g, '').length < 3 && same.every(q => q.raw === r.raw)) continue;
    (out.get(n) || out.set(n, []).get(n)).push(r.b);
  }
  return out;
}

/* ===== Máy chủ riêng: MinerU (Word giữ bố cục) và OCRmyPDF (PDF tìm kiếm được). Chỉ gọi khi người dùng điền địa chỉ + token ===== */
const srv = { url: () => store.get('dc_srv_url').replace(/\/+$/, ''), token: () => store.get('dc_srv_token') };
async function serverCall(it, path, fields, ext, label) {
  const url = srv.url(); if (!url) { flash(it, 'Chưa điền địa chỉ máy chủ (Tuỳ chọn & AI)'); return; }
  const f = it.file; if (!f || !(/pdf$/i.test(f.type) || /\.pdf$/i.test(f.name) || /^image\//.test(f.type))) { flash(it, 'Máy chủ chỉ nhận PDF hoặc ảnh'); return; }
  const fd = new FormData(); fd.append('file', f, f.name); Object.entries(fields).forEach(([k, v]) => fd.append(k, v));
  const m = it.ui.msg, old = [m.textContent, m.className]; m.className = 'msg'; m.textContent = label + '… (có thể mất vài phút)';
  try {
    const r = await fetch(url + path, { method: 'POST', headers: { Authorization: 'Bearer ' + srv.token() }, body: fd });
    if (!r.ok) { let t = ''; try { t = (await r.json()).detail; } catch { } throw new Error(t || 'HTTP ' + r.status); }
    const blob = await r.blob(), a = el('a', { href: URL.createObjectURL(blob), download: f.name.replace(/\.[^.]+$/, '') + ext }); document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    m.textContent = 'Đã tải ' + a.download;
  } catch (e) { m.className = 'msg err'; m.textContent = 'Máy chủ lỗi: ' + (e.message || e) + ' (kiểm tra địa chỉ, token và HTTPS/CORS)'; return; }
  setTimeout(() => { m.textContent = old[0]; m.className = old[1]; }, 5000);
}
async function convertPdf(file, ctx) {
  const { opts, progress } = ctx;
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const heads = opts.dropHeads !== false && opts.ocrMode !== 'force' ? await pdfRunningHeads(pdf).catch(() => new Map()) : new Map(); let nHeads = 0;
  const parts = [], pagePics = {}, ocrList = [], badLayer = [], famVotes = {}, metaTop = [], metaBot = [], metaL = [], metaR = [], metaBody = []; let metaPage = null; let ocrPages = 0, confSum = 0, confN = 0, lowPages = [], nTables = 0;
  for (let n = 1; n <= pdf.numPages; n++) {
    const base = (n - 1) / pdf.numPages, span = 1 / pdf.numPages;
    progress(base, `Trang ${n}/${pdf.numPages}`);
    const page = await pdf.getPage(n);
    let md = '';
    if (opts.ocrMode !== 'force') {
      const tc = await page.getTextContent();
      let pg = null, tbls = [];
      if (opts.keepImg) { try { pg = await pdfRenderPage(page); if (opts.tables) tbls = TBL.detect(pg.cv, { cov: 0.8 }).filter(t => t.nr >= 2 && t.nc >= 2); } catch (e) { console.warn('dựng trang PDF:', e.message); pg = null; } }
      const inTbl = i => pg && tbls.some(t => { const cx = i.x * pg.sc + i.w * pg.sc / 2, cy = (i.base - i.sz * 0.3) * pg.sc; return cx >= t.x0 - 2 && cx <= t.x1 + 2 && cy >= t.y0 - 2 && cy <= t.y1 + 2; });
      let vecs = []; if (pg) { try { const vp1 = page.getViewport({ scale: 1 }); vecs = await pdfVectorBoxes(page, vp1, tc, tbls.map(t => ({ x0: t.x0 / pg.sc, x1: t.x1 / pg.sc, y0: t.y0 / pg.sc, y1: t.y1 / pg.sc }))); } catch (e) { console.warn('hình vector:', e.message); } }
      const inVec = vecs.length ? (i => vecs.some(v => { const cx = i.x + i.w / 2, cy = i.base - i.sz * 0.3; return cx >= v.x0 && cx <= v.x1 && cy >= v.y0 && cy <= v.y1; })) : null;
      const hb = heads.get(n) || [], isHead = hb.length ? (i => hb.some(b => Math.abs(i.base - b) <= 3)) : null; if (hb.length) nHeads++;
      const pl = await pdfPageLines(page, tc, pg, tbls.length || isHead || inVec ? (i => (tbls.length && inTbl(i)) || (isHead && isHead(i)) || (inVec && inVec(i))) : null);
      const tblExt = [];
      if (pg) {
        try { pl.lines.push(...await pdfPageImages(page, pg, vecs)); } catch (e) { console.warn('hình PDF:', e.message); }
        for (const t of tbls) { // bảng có đường kẻ: lưới từ ảnh trang + chữ của lớp chữ → ô gộp suy ra từ chữ và đường kẻ
          const ws = tc.items.filter(i => i.str && i.str.trim()).map(i => { const hh = (Math.hypot(i.transform[0], i.transform[1]) || i.height || 10) * pg.sc, base = (page.view[3] - i.transform[5]) * pg.sc; return { t: i.str.trim(), x0: (i.transform[4] - page.view[0]) * pg.sc, x1: (i.transform[4] - page.view[0] + i.width) * pg.sc, y0: base - hh * 0.8, y1: base + hh * 0.2 }; })
            .filter(w => (w.x0 + w.x1) / 2 >= t.x0 - 2 && (w.x0 + w.x1) / 2 <= t.x1 + 2 && (w.y0 + w.y1) / 2 >= t.y0 - 2 && (w.y0 + w.y1) / 2 <= t.y1 + 4);
          const cl = tableFromLineCells(t, ws);
          pl.lines.push({ y0: t.y0 / pg.sc, y1: t.y1 / pg.sc, raw: cl && cl.some(c => c.text) ? gridToMd({ ...t, cells: cl }, cl.map(c => c.text), { html: true, sz: Math.round(median(ws.map(w => w.y1 - w.y0)) / pg.sc * 2) / 2 }) : '' });
          tblExt.push([t.x0 / pg.sc, t.x1 / pg.sc]);
        }
        pg.cv.width = pg.cv.height = 0;
      }
      if (pl.fam) famVotes[pl.fam] = (famVotes[pl.fam] || 0) + 1;
      if (pl.lines.length) { const tx = pl.lines.filter(l => l.segs && l.segs.length); const extL = [...tblExt.map(e => e[0]), ...pl.lines.filter(l => l.img).map(l => l.img.x0)], extR = [...tblExt.map(e => e[1]), ...pl.lines.filter(l => l.img).map(l => l.img.x1)]; if (tx.length || extL.length) { const ys = [...tx.map(l => l.y0), ...pl.lines.filter(l => l.raw || l.img).map(l => l.y0)]; if (ys.length) metaTop.push(Math.min(...ys)); const xs0 = tx.flatMap(l => l.segs.map(q => q.x0)).sort((a, b) => a - b), xs1 = tx.flatMap(l => l.segs.map(q => q.x1)).sort((a, b) => a - b); metaL.push(Math.min(xs0.length ? xs0[Math.floor(xs0.length * 0.1)] : 1e9, ...extL)); metaR.push(pl.W - Math.max(xs1.length ? xs1[Math.floor(xs1.length * 0.95)] : 0, ...extR)); } }
      metaBody.push(pl.body); metaPage = { w: pl.W, h: pl.H };
      md = layoutToMd(pl.lines, pl.W, { rich: opts.layout, keepBr: opts.keepBr, body: pl.body, pt: true });
    }
    let hasText = md.replace(/<[^>]+>|\s|[#\-]/g, '').length >= 25;
    if (hasText && opts.ocrMode === 'auto' && viReady()) { const q = VI.validRatio(mdPlainText(md)); if (q.total >= 20 && q.ratio < 0.85) { hasText = false; badLayer.push(n); } } // lớp chữ của PDF hỏng mã hoá → OCR lại
    if (opts.ocrMode === 'force' || (!hasText && opts.ocrMode === 'auto')) {
      progress(base, `Trang ${n}/${pdf.numPages}: đang OCR…`);
      const vp0 = page.getViewport({ scale: 1 });
      const scale = Math.min(4, Math.max(2, 3000 / Math.max(vp0.width, vp0.height)));
      const vp = page.getViewport({ scale });
      const cv = el('canvas'); cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
      const g = cv.getContext('2d', { willReadFrequently: true });
      g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
      await page.render({ canvasContext: g, viewport: vp }).promise;
      ocr.onProgress = f => progress(base + span * (0.15 + 0.85 * f), `Trang ${n}/${pdf.numPages}: OCR ${Math.round(f * 100)}%`);
      if (useAiOcr(opts)) progress(base + span * 0.2, `Trang ${n}/${pdf.numPages}: AI đang đọc…`);
      if (ocrPages < 30) pagePics[n] = await canvasPic(cv);
      const r = await ocrCanvas(cv, opts);
      ocr.onProgress = null; cv.width = cv.height = 0;
      md = r.md; ocrPages++; ocrList.push(n); nTables += r.tables || 0;
      if (r.conf != null) { confSum += r.conf; confN++; if (r.conf < 70) lowPages.push(n); }
    }
    page.cleanup();
    md = SCANCLEAN.strip(md);
    parts.push(`<!-- Trang ${n} -->\n\n${md}`.trim());
  }
  let info = `${pdf.numPages} trang`;
  if (ocrPages) info += ` · ${ocrPages} trang OCR` + (confN ? ` · độ tin cậy ~${Math.round(confSum / confN)}%` : ` (${opts.engine === 'gemini' ? 'Gemini' : 'Claude'})`);
  const warn = lowPages.length ? `Trang ${lowPages.join(', ')} OCR kém tin cậy – hãy soát lại (thử bật "Làm sạch ảnh", hoặc dùng chế độ AI).` : '';
  const text = parts.join('\n\n');
  const body = text.replace(/<!--.*?-->/g, '').trim();
  if (nTables) info += ` · ${nTables} bảng`;
  if (nHeads) info += ` · bỏ đầu/chân trang lặp ở ${nHeads} trang`;
  if (badLayer.length) info += ` · trang ${badLayer.join(', ')} lỗi mã hoá chữ → đã OCR lại`;
  const mdn = a => { const v = a.filter(x => isFinite(x)).sort((p, q) => p - q); return v.length ? v[v.length >> 1] : 0; }, famTop = Object.entries(famVotes).sort((a, b) => b[1] - a[1])[0];
  const meta = opts.keepImg && metaPage && metaBody.length ? { w: metaPage.w, h: metaPage.h, font: famTop ? famTop[0] : '', size: mdn(metaBody), mt: Math.max(20, mdn(metaTop) - 4), mb: Math.max(36, Math.min(72, mdn(metaTop) - 4)), ml: Math.max(20, mdn(metaL) - 2), mr: Math.max(20, mdn(metaR) - 2) } : null;
  return { pagePics, ocrPages: ocrList, md: text, info, meta, warn: body ? warn : 'Không trích được chữ nào. Thử chế độ "Luôn OCR mọi trang".' };
}

/* ================= Ảnh ================= */
// Tài liệu gần như không có chữ có dấu tiếng Việt (< 4% từ) mà đủ dài → coi là tiếng Anh
const VI_DIAC = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i;
function looksEnglish(md) {
  const toks = md.replace(/<[^>]+>/g, ' ').match(/\p{L}{2,}/gu) || []; if (toks.length < 25) return false;
  return toks.filter(t => VI_DIAC.test(t)).length / toks.length < 0.04;
}
async function convertImage(file, ctx) {
  let { opts } = ctx; const { progress } = ctx;
  progress(0.02, 'Đang đọc ảnh…');
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const m = Math.max(bmp.width, bmp.height);
  const k = m > 3600 ? 3600 / m : m < 1800 ? Math.min(2, 1800 / m) : 1;
  const cv = el('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(bmp, 0, 0, cv.width, cv.height);
  let src = bmp, straight = false; // ảnh chụp tờ giấy đặt trên nền: tìm 4 góc, nắn thẳng rồi mới OCR (chỉ khi chắc chắn; trang đã vừa khung thì giữ nguyên)
  if (opts.straighten && window.SCN) {
    progress(0.04, 'Đang nắn thẳng trang…');
    const det = SCN.detectQuad(cv), q = det.quad, area = Math.abs(q.reduce((s, p, i) => s + (p.x * q[(i + 1) % 4].y - q[(i + 1) % 4].x * p.y), 0)) / 2;
    if (det.found && det.conf >= 0.6 && area >= 0.15 && area <= 0.93) {
      const w = SCN.warp(cv, q, 3600), gw = w.getContext('2d', { willReadFrequently: true }), n = Math.max(w.width, w.height) < 1800 ? Math.min(2, 1800 / Math.max(w.width, w.height)) : 1;
      cv.width = Math.round(w.width * n); cv.height = Math.round(w.height * n); const g2 = cv.getContext('2d', { willReadFrequently: true }); g2.fillStyle = '#fff'; g2.fillRect(0, 0, cv.width, cv.height); g2.imageSmoothingQuality = 'high'; g2.drawImage(w, 0, 0, cv.width, cv.height);
      src = el('canvas'); src.width = w.width; src.height = w.height; src.getContext('2d').drawImage(w, 0, 0); w.width = w.height = 0; straight = true;
      // đã nắn: chuẩn hoá nền (bỏ bóng đổ/ô tô xám nhẹ) rồi để Tesseract tự nhị phân hoá; ngưỡng thích nghi của preprocess dễ làm hỏng ô tô xám
      const en = SCN.enhance(cv, 'gray'); cv.getContext('2d').drawImage(en, 0, 0, cv.width, cv.height); en.width = en.height = 0; opts = { ...opts, pre: false };
    }
  }
  let pic = null;
  {
    const k2 = Math.min(1, 1600 / Math.max(src.width, src.height)), c3 = el('canvas'); c3.width = Math.round(src.width * k2); c3.height = Math.round(src.height * k2);
    c3.getContext('2d').drawImage(src, 0, 0, c3.width, c3.height);
    const blob = await new Promise(r => c3.toBlob(r, 'image/jpeg', 0.85));
    pic = { data: new Uint8Array(await blob.arrayBuffer()), w: c3.width, h: c3.height };
  }
  const bmp2 = src; // giữ ảnh gốc (đã nắn nếu có) để có thể phóng lớn hơn khi chữ nhỏ
  ocr.onProgress = f => progress(0.1 + 0.9 * f, `OCR ${Math.round(f * 100)}%`);
  if (useAiOcr(opts)) progress(0.2, 'AI đang đọc…');
  let r = await ocrCanvas(cv, opts);
  if (!useAiOcr(opts) && !r.tables && r.textH && r.textH < 38) { // chữ nhỏ (không có bảng – bảng đọc theo từng ô, phóng lại làm hỏng): phóng để chữ cao ~46px (Tesseract đọc tốt nhất ở cỡ này; cách làm của sniplite/PaddleOCR là đưa mỗi dòng về một cỡ chuẩn) rồi đọc lại, chỉ nhận nếu tốt hơn
    const k2 = Math.min(3, 46 / r.textH), W2 = Math.round(cv.width * k2), H2 = Math.round(cv.height * k2);
    if (k2 >= 1.25 && W2 * H2 <= 2.4e7) {
      progress(0.6, 'Chữ nhỏ – đọc lại ở độ phân giải cao hơn…');
      const c2 = el('canvas'); c2.width = W2; c2.height = H2; const g2 = c2.getContext('2d', { willReadFrequently: true });
      g2.fillStyle = '#fff'; g2.fillRect(0, 0, W2, H2); g2.imageSmoothingQuality = 'high'; g2.drawImage(bmp2, 0, 0, W2, H2);
      const r2 = await ocrCanvas(c2, opts); c2.width = c2.height = 0;
      if (r2.conf != null && r2.conf >= r.conf) r = { ...r2, upscaled: Math.round(k2 * 10) / 10 };
    }
  }
  let langNote = '';
  if (!useAiOcr(opts) && /vie/.test(opts.lang || '') && /eng/.test(opts.lang || '') && looksEnglish(r.md)) { // tài liệu tiếng Anh: mô hình vie "bịa" dấu → đọc lại chỉ với eng, giữ bản tốt hơn
    progress(0.85, 'Nhận ra tài liệu tiếng Anh – đọc lại bằng mô hình tiếng Anh…');
    const r3 = await ocrCanvas(cv, { ...opts, lang: 'eng' });
    if (r3.md.trim() && r3.md.length >= r.md.length * 0.6) { /* độ tin cậy 2 mô hình không so được với nhau (mô hình vie tự tin cả khi bịa dấu) → chỉ cần đủ chữ */ r = { ...r3, upscaled: r.upscaled }; langNote = ' · tiếng Anh'; }
  }
  ocr.onProgress = null; cv.width = cv.height = 0; bmp2.close && bmp2.close(); if (src !== bmp) bmp.close && bmp.close();
  const ai = r.conf == null;
  return {
    md: SCANCLEAN.strip(r.md),
    info: ai ? `Ảnh · OCR bằng AI (${opts.engine === 'gemini' ? 'Gemini' : 'Claude'})` : `Ảnh OCR · độ tin cậy ~${Math.round(r.conf)}%` + (straight ? ' · đã nắn thẳng trang' : '') + langNote + (r.tables ? ` · ${r.tables} bảng` : '') + (r.upscaled ? ` · chữ nhỏ, phóng x${r.upscaled}` : ''),
    warn: !r.md.trim() ? 'Không nhận dạng được chữ.' : (!ai && opts.kind === 'free' ? 'Ghi chú/sơ đồ viết tay: Tesseract không đọc được chữ viết tay – hãy chọn công cụ AI trong Tuỳ chọn.' : (!ai && r.conf < 70 ? 'OCR kém tin cậy – hãy soát lại kỹ (hoặc dùng chế độ AI).' : '')),
    pics: pic ? [pic] : null, isOcr: true,
  };
}
async function convertMany(files, ctx) {
  const parts = [], pics = []; let low = 0, errs = [];
  for (const [i, f] of files.entries()) {
    const sub = (fr, label) => ctx.progress((i + fr) / files.length, `Ảnh ${i + 1}/${files.length}${label ? ': ' + label : ''}`);
    const r = await convertImage(f, { ...ctx, progress: sub });
    parts.push(`<!-- Trang ${i + 1} -->\n\n${r.md}`.trim());
    if (r.warn) low++;
    if (r.pics) pics.push(...r.pics);
  }
  return { isOcr: true, pics: pics.length ? pics : null, md: parts.join('\n\n'), info: `${files.length} ảnh`, warn: low ? `${low} ảnh OCR kém tin cậy hoặc trống – hãy soát lại.` : '' };
}

/* ================= Office & khác ================= */
async function convertDocx(file) {
  const r = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
  const doc = new DOMParser().parseFromString(r.value.replace(/<img[^>]*>/g, ''), 'text/html');
  doc.querySelectorAll('table').forEach(t => {
    t.querySelectorAll('td,th').forEach(c => {
      c.innerHTML = [...c.querySelectorAll('p')].length ? [...c.querySelectorAll('p')].map(p => p.innerHTML).filter(Boolean).join('<br>') : c.innerHTML;
    });
    const first = t.querySelector('tr');
    if (first) [...first.children].forEach(c => { if (c.tagName === 'TD') { const h = doc.createElement('th'); h.innerHTML = c.innerHTML; c.replaceWith(h); } });
  });
  return { md: htmlToMd(doc.body.innerHTML), info: 'Word (ảnh nhúng được bỏ qua)' };
}
async function convertSheet(file, isCsv) {
  const wb = isCsv ? XLSX.read(await readText(file), { type: 'string', cellDates: true })
                   : XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
  const out = wb.SheetNames.map(name => {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: '', blankrows: false });
    const t = rowsToMd(rows);
    return isCsv && wb.SheetNames.length === 1 ? t : `## ${name}\n\n${t || '*(trống)*'}`;
  });
  return { md: out.join('\n\n'), info: `${wb.SheetNames.length} sheet` };
}
const xmlDoc = s => new DOMParser().parseFromString(s, 'application/xml');
function dirOf(p) { return p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : ''; }
function resolvePath(base, rel) {
  const parts = (dirOf(base) + rel).split('/'), st = [];
  for (const p of parts) { if (p === '..') st.pop(); else if (p && p !== '.') st.push(p); }
  return st.join('/');
}
async function convertPptx(file) {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const num = s => +s.match(/(\d+)\.xml$/)[1];
  const slides = Object.keys(zip.files).filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => num(a) - num(b));
  const paraText = p => {
    let t = '';
    p.childNodes.forEach(c => {
      if (c.nodeName === 'a:r' || c.nodeName === 'a:fld') t += (c.getElementsByTagName('a:t')[0]?.textContent || '');
      else if (c.nodeName === 'a:br') t += ' ';
    });
    return t.trim();
  };
  const out = [];
  for (const [i, path] of slides.entries()) {
    const doc = xmlDoc(await zip.file(path).async('string'));
    let title = '', body = [];
    const walk = node => {
      for (const c of node.children) {
        const nm = c.nodeName;
        if (nm === 'p:sp') {
          const ph = c.getElementsByTagName('p:ph')[0], type = ph?.getAttribute('type') || '';
          if (['sldNum', 'ftr', 'dt', 'hdr'].includes(type)) continue;
          const ps = [...c.getElementsByTagName('a:p')].map(p => ({
            t: paraText(p), lvl: +(p.getElementsByTagName('a:pPr')[0]?.getAttribute('lvl') || 0),
            bu: !!(p.getElementsByTagName('a:buChar')[0] || p.getElementsByTagName('a:buAutoNum')[0]),
          })).filter(p => p.t);
          if (!ps.length) continue;
          if (type === 'title' || type === 'ctrTitle') title = title || ps.map(p => p.t).join(' ');
          else if (type === 'subTitle') body.push(ps.map(p => p.t).join('\n\n'));
          else body.push(ps.map(p => (type === 'body' || p.bu) ? '  '.repeat(p.lvl) + '- ' + p.t : p.t).join(type === 'body' || ps.every(p => p.bu) ? '\n' : '\n\n'));
        } else if (nm === 'p:graphicFrame') {
          const tbl = c.getElementsByTagName('a:tbl')[0];
          if (tbl) body.push(rowsToMd([...tbl.getElementsByTagName('a:tr')].map(tr => [...tr.getElementsByTagName('a:tc')].map(tc => [...tc.getElementsByTagName('a:p')].map(paraText).filter(Boolean).join(' ')))));
        } else if (nm === 'p:grpSp') walk(c);
      }
    };
    walk(doc.getElementsByTagName('p:spTree')[0] || doc);
    let notes = '';
    const relsF = zip.file(path.replace('slides/', 'slides/_rels/') + '.rels');
    if (relsF) {
      const rels = xmlDoc(await relsF.async('string'));
      const r = [...rels.getElementsByTagName('Relationship')].find(x => /notesSlide/.test(x.getAttribute('Type') || ''));
      const nf = r && zip.file(resolvePath(path, r.getAttribute('Target')));
      if (nf) {
        const nd = xmlDoc(await nf.async('string'));
        notes = [...nd.getElementsByTagName('p:sp')].filter(sp => sp.getElementsByTagName('p:ph')[0]?.getAttribute('type') === 'body')
          .flatMap(sp => [...sp.getElementsByTagName('a:p')].map(paraText)).filter(Boolean).join('\n');
      }
    }
    out.push(`<!-- Slide ${i + 1} -->\n\n## ${title || 'Slide ' + (i + 1)}\n\n${body.join('\n\n')}${notes ? `\n\n> **Ghi chú:** ${notes.replace(/\n/g, '\n> ')}` : ''}`.trim());
  }
  return { md: out.join('\n\n---\n\n'), info: `${slides.length} slide` };
}
async function convertEpub(file) {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const cont = xmlDoc(await zip.file('META-INF/container.xml').async('string'));
  const opfPath = cont.getElementsByTagName('rootfile')[0].getAttribute('full-path');
  const opf = xmlDoc(await zip.file(opfPath).async('string'));
  const man = {};
  [...opf.getElementsByTagName('item')].forEach(i => man[i.getAttribute('id')] = i.getAttribute('href'));
  const title = opf.getElementsByTagName('dc:title')[0]?.textContent || '';
  const parts = [title ? `# ${title}` : ''];
  for (const ir of opf.getElementsByTagName('itemref')) {
    const href = man[ir.getAttribute('idref')]; if (!href) continue;
    const f = zip.file(decodeURIComponent(resolvePath(opfPath, href))); if (!f) continue;
    parts.push(htmlToMd(await f.async('string')));
  }
  return { md: parts.filter(Boolean).join('\n\n'), info: 'EPUB' };
}
async function convertZip(file, ctx) {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const names = Object.keys(zip.files).filter(n => !zip.files[n].dir && !/(^|\/)(__MACOSX|\.DS_Store)/.test(n)).slice(0, 200);
  const out = [], skipped = [];
  for (const [i, n] of names.entries()) {
    ctx.progress(i / names.length, `${i + 1}/${names.length}: ${n}`);
    const f = new File([await zip.files[n].async('blob')], n.split('/').pop());
    try {
      const r = await convertFile(f, { ...ctx, depth: (ctx.depth || 0) + 1, progress: () => {} });
      out.push(`# ${n}\n\n${r.md}`);
    } catch { skipped.push(n); }
  }
  return { md: out.join('\n\n---\n\n'), info: `${out.length} file`, warn: skipped.length ? `Bỏ qua ${skipped.length} file không hỗ trợ: ${skipped.slice(0, 5).join(', ')}${skipped.length > 5 ? '…' : ''}` : '' };
}
async function convertXml(file, ext) {
  const txt = await readText(file);
  const doc = new DOMParser().parseFromString(txt, 'application/xml');
  const tag = n => doc.getElementsByTagName(n);
  const items = [...tag('item'), ...tag('entry')];
  if (items.length && (tag('rss')[0] || tag('feed')[0])) {
    const g = (it, n) => it.getElementsByTagName(n)[0];
    const head = (g(doc, 'title')?.textContent || '').trim();
    const md = items.map(it => {
      const t = g(it, 'title')?.textContent?.trim() || '(không tiêu đề)';
      const l = g(it, 'link'); const link = l?.getAttribute('href') || l?.textContent?.trim() || '';
      const d = g(it, 'description')?.textContent || g(it, 'content')?.textContent || g(it, 'summary')?.textContent || '';
      return `## ${link ? `[${t}](${link})` : t}\n\n${d ? htmlToMd(d) : ''}`;
    }).join('\n\n');
    return { md: (head ? `# ${head}\n\n` : '') + md, info: `${items.length} mục` };
  }
  return { md: '```xml\n' + txt.trim() + '\n```', info: 'XML' };
}
async function convertIpynb(file) {
  const nb = JSON.parse(await readText(file));
  const src = c => Array.isArray(c) ? c.join('') : (c || '');
  const lang = nb.metadata?.language_info?.name || 'python';
  const md = (nb.cells || []).map(c => {
    if (c.cell_type === 'markdown') return src(c.source);
    if (c.cell_type === 'code') {
      const outs = (c.outputs || []).map(o => src(o.text) || src(o.data?.['text/plain'])).filter(Boolean).join('\n');
      return '```' + lang + '\n' + src(c.source) + '\n```' + (outs ? '\n\nKết quả:\n\n```\n' + outs + '\n```' : '');
    }
    return src(c.source);
  }).join('\n\n');
  return { md, info: 'Notebook' };
}

/* ================= Dispatcher ================= */
const IMG_EXT = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'];
async function convertFile(file, ctx) {
  const ext = extOf(file.name);
  if (ext === 'pdf') return convertPdf(file, ctx);
  if (IMG_EXT.includes(ext) || (!ext && file.type.startsWith('image/'))) return convertImage(file, ctx);
  if (ext === 'docx') return convertDocx(file);
  if (['xlsx', 'xlsm', 'xls', 'ods'].includes(ext)) return convertSheet(file, false);
  if (['csv', 'tsv'].includes(ext)) return convertSheet(file, true);
  if (ext === 'pptx') return convertPptx(file);
  if (ext === 'epub') return convertEpub(file);
  if (ext === 'zip') { if ((ctx.depth || 0) > 1) throw new Error('zip lồng quá sâu'); return convertZip(file, ctx); }
  if (['html', 'htm', 'xhtml'].includes(ext)) return { md: htmlToMd(await readText(file)), info: 'HTML' };
  if (['xml', 'rss', 'atom'].includes(ext)) return convertXml(file, ext);
  if (ext === 'ipynb') return convertIpynb(file);
  if (ext === 'json') { const t = await readText(file); let p = t; try { p = JSON.stringify(JSON.parse(t), null, 2); } catch { } return { md: '```json\n' + p + '\n```', info: 'JSON' }; }
  if (['txt', 'md', 'markdown', 'log', 'text', 'rst', 'yml', 'yaml', 'ini'].includes(ext)) return { md: (await readText(file)).trim(), info: 'Văn bản' };
  if (['doc', 'ppt', 'rtf'].includes(ext)) throw new Error(`Định dạng .${ext} cũ chưa đọc được trực tiếp. Hãy mở bằng Word/PowerPoint rồi "Lưu thành" .docx/.pptx (hoặc xuất PDF) và thử lại.`);
  throw new Error(`Chưa hỗ trợ định dạng .${ext || '?'}`);
}

/* ================= Xuất file ================= */
// Lọc HTML không tin cậy (nội dung file/AI): bỏ script/iframe/form…, thuộc tính on*, và URL nguy hiểm (kể cả khi chèn ký tự ẩn như tab/xuống dòng).
// opt.keepStyle: giữ <style> và thuộc tính style (dành cho trang tóm tắt của AI, vốn hiển thị trong iframe sandbox).
const URL_ATTRS = /^(href|src|xlink:href|action|formaction|poster|background|ping)$/i;
function sanitize(doc, opt = {}) {
  doc.querySelectorAll('script,iframe,frame,frameset,object,embed,applet,link,meta,base,form' + (opt.keepStyle ? '' : ',style')).forEach(n => n.remove());
  doc.querySelectorAll('*').forEach(n => {
    [...n.attributes].forEach(a => {
      const name = a.name.toLowerCase();
      if (/^on/.test(name) || name === 'srcdoc' || (!opt.keepStyle && name === 'style')) { n.removeAttribute(a.name); return; }
      if (URL_ATTRS.test(name)) {
        const v = a.value.replace(/[\u0000-\u0020\u007f-\u00a0\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u2064\u3000\ufeff]+/g, '').toLowerCase();
        if (/^(javascript|vbscript|livescript):/.test(v) || (/^data:/.test(v) && !(name === 'src' && /^data:image\/(png|jpe?g|gif|webp);/.test(v)))) n.removeAttribute(a.name);
      }
    });
  });
}
/* ===== Công thức toán (LaTeX) =====
   AI xuất \( ... \) (trong dòng) và \[ ... \] (đứng riêng). Markdown sẽ "ăn" dấu \ và * _ nên phải gỡ ra trước khi marked.parse,
   rồi đặt lại thành <span class="math" data-tex=…>. Xem trước: MathJax vẽ SVG; Word/HTML: chèn ảnh (PNG/SVG) cùng bộ vẽ. */
const MATH_RE = /\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)/g;
function protectMath(md) {
  const store = [];
  const out = md.replace(MATH_RE, (m, d, i) => { store.push({ tex: (d ?? i).trim(), display: d !== undefined }); return '' + (store.length - 1) + ''; });
  return { md: out, store };
}
function restoreMath(doc, store) {
  if (!store.length) return;
  const w = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT), hits = [];
  while (w.nextNode()) if (w.currentNode.nodeValue.includes('')) hits.push(w.currentNode);
  for (const n of hits) {
    const frag = doc.createDocumentFragment();
    n.nodeValue.split(/(\d+)/).forEach(part => {
      const m = part.match(/^(\d+)$/);
      if (!m || !store[m[1]]) { if (part) frag.append(part); return; }
      const { tex, display } = store[m[1]], sp = doc.createElement('span');
      sp.className = display ? 'math math-display' : 'math'; sp.setAttribute('data-tex', tex); sp.setAttribute('data-display', display ? '1' : '0');
      sp.textContent = display ? '\\[' + tex + '\\]' : '\\(' + tex + '\\)';
      frag.append(sp);
    });
    n.replaceWith(frag);
  }
}
function mdToDom(md) {
  const { md: m2, store } = protectMath(md);
  const doc = new DOMParser().parseFromString(marked.parse(m2, { gfm: true }), 'text/html');
  sanitize(doc); restoreMath(doc, store); return doc;
}
const MATH = new Map(); let mjPromise = null;           // key 'D|I' + tex -> { node, svg, png, w, h }
const mathKey = sp => (sp.getAttribute('data-display') === '1' ? 'D' : 'I') + sp.getAttribute('data-tex');
function ensureMathJax() {
  if (window.MathJax && MathJax.tex2svgPromise) return MathJax.startup.promise;
  if (!mjPromise) mjPromise = new Promise((res, rej) => {
    window.MathJax = { tex: { inlineMath: [['\\(', '\\)']], displayMath: [['\\[', '\\]']] }, svg: { fontCache: 'none' }, startup: { typeset: false } };
    const sc = document.createElement('script'); sc.src = 'libs/mathjax/tex-svg.js'; sc.async = true;
    sc.onload = () => MathJax.startup.promise.then(res, rej); sc.onerror = () => { mjPromise = null; rej(new Error('Không tải được MathJax')); };
    document.head.append(sc);
  });
  return mjPromise;
}
async function mathSvg(tex, display) {
  const key = (display ? 'D' : 'I') + tex; let e = MATH.get(key); if (e && e.node) return e;
  await ensureMathJax();
  const node = await MathJax.tex2svgPromise(tex, { display }); let mml = ''; try { mml = MathJax.tex2mml(tex, { display }).replace(/\n\s*/g, ''); } catch { } node.querySelectorAll('mjx-assistive-mml').forEach(n => n.remove()); const svg = node.querySelector('svg'); // bỏ MathML ẩn (nếu để lại sẽ hiện chữ trùng lặp)
  e = { node, svg: svg ? svg.outerHTML : '', mml }; MATH.set(key, e); return e;
}
async function mathPng(key, e) { // SVG -> PNG (3x) + kích thước px ở cỡ chữ 16px
  if (e.png || !e.node) return;
  const host = document.createElement('div'); host.style.cssText = 'position:absolute;left:-9999px;top:0;font-size:16px;visibility:hidden'; host.append(e.node.cloneNode(true)); document.body.append(host);
  const svg = host.querySelector('svg'); if (!svg) { host.remove(); return; }
  const r = svg.getBoundingClientRect(), w = Math.max(2, Math.ceil(r.width)), h = Math.max(2, Math.ceil(r.height)); host.remove();
  const clone = new DOMParser().parseFromString(e.svg, 'image/svg+xml').documentElement;
  clone.setAttribute('width', w); clone.setAttribute('height', h); clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg'); clone.setAttribute('style', 'color:#000');
  const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone)); await img.decode();
  const k = 3, cv = document.createElement('canvas'); cv.width = w * k; cv.height = h * k;
  const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0, cv.width, cv.height);
  const blob = await new Promise(rs => cv.toBlob(rs, 'image/png')); e.png = new Uint8Array(await blob.arrayBuffer()); e.w = w; e.h = h;
}
async function mathPrepare(doc, wantPng) { // gọi trước khi xuất Word/HTML: dựng sẵn SVG/PNG cho mọi công thức
  const sp = [...doc.querySelectorAll('span.math[data-tex]')]; if (!sp.length) return;
  try {
    for (const s of sp) { const e = await mathSvg(s.getAttribute('data-tex'), s.getAttribute('data-display') === '1'); if (wantPng) await mathPng(mathKey(s), e); }
  } catch (err) { console.warn('Không dựng được công thức:', err.message); }
}
let mathPop = null;
const closeMathPop = () => { if (mathPop) { mathPop.remove(); mathPop = null; } };
function openMathPop(sp) { // bấm vào công thức trong Xem trước → sao chép LaTeX / MathML (dán vào Word: Alt+= rồi Ctrl+V)
  closeMathPop();
  const tex = sp.getAttribute('data-tex'), e = MATH.get(mathKey(sp)), r = sp.getBoundingClientRect();
  const mk = (label, val) => { const b = el('button', {}, ...ib('copy', label)); b.disabled = !val; b.onclick = async () => { await copyText(val); b.replaceChildren(...ib('check', 'Đã chép')); setTimeout(closeMathPop, 700); }; return b; };
  mathPop = el('div', { class: 'math-pop', role: 'dialog' }, el('code', {}, tex.length > 70 ? tex.slice(0, 67) + '…' : tex), el('div', { class: 'acts' }, mk('Sao chép LaTeX', tex), mk('Sao chép MathML', e && e.mml)));
  document.body.append(mathPop);
  const w = mathPop.offsetWidth; mathPop.style.left = Math.max(8, Math.min(window.scrollX + r.left, window.scrollX + document.documentElement.clientWidth - w - 8)) + 'px'; mathPop.style.top = (window.scrollY + r.bottom + 6) + 'px';
}
document.addEventListener('click', ev => { const sp = ev.target.closest && ev.target.closest('.preview-doc span.math[data-done]'); if (mathPop && mathPop.contains(ev.target)) return; if (sp) { ev.preventDefault(); openMathPop(sp); } else closeMathPop(); });
document.addEventListener('keydown', ev => { if (ev.key === 'Escape') closeMathPop(); });
function renderMathIn(root) { // xem trước: thay chữ LaTeX bằng SVG khi MathJax sẵn sàng
  const sp = [...root.querySelectorAll('span.math[data-tex]:not([data-done])')]; if (!sp.length) return;
  sp.forEach(s => mathSvg(s.getAttribute('data-tex'), s.getAttribute('data-display') === '1').then(e => { s.replaceChildren(e.node.cloneNode(true)); s.setAttribute('data-done', '1'); s.setAttribute('aria-label', s.getAttribute('data-tex')); s.title = 'Bấm để sao chép công thức'; }).catch(() => { }));
}
function mathRun(span) { // ảnh công thức cho Word (cỡ ~17px ≈ 13pt)
  const e = MATH.get(mathKey(span)); if (!e || !e.png) return null; const k = 17 / 16;
  return new docx.ImageRun({ data: e.png, transformation: { width: Math.max(4, Math.round(e.w * k)), height: Math.max(4, Math.round(e.h * k)) }, type: 'png' });
}
const HTML_CSS = `.math-display{display:block;text-align:center;margin:.7em 0;overflow-x:auto}.math svg{vertical-align:middle}
body{font:16px/1.6 "Times New Roman",serif;max-width:820px;margin:24px auto;padding:0 16px;color:#111}
table{border-collapse:collapse;margin:12px 0}td,th{border:1px solid #999;padding:4px 8px;vertical-align:top}th{background:#f0f0f0}
table[data-plain]{width:100%}table[data-plain] td{border:0}[data-indent]{text-indent:1.27cm}
pre,code{background:#f4f4f4;font-family:Consolas,monospace}pre{padding:10px;overflow:auto}blockquote{border-left:3px solid #ccc;margin-left:0;padding-left:12px;color:#444}`;
function htmlString(md, title) {
  const doc = mdToDom(md);
  doc.querySelectorAll('span.math[data-tex]').forEach(sp => { const e = MATH.get(mathKey(sp)); if (e && e.svg) sp.innerHTML = e.svg; });
  doc.querySelectorAll('img[data-img]').forEach(im => { const e = IMGS.get(im.getAttribute('data-img')); if (e) { im.src = imgDataUrl(e); im.setAttribute('style', `max-width:${Math.round((parseFloat(im.getAttribute('data-w')) || 1) * 100)}%;height:auto`); } });
  return `<!doctype html>\n<html lang="vi"><head><meta charset="utf-8"><title>${title.replace(/</g, '&lt;')}</title><style>${HTML_CSS}</style></head><body>\n${doc.body.innerHTML}\n</body></html>`;
}
function domToText(root) {
  const walk = (n, inPre) => {
    if (n.nodeType === 3) return inPre ? n.textContent : n.textContent.replace(/\s+/g, ' ');
    if (n.nodeType !== 1) return '';
    const tag = n.tagName, kids = () => [...n.childNodes].map(c => walk(c, inPre || tag === 'PRE')).join('');
    if (/^H[1-6]$|^P$|^BLOCKQUOTE$/.test(tag)) return '\n\n' + kids().trim() + '\n\n';
    if (tag === 'PRE') return '\n\n' + n.textContent.replace(/\n$/, '') + '\n\n';
    if (tag === 'UL' || tag === 'OL') return '\n' + [...n.children].map((li, i) => (tag === 'OL' ? `${i + 1}. ` : '• ') + walk(li, false).trim().replace(/\n+/g, '\n   ')).join('\n') + '\n';
    if (tag === 'LI') return kids();
    if (tag === 'TR') return [...n.children].map(c => c.textContent.trim().replace(/\s+/g, ' ')).join('\t') + '\n';
    if (tag === 'TABLE') return '\n\n' + [...n.querySelectorAll('tr')].map(tr => walk(tr, false)).join('') + '\n';
    if (tag === 'BR') return '\n';
    if (tag === 'HR') return '\n\n----\n\n';
    return kids();
  };
  return walk(root, false).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
function domTables(doc) {
  return [...doc.querySelectorAll('table')].map(t => [...t.querySelectorAll('tr')].map(tr => [...tr.children].map(c => c.textContent.trim())));
}

function picParas(pics) {
  const D = docx;
  return [new D.Paragraph({ children: [new D.PageBreak()] }), ...pics.map(p => {
    const k = Math.min(1, 600 / p.w, 880 / p.h);
    return new D.Paragraph({ alignment: D.AlignmentType.CENTER, children: [new D.ImageRun({ data: p.data, transformation: { width: Math.round(p.w * k), height: Math.round(p.h * k) }, type: 'jpg' })] });
  })];
}
function buildDocx(md, pics, meta) {
  const D = docx, doc = mdToDom(md);
  const PM = meta && meta.w && meta.h ? meta : null; // thông tin trang của PDF gốc: cỡ giấy, lề, phông, cỡ chữ
  const pgW = PM ? Math.round(Math.min(PM.w, PM.h) * 20) : 11906, pgH = PM ? Math.round(Math.max(PM.w, PM.h) * 20) : 16838, pgLand = PM ? PM.w > PM.h : false;
  const mL = PM ? Math.round(PM.ml * 20) : 1701, mR = PM ? Math.round(PM.mr * 20) : 850, mT = PM ? Math.round(PM.mt * 20) : 1134, mB = PM ? Math.round(PM.mb * 20) : 1134;
  const LAND = PM ? false : wideCols(doc) >= 9, TEXTW = PM ? Math.max(3000, (pgLand ? pgH : pgW) - mL - mR) : (LAND ? 15704 : 9355);
  const FONT = (PM && PM.font) || 'Times New Roman', BODY_PT = PM && PM.size ? PM.size : 13, numConfigs = []; let olCount = 0;
  const run = (text, st) => new D.TextRun({
    text, bold: st.b, italics: st.i, strike: st.s, font: st.code || st.mono ? 'Consolas' : undefined, size: st.sz ? Math.round(st.sz * 2) : undefined,
    color: st.link ? '0563C1' : (st.color || undefined), underline: st.link ? {} : undefined, highlight: st.hl ? 'yellow' : undefined,
    shading: st.code ? { type: D.ShadingType.CLEAR, fill: 'EEEEEE' } : undefined,
  });
  const inline = (node, st = {}) => {
    const out = [];
    node.childNodes.forEach(c => {
      if (c.nodeType === 3) { const t = c.textContent.replace(/\s+/g, ' '); if (t) out.push(run(t, st)); }
      else if (c.nodeType === 1) {
        const tag = c.tagName;
        if (tag === 'BR') out.push(new D.TextRun({ break: 1 }));
        else if (tag === 'SPAN' && c.classList.contains('math')) { const mr = mathRun(c); out.push(mr || run(c.textContent, st)); }
        else if (tag === 'SPAN' && (c.hasAttribute('data-c') || c.hasAttribute('data-f'))) out.push(...inline(c, { ...st, color: c.getAttribute('data-c') || st.color, mono: st.mono || c.getAttribute('data-f') === 'm' }));
        else if (tag === 'IMG') { const e = IMGS.get(c.getAttribute('data-img') || ''); if (e) { const base = st.imgW || TEXTW / 15, wpx = Math.max(8, Math.round(Math.min(1, parseFloat(c.getAttribute('data-w')) || 1) * base)); out.push(new D.ImageRun({ data: e.bytes, transformation: { width: wpx, height: Math.max(8, Math.round(wpx * e.h / e.w)) }, type: e.mime === 'image/png' ? 'png' : 'jpg' })); } }
        else if (tag === 'UL' || tag === 'OL' || tag === 'TABLE') { /* bỏ */ }
        else if (tag === 'A') {
          const kids = inline(c, { ...st, link: true }), href = c.getAttribute('href') || '';
          if (/^(https?:|mailto:)/i.test(href) && kids.length) out.push(new D.ExternalHyperlink({ children: kids, link: href }));
          else out.push(...kids);
        } else out.push(...inline(c, {
          ...st, b: st.b || tag === 'STRONG' || tag === 'B', i: st.i || tag === 'EM' || tag === 'I',
          s: st.s || tag === 'DEL' || tag === 'S', code: st.code || tag === 'CODE', hl: st.hl || tag === 'MARK',
        }));
      }
    });
    return out;
  };
  const trimRuns = r => r; // giữ nguyên
  const ALIGN = { left: D.AlignmentType.LEFT, center: D.AlignmentType.CENTER, right: D.AlignmentType.RIGHT, justify: D.AlignmentType.JUSTIFIED };
  const para = (node, extra = {}) => new D.Paragraph({
    children: inline(node, parseFloat(node.getAttribute('data-sz')) ? { sz: parseFloat(node.getAttribute('data-sz')) } : {}), spacing: { after: 120, ...(node.querySelector('span.math, img[data-img]') ? { line: 240, lineRule: D.LineRuleType.AUTO } : {}) }, alignment: ALIGN[node.getAttribute('align')] ?? ((m => m && m.textContent.trim() === node.textContent.trim())(node.querySelector('span.math-display')) ? D.AlignmentType.CENTER : undefined),
    ...extra, indent: { ...(extra.indent || {}), ...(node.hasAttribute('data-indent') ? { firstLine: 720 } : {}) },
  });
  const liRuns = li => {
    const out = [];
    li.childNodes.forEach(c => {
      if (c.nodeType === 1 && (c.tagName === 'UL' || c.tagName === 'OL')) return;
      if (c.nodeType === 1 && c.tagName === 'P') { if (out.length) out.push(new D.TextRun({ break: 1 })); out.push(...inline(c)); }
      else { const w = doc.createElement('span'); w.append(c.cloneNode(true)); out.push(...inline(w)); }
    });
    return out;
  };
  const list = (ul, lvl) => {
    const ordered = ul.tagName === 'OL', ref = ordered ? 'ol' + (++olCount) : 'bullets', out = [];
    if (ordered) numConfigs.push({ reference: ref, levels: [{ level: 0, start: parseInt(ul.getAttribute('start')) || 1, format: D.LevelFormat.DECIMAL, text: '%1.', alignment: D.AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] });
    [...ul.children].filter(li => li.tagName === 'LI').forEach(li => {
      out.push(new D.Paragraph({ children: liRuns(li), numbering: { reference: ref, level: 0 }, indent: { left: 720 + 360 * lvl, hanging: 360 }, spacing: { after: 60 } }));
      li.childNodes.forEach(c => { if (c.nodeType === 1 && (c.tagName === 'UL' || c.tagName === 'OL')) out.push(...list(c, lvl + 1)); });
    });
    return out;
  };
  const border = { style: D.BorderStyle.SINGLE, size: 4, color: '999999' };
  const none = { style: D.BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  const table = t => {
    if (!t.hasAttribute('data-plain')) return tableDocx(t, { textW: TEXTW, font: PM ? FONT : undefined, sz: PM ? Math.round(BODY_PT * 2 * 0.95) : undefined });
    const rows = [...t.querySelectorAll('tr')]; if (!rows.length) return [];
    const plain = t.hasAttribute('data-plain');
    const n = Math.max(...rows.map(r => r.children.length));
    const ws = (t.getAttribute('data-widths') || '').split(',').map(Number).filter(Boolean);
    const bd = plain ? none : border, tsz = n >= 10 ? BODY_PT * 0.78 : n >= 7 ? BODY_PT * 0.88 : 0;
    const ws2 = plain && ws.length === n ? ws : Array(n).fill(100 / n), sum2 = ws2.reduce((x, y) => x + y, 0), need = Array(n).fill(0);
    rows.forEach(tr => [...tr.children].forEach((c, i) => { const tok = c.textContent.split(/\s+/).reduce((m, x) => Math.max(m, x.length), 0); need[i] = Math.max(need[i] || 0, Math.ceil(tok * (tsz || BODY_PT) * 0.6 * 20 + 170)); }));
    const tw = fitColumns(ws2.map(x => Math.max(300, Math.round(x / sum2 * TEXTW))), need);
    return [new D.Table({
      width: { size: tw.reduce((x, y) => x + y, 0), type: D.WidthType.DXA }, columnWidths: tw, layout: D.TableLayoutType.FIXED,
      borders: { top: bd, bottom: bd, left: bd, right: bd, insideHorizontal: bd, insideVertical: bd },
      rows: rows.map(tr => new D.TableRow({
        tableHeader: !plain && !!tr.querySelector('th'),
        children: [...tr.children].map((c, i) => new D.TableCell({
          width: { size: tw[i] || Math.floor(TEXTW / n), type: D.WidthType.DXA },
          shading: c.tagName === 'TH' ? { type: D.ShadingType.CLEAR, fill: 'EDEDED' } : undefined,
          borders: plain ? { top: none, bottom: none, left: none, right: none } : undefined,
          margins: { top: plain ? 0 : 40, bottom: plain ? 0 : 40, left: 80, right: 80 },
          children: [new D.Paragraph({ children: inline(c, { ...(c.tagName === 'TH' ? { b: true } : {}), ...(tsz ? { sz: tsz } : {}), imgW: (tw[i] || TEXTW / n) / 15 - 12 }), alignment: ALIGN[c.getAttribute('align')], spacing: c.querySelector('img[data-img]') ? { after: 0, line: 240, lineRule: D.LineRuleType.AUTO } : plain ? { after: 0 } : undefined })],
        })),
      })),
    }), new D.Paragraph({ children: [] })];
  };
  const HL = [null, D.HeadingLevel.HEADING_1, D.HeadingLevel.HEADING_2, D.HeadingLevel.HEADING_3, D.HeadingLevel.HEADING_4, D.HeadingLevel.HEADING_5, D.HeadingLevel.HEADING_6];
  const blocks = (parent, ind = 0) => {
    const out = [];
    parent.childNodes.forEach(c => {
      if (c.nodeType === 8) { const m = c.textContent.match(/^\s*Trang\s+(\d+)/); if (m && +m[1] > 1) out.push(new D.Paragraph({ children: [new D.PageBreak()] })); return; }
      if (c.nodeType === 3) { if (c.textContent.trim()) out.push(new D.Paragraph({ children: [run(c.textContent.trim(), {})], indent: { left: ind } })); return; }
      if (c.nodeType !== 1) return;
      const tag = c.tagName;
      if (/^H[1-6]$/.test(tag)) out.push(new D.Paragraph({ heading: HL[+tag[1]], children: inline(c, parseFloat(c.getAttribute('data-sz')) ? { sz: parseFloat(c.getAttribute('data-sz')) } : {}), alignment: ALIGN[c.getAttribute('align')], indent: { left: ind } }));
      else if (tag === 'P') out.push(para(c, { indent: { left: ind } }));
      else if (tag === 'UL' || tag === 'OL') out.push(...list(c, 0));
      else if (tag === 'TABLE') out.push(...table(c));
      else if (tag === 'PRE') c.textContent.replace(/\n$/, '').split('\n').forEach(l => out.push(new D.Paragraph({ children: [new D.TextRun({ text: l, font: 'Consolas', size: 20 })], spacing: { after: 0 }, shading: { type: D.ShadingType.CLEAR, fill: 'F2F2F2' } })));
      else if (tag === 'BLOCKQUOTE') out.push(...blocks(c, ind + 540));
      else if (tag === 'HR') out.push(new D.Paragraph({ border: { bottom: { style: D.BorderStyle.SINGLE, size: 6, color: '888888', space: 1 } }, children: [] }));
      else out.push(...blocks(c, ind));
    });
    return out;
  };
  const children = blocks(doc.body);
  if (pics && pics.length) children.push(...picParas(pics));
  const hs = (id, size) => ({ id, name: id.replace('Heading', 'Heading '), basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: FONT, size, bold: true, color: '000000' }, paragraph: { spacing: { before: 240, after: 120 }, keepNext: true } });
  return new D.Document({
    creator: 'DocConverter',
    styles: {
      default: { document: { run: { font: FONT, size: Math.round(BODY_PT * 2) }, paragraph: { spacing: { line: PM ? 276 : 300 } } } },
      paragraphStyles: [hs('Heading1', 32), hs('Heading2', 30), hs('Heading3', 28), hs('Heading4', 26), hs('Heading5', 26), hs('Heading6', 26)],
    },
    numbering: { config: [{ reference: 'bullets', levels: [{ level: 0, format: D.LevelFormat.BULLET, text: '•', alignment: D.AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] }, ...numConfigs] },
    sections: [{ properties: { page: PM ? { size: { width: pgW, height: pgH, ...(pgLand ? { orientation: D.PageOrientation.LANDSCAPE } : {}) }, margin: { top: mT, bottom: mB, left: mL, right: mR } } : LAND ? { size: { width: 11906, height: 16838, orientation: D.PageOrientation.LANDSCAPE }, margin: { top: 567, bottom: 567, left: 567, right: 567 } } : { size: { width: 11906, height: 16838 }, margin: { top: 1134, bottom: 1134, left: 1701, right: 850 } } }, children: children.length ? children : [new D.Paragraph('')] }],
  });
}

const FORMATS = {
  md:   { ext: 'md',   mime: 'text/markdown' },
  mdraw: { ext: 'md',  mime: 'text/markdown' },
  txt:  { ext: 'txt',  mime: 'text/plain' },
  html: { ext: 'html', mime: 'text/html' },
  json: { ext: 'json', mime: 'application/json' },
  docx30: { ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  docx: { ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  xlsx: { ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  csv:  { ext: 'csv',  mime: 'text/csv' },
};
async function exportBlob(md, fmt, name, pics, meta) {
  const F = FORMATS[fmt];
  if (['docx', 'docx30', 'html'].includes(fmt) && /\\[\[(]/.test(md)) await mathPrepare(mdToDom(md), fmt !== 'html');
  const mk = (data, mime = F.mime) => new Blob([data], { type: mime + ';charset=utf-8' });
  if (fmt === 'md') return mk(md.replace(/<img data-img="([^"]+)"([^>]*)>/g, (m, id, rest) => { const e = IMGS.get(id); return e ? `<img src="${imgDataUrl(e)}"${rest}>` : m; })); // md có format: nhúng hình dạng data URL
  if (fmt === 'mdraw') return mk(toPlainMd(md));
  if (fmt === 'html') return mk(htmlString(md, name));
  if (fmt === 'txt') return mk(domToText(mdToDom(md).body));
  if (fmt === 'json') return mk(JSON.stringify({ name, convertedAt: new Date().toISOString(), markdown: md, text: domToText(mdToDom(md).body) }, null, 2));
  if (fmt === 'docx') return docx.Packer.toBlob(buildDocx(md, pics, meta));
  if (fmt === 'docx30') return docx.Packer.toBlob(ND.build(md, ND.PRESETS[$('#ndSz').value] || ND.PRESETS['27'], pics));
  const dom = mdToDom(md);
  let tl = [...dom.querySelectorAll('table:not([data-plain])')]; if (!tl.length) tl = [...dom.querySelectorAll('table')];
  let tables = tl.map(tableAoa);
  if (!tables.length) tables = [{ aoa: domToText(dom.body).split('\n').map(l => [l]), merges: [] }];
  if (fmt === 'csv') {
    const csv = tables.map(t => XLSX.utils.sheet_to_csv(XLSX.utils.aoa_to_sheet(t.aoa))).join('\n\n');
    return new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
  }
  const wb = XLSX.utils.book_new();
  tables.forEach((t, i) => { const ws = XLSX.utils.aoa_to_sheet(t.aoa); if (t.merges.length) ws['!merges'] = t.merges; XLSX.utils.book_append_sheet(wb, ws, 'Bảng ' + (i + 1)); });
  return new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], { type: F.mime });
}
function saveBlob(blob, filename) {
  const a = el('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}


/* ===== Chế độ xem/sửa "dễ đọc": thẻ HTML bố cục <-> ký hiệu ngắn gọn (chuyển đổi hai chiều) ===== */
const unesc = x => x.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const h2 = x => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/\*\*([^*]+?)\*\*/g, '<b>$1</b>').replace(/\*([^*]+?)\*/g, '<i>$1</i>');
const inl2 = x => unesc(x.replace(/<\/?b>/g, '**').replace(/<\/?i>/g, '*'));
function toEdit(md) {
  const mk = { left: '<', center: '^', right: '>' };
  md = md.replace(/<table data-plain="1" data-widths="([\d,]+)"><tbody>([\s\S]*?)<\/tbody><\/table>/g, (m, w, body) => {
    const rows = [...body.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(r => [...r[1].matchAll(/<td align="(\w+)">([\s\S]*?)<\/td>/g)].map(c => (mk[c[1]] || '<') + inl2(c[2].replace(/<br\s*\/?>/g, ' ↵ '))));
    return '{bảng ' + w + '}\n' + rows.map(r => r.join(' ¦ ')).join('\n') + '\n{hết bảng}';
  });
  return md.replace(/<p((?: align="\w+")?(?: data-indent="1")?)>([\s\S]*?)<\/p>/g, (m, attrs, inner) => {
    const al = (attrs.match(/align="(\w+)"/) || [])[1], tk = [];
    if (al) tk.push({ center: 'giữa', right: 'phải', justify: 'đều', left: 'trái' }[al] || 'trái');
    if (/data-indent/.test(attrs)) tk.push('thụt');
    if (!tk.length) tk.push('p');
    return tk.map(t => `{${t}}`).join('') + ' ' + inl2(inner).replace(/<br\s*\/?>/g, '\n');
  });
}
function fromEdit(t) {
  const al = { '<': 'left', '^': 'center', '>': 'right' };
  t = t.replace(/\{bảng ([\d,]+)\}\n([\s\S]*?)\n\{hết bảng\}/g, (m, w, body) =>
    `<table data-plain="1" data-widths="${w}"><tbody>` + body.split('\n').map(r => '<tr>' + r.split(' ¦ ').map(c => {
      const a = al[c[0]]; return `<td align="${a || 'left'}">${h2(a ? c.slice(1) : c).replace(/ ↵ /g, '<br>')}</td>`;
    }).join('') + '</tr>').join('') + '</tbody></table>');
  const AL = { 'giữa': 'center', 'phải': 'right', 'đều': 'justify', 'trái': 'left' };
  return t.split(/\n{2,}/).map(b => {
    const m = b.match(/^((?:\{(?:giữa|phải|đều|trái|thụt|p)\})+)[ \t]?([\s\S]*)$/); if (!m) return b;
    const tk = [...m[1].matchAll(/\{(.+?)\}/g)].map(x => x[1]);
    const a = tk.map(x => AL[x]).find(Boolean);
    return `<p${a ? ` align="${a}"` : ''}${tk.includes('thụt') ? ' data-indent="1"' : ''}>${m[2].split('\n').map(h2).join('<br>')}</p>`;
  }).join('\n\n').replace(/&lt;(span data-c="[0-9a-fA-F]{6}"|span data-f="m"|\/span|img data-img="\w+" data-w="[\d.]+" alt="[^"<>]*")&gt;/g, '<$1>'); // các thẻ hình/màu do PDF sinh ra đi qua bản chữ chỉnh sửa mà không bị escape
}

function toPlainMd(md) { // Markdown thuần: bỏ thẻ HTML bố cục, bảng đầu trang → các đoạn theo từng cột
  md = md.replace(/<table(?![^>]*data-plain)[\s\S]*?<\/table>/g, m => '\n\n' + rowsToMd(tableAoa(new DOMParser().parseFromString(m, 'text/html').querySelector('table')).aoa) + '\n\n');
  let e = toEdit(md);
  e = e.replace(/\{bảng [\d,]+\}\n([\s\S]*?)\n\{hết bảng\}/g, (m, body) => {
    const rows = body.split('\n').map(r => r.split(' ¦ ').map(c => c.replace(/^[<^>]/, '').replace(/ ↵ /g, '  \n').trim()));
    const nc = Math.max(...rows.map(r => r.length)), out = [];
    for (let k = 0; k < nc; k++) { const ls = rows.map(r => r[k]).filter(Boolean); if (ls.length) out.push(ls.join('  \n')); }
    return out.join('\n\n');
  });
  e = e.replace(/^(?:\{(?:giữa|phải|đều|trái|thụt|p)\})+ ?/gm, '').replace(/<mark>([\s\S]*?)<\/mark>/g, '==$1==');
  let pg = 0; e = e.replace(/<!--\s*Trang\s+\d+\s*-->\n*/g, () => (pg++ ? '\n---\n\n' : ''));
  return e.replace(/<!--[\s\S]*?-->/g, '').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/* ================= UI ================= */
const items = []; let running = false, uid = 0;
const getOpts = () => ({
  ocrMode: $('#ocrMode').value, lang: $('#lang').value, pre: $('#pre').checked, keepBr: $('#keepBr').checked,
  tables: $('#tables').checked, keepImg: $('#keepImg').checked, dropHeads: $('#dropHeads').checked, aiMode: $('#aiMode').value, clean: $('#clean').checked, straighten: $('#straighten').checked, kind: $('#docKind').value, embed: $('#embed').checked, engine: $('#engine').value, layout: $('#layout').checked, aiKey: $('#aiKey').value.trim(), aiModel: $('#aiModel').value.trim(),
});
const curFmt = () => $('#fmt').value;

const isImg = f => IMG_EXT.includes(extOf(f.name)) || (f.type || '').startsWith('image/');
function makeItem(file, files, focus) {
  const it = { id: ++uid, file, files, srcFiles: files || (isImg(file) ? [file] : null), focus, status: 'wait', md: '', info: '', warn: '', error: '' };
  it.node = renderItem(it); items.push(it); $('#list').append(it.node);
}
function addFiles(files, o = {}) {
  files = [...files];
  const imgs = files.filter(isImg).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if ((o.merge || $('#merge').checked) && imgs.length >= 2) {
    makeItem({ name: o.name || `Gộp ${imgs.length} ảnh`, size: imgs.reduce((t, f) => t + f.size, 0) }, imgs, o.focus);
    files = files.filter(f => !isImg(f));
  }
  files.forEach(f => makeItem(f, null, o.focus));
  $('#bar').classList.remove('hidden');
  runQueue();
}

/* ===== Khung "Văn bản": chỉ chữ thuần; mọi sửa đổi được ánh xạ ngược vào bản có định dạng (it.md) ===== */
function plainMap(md) {
  let out = '', i = 0, inTable = 0, pipeLine = false, atLineStart = true; const map = [], n = md.length;
  const push = (ch, src, len) => { if (ch === '\n' && (out === '' || out.endsWith('\n\n'))) return; out += ch; map.push([src, len]); }; // gọn: tối đa 1 dòng trống liên tiếp
  while (i < n) {
    const c = md[i];
    if (c === '<') {
      if (md.startsWith('<!--', i)) { const e = md.indexOf('-->', i); i = e < 0 ? n : e + 3; continue; }
      const m = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/.exec(md.slice(i, i + 400));
      if (m) {
        const closing = !!m[1], tag = m[2].toLowerCase(), end = i + m[0].length;
        if (tag === 'table') inTable += closing ? -1 : 1;
        if (tag === 'br') push(pipeLine ? ' ' : '\n', -1, 0);
        else if (closing && (tag === 'td' || tag === 'th')) { if (!/^\s*<\/tr>/.test(md.slice(end, end + 12))) push('\t', -1, 0); }
        else if (closing && tag === 'tr') push('\n', -1, 0);
        i = end; continue;
      }
    }
    if (c === '&') { const m = /^&(amp|lt|gt|nbsp);/.exec(md.slice(i, i + 7)); if (m) { push({ amp: '&', lt: '<', gt: '>', nbsp: ' ' }[m[1]], i, m[0].length); i += m[0].length; atLineStart = false; continue; } }
    if (inTable && (c === '\n' || c === '\r')) { i++; continue; }
    if (c === '\n') { push('\n', i, 1); i++; atLineStart = true; pipeLine = false; continue; }
    if (atLineStart) {
      const rest = md.slice(i, i + 200); let m;
      if ((m = /^#{1,6}[ \t]+/.exec(rest))) { i += m[0].length; atLineStart = false; continue; }
      if (rest[0] === '|') {
        const le = md.indexOf('\n', i), line = md.slice(i, le < 0 ? n : le);
        if (/^\|[\s|:\-]+\|?\s*$/.test(line) && /-/.test(line)) { i += line.length + (le < 0 ? 0 : 1); continue; }
        pipeLine = true;
      }
    }
    atLineStart = false;
    if (c === '*' && md[i + 1] === '*') { i += 2; continue; }
    if (pipeLine && c === '|') {
      while (out.endsWith(' ') && map[map.length - 1][0] >= 0) { out = out.slice(0, -1); map.pop(); }
      const lead = out === '' || out.endsWith('\n'), tail = /^\|\s*(\n|$)/.test(md.slice(i, i + 60));
      if (!lead && !tail) push('\t', -1, 0);
      i++; while (md[i] === ' ') i++; continue;
    }
    if (pipeLine && c === '\\' && md[i + 1] === '|') { push('|', i, 2); i += 2; continue; }
    push(c, i, 1); i++;
  }
  return { text: out, map };
}
function applyPlainEdit(md, oldTxt, map, newTxt) {
  let a = 0; const L = Math.min(oldTxt.length, newTxt.length);
  while (a < L && oldTxt[a] === newTxt[a]) a++;
  let eo = oldTxt.length, en = newTxt.length;
  while (eo > a && en > a && oldTxt[eo - 1] === newTxt[en - 1]) { eo--; en--; }
  const ins = newTxt.slice(a, en), real = [];
  for (let k = a; k < eo; k++) if (map[k][0] >= 0) real.push(k);
  let start, end;
  if (real.length) { start = map[real[0]][0]; const l = map[real[real.length - 1]]; end = l[0] + l[1]; }
  else {
    const prev = a > 0 ? map[a - 1] : null, next = a < map.length ? map[a] : null, pc = a > 0 ? oldTxt[a - 1] : '\n';
    if (prev && prev[0] >= 0 && pc !== '\n' && pc !== '\t') start = end = prev[0] + prev[1];
    else if (next && next[0] >= 0) start = end = next[0];
    else if (prev && prev[0] >= 0) start = end = prev[0] + prev[1];
    else return eo > a ? md : null;
  }
  const cut = md.slice(start, end);
  if (/<\/?(t[dhr]|table|tbody|thead)\b|<!--/i.test(cut) || (/\n/.test(cut) && /^\s*\|/m.test(cut))) return null; // không sửa xuyên qua ô bảng
  let rep = ins.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (/\n/.test(rep)) rep = rep.replace(/\n+/g, md.lastIndexOf('<p', start) > md.lastIndexOf('</p>', start) ? '<br>' : '\n\n');
  return md.slice(0, start) + rep + md.slice(end);
}
function refreshTa(it) { it.plain = plainMap(it.md); it.ui.ta.value = it.plain.text; it.ui.taMd.value = toEdit(it.md); }
function onPlainInput(it) {
  const ta = it.ui.ta, caret = ta.selectionStart, old = it.plain;
  const nm = applyPlainEdit(it.md, old.text, old.map, ta.value);
  if (nm === null) { ta.value = old.text; try { ta.setSelectionRange(caret, caret); } catch { } flash(it, 'Không sửa xuyên qua nhiều ô bảng được – hãy sửa trong từng ô.'); return; }
  it.md = nm; it.plain = plainMap(nm);
  if (it.plain.text !== ta.value) { ta.value = it.plain.text; try { ta.setSelectionRange(caret, caret); } catch { } }
  it.ui.taMd.value = toEdit(it.md); refreshPreview(it); showNd(it);
}
function renderItem(it) {
  const ta = el('textarea', { class: 'src', spellcheck: 'false' });
  const taMd = el('textarea', { class: 'src hidden', spellcheck: 'false' });
  ta.addEventListener('input', () => onPlainInput(it));
  taMd.addEventListener('input', () => { it.md = fromEdit(taMd.value); it.plain = plainMap(it.md); ta.value = it.plain.text; refreshPreview(it); showNd(it); });
  const pv = el('div', { class: 'pv preview-doc hidden' });
  const tabTx = el('button', { class: 'on', onclick: () => tab('text') }, ...ib('file', 'Văn bản'));
  const tabPv = el('button', { onclick: () => tab('pv') }, ...ib('eye', 'Xem trước'));
  const tabAdv = el('button', { onclick: () => tab('md') }, ...ib('code', 'Markdown + bố cục'));
  const sourceImage = el('img', { class: 'source-image', alt: 'Ảnh gốc' });
  const sourcePreview = el('div', { class: 'source-preview preview-doc' });
  const sourceLabel = el('span', { class: 'source-file-name' });
  const sourceCount = el('span', { class: 'source-count' });
  const sourcePrev = el('button', { onclick: () => showOriginal(it, -1) }, ...ib('chevron-left', 'Trước'));
  const sourceNext = el('button', { onclick: () => showOriginal(it, 1) }, 'Sau', ic('chevron-right'));
  const sourceReview = el('section', { class: 'source-review hidden' },
    el('div', { class: 'source-review-header' }, el('h3', {}, 'Đối chiếu ảnh gốc và bản xem trước'), el('div', { class: 'source-controls' }, sourcePrev, sourceCount, sourceNext)),
    el('div', { class: 'source-compare-grid' },
      el('div', { class: 'source-pane' }, el('h4', {}, 'Ảnh gốc'), sourceLabel, sourceImage),
      el('div', { class: 'source-pane' }, el('h4', {}, 'Xem trước'), sourcePreview)));
  const sourceBtn = el('button', { disabled: !it.srcFiles, onclick: () => toggleOriginal(it) }, ...ib('image', 'Xem lại ảnh gốc'));
  const tab = name => {
    tabTx.classList.toggle('on', name === 'text'); tabPv.classList.toggle('on', name === 'pv'); tabAdv.classList.toggle('on', name === 'md');
    ta.classList.toggle('hidden', name !== 'text'); taMd.classList.toggle('hidden', name !== 'md'); pv.classList.toggle('hidden', name !== 'pv');
    it.ui.hint.textContent = name === 'md' ? 'Ký hiệu bố cục: {giữa} {phải} {đều} = căn lề · {thụt} = thụt đầu dòng · {p} = đoạn nguyên văn · **đậm** · *nghiêng* · {bảng…} = bảng đầu trang không viền (ô bắt đầu bằng < ^ > = căn trái/giữa/phải, ¦ ngăn cột).' : 'Chỉ chữ thuần – định dạng (căn lề, bảng, in đậm…) vẫn được giữ khi tải Word/Markdown. Không sửa xuyên qua nhiều ô bảng; cần xem ký hiệu bố cục thì mở tab "Markdown + bố cục".';
    if (name === 'pv') refreshPreview(it, true);
  };
  it.ui = {
    badge: el('span', { class: 'badge' }, 'Chờ'),
    bar: el('i'), msg: el('div', { class: 'msg' }),
    prog: el('div', { class: 'prog' }),
    ta, taMd, pv, tab, sourceImage, sourcePreview, sourceLabel, sourceCount, sourcePrev, sourceNext, sourceReview, sourceBtn,
    dl30: el('button', { class: 'primary', onclick: () => download(it, 'docx30') }, ...ib('file', 'Word chuẩn thể thức')),
    dlRaw: el('button', { class: 'primary', onclick: () => download(it, 'docx') }, ...ib('file', 'Word gốc (raw)')),
    dl: el('button', { onclick: () => download(it, curFmt()) }, 'Tải xuống'),
    cpTxt: el('button', { class: 'primary copybtn', title: 'Sao chép toàn bộ văn bản (đúng như đang hiển thị ở tab Văn bản)', onclick: async e => { const b = e.currentTarget, keep = [...b.childNodes].map(n => n.cloneNode(true)); await copyText(it.plain ? it.plain.text : plainMap(it.md).text); setBtn(b, 'check', 'Đã sao chép'); setTimeout(() => b.replaceChildren(...keep), 1600); } }, ...ib('copy', 'Sao chép văn bản')),
    dlMdRaw: el('button', { class: 'dl', title: 'Markdown sạch, không có thẻ HTML', onclick: () => download(it, 'mdraw') }, ...ib('download', 'Tải .md thuần')),
    dlMdFmt: el('button', { class: 'dl', title: 'Markdown có thẻ HTML giữ bố cục (căn giữa, bảng, đậm…)', onclick: () => download(it, 'md') }, ...ib('download', 'Tải .md có format')),
    result: el('div', { class: 'hidden' }),
    nd: el('div', { class: 'msg nd hidden' }),
    dlSum: el('button', { onclick: () => makeSummary(it) }, ...ib('palette', 'Tóm tắt trực quan')),
    dlRev: el('button', { onclick: () => reviewIt(it) }, ...ib('search', 'AI soát chỗ có thể lỗi')),
    dlFix: el('button', { onclick: () => polish(it) }, ...ib('wand', 'AI sửa lỗi OCR')),
    dlImg: el('button', { title: 'Lưu ảnh gốc vào thư viện ảnh (điện thoại) hoặc tải về (máy tính)', onclick: () => saveToPhotos(it.srcFiles) }, ...ib('save', 'Lưu ảnh gốc')),
    dlSrvWord: el('button', { title: 'Gửi lên máy chủ riêng của bạn: MinerU dựng lại bảng, công thức, bố cục rồi xuất Word', onclick: () => serverCall(it, '/convert', { format: 'docx' }, '.docx', 'MinerU đang dựng Word') }, ...ib('file', 'Word chất lượng cao (máy chủ)')),
    dlSrvPdf: el('button', { title: 'Gửi lên máy chủ riêng của bạn: OCRmyPDF thêm lớp chữ ẩn vào PDF/ảnh scan', onclick: () => serverCall(it, '/scan-pdf', { deskew: '1' }, '-scan.pdf', 'OCRmyPDF đang tạo PDF tìm kiếm được') }, ...ib('file', 'PDF tìm kiếm được (máy chủ)')),
    dlScan: el('button', { title: 'Mở trình quét: nắn thẳng trang, lọc màu, xuất file PDF scan (có thể kèm lớp chữ để tìm kiếm)', onclick: () => window.scnAddShots && window.scnAddShots(it.srcFiles) }, ...ib('file', 'Lưu bản scan PDF')),
    review: el('div', { class: 'hidden' }),
    sum: el('div', { class: 'hidden' }),
    hint: el('div', { class: 'msg' }, 'Chỉ chữ thuần – định dạng (căn lề, bảng, in đậm…) vẫn được giữ khi tải Word/Markdown. Không sửa xuyên qua nhiều ô bảng; cần xem ký hiệu bố cục thì mở tab "Markdown + bố cục".'),
  };
  it.ui.prog.append(it.ui.bar);
  // Giao diện gọn: một hàng việc chính + mục "Khác" gập lại cho phần còn lại
  const wordGoal = () => { try { return ND.analyze(it.md).hasHead ? 'docx30' : 'docx'; } catch { return 'docx'; } };
  it.ui.dlWord = el('button', { class: 'primary', title: 'Tải file Word giữ định dạng (công văn có quốc hiệu/tiêu ngữ thì dùng thể thức chuẩn)', onclick: () => download(it, wordGoal()) }, ...ib('file', 'Tải Word'));
  setBtn(it.ui.dlRaw, 'file', 'Word giữ nguyên bố cục'); setBtn(it.ui.dl30, 'file', 'Word chuẩn thể thức (công văn)');
  it.ui.dlRaw.classList.remove('primary'); it.ui.dl30.classList.remove('primary'); it.ui.cpTxt.classList.remove('primary', 'copybtn'); it.ui.cpTxt.classList.add('copybtn');
  const fmtSel = el('select', { 'aria-label': 'Định dạng khác' }, ...[...$('#fmt').options].map(o => el('option', { value: o.value }, o.textContent)));
  fmtSel.value = curFmt();
  const dlOther = el('button', { onclick: () => download(it, fmtSel.value) }, ...ib('download', 'Tải'));
  it.ui.dl = dlOther; it.ui.fmtSel = fmtSel;
  const copyMd = el('button', { onclick: async () => { await copyText(toPlainMd(it.md)); flash(it, 'Đã sao chép Markdown thuần'); } }, ...ib('copy', 'Sao chép Markdown'));
  const redo = el('button', { onclick: () => { it.status = 'wait'; it.error = ''; sync(it); runQueue(); } }, ...ib('refresh', 'Đọc lại (OCR lại)'));
  const more = el('details', { class: 'more' }, el('summary', {}, 'Khác: Markdown, AI, định dạng khác…'),
    el('div', { class: 'more-grid' },
      el('h4', {}, 'Word & định dạng khác'), ...(srv.url() ? [it.ui.dlSrvWord, it.ui.dlSrvPdf] : []), it.ui.dlRaw, it.ui.dl30, el('div', { class: 'more-fmt' }, fmtSel, dlOther),
      el('h4', {}, 'Markdown'), it.ui.dlMdRaw, it.ui.dlMdFmt, copyMd, tabAdv,
      el('h4', {}, 'AI (cần API key)'), it.ui.dlFix, it.ui.dlRev, it.ui.dlSum,
      el('h4', {}, 'Quản lý'), ...(it.srcFiles ? [it.ui.dlImg] : []), redo));
  const rbar = el('div', { class: 'rbar' }, it.ui.dlWord, ...(it.srcFiles ? [it.ui.dlScan] : []), it.ui.cpTxt, el('span', { class: 'spacer' }),
    el('div', { class: 'tabs view-tabs' }, tabTx, tabPv, sourceBtn));
  const documentPanel = el('main', { class: 'document-panel' },
    el('div', { class: 'document-canvas' }, ta, taMd, pv), it.ui.hint, it.ui.nd, it.ui.review, it.ui.sum);
  it.ui.result.append(rbar, documentPanel, sourceReview, more);
  tab('text');
  return el('div', { class: 'card result-card' },
    el('div', { class: 'file-h result-head' }, el('span', { class: 'name' }, it.file.name), el('span', { class: 'badge' }, fmtSize(it.file.size)), it.ui.badge,
      el('button', { class: 'x', title: 'Bỏ file này khỏi danh sách', 'aria-label': 'Xoá', onclick: () => { if (it.ui.sourceUrl) URL.revokeObjectURL(it.ui.sourceUrl); items.splice(items.indexOf(it), 1); it.node.remove(); summary(); } }, '✕')),
    it.ui.prog, it.ui.msg, it.ui.result);
}
function flash(it, t) { const m = it.ui.msg, o = m.textContent, c = m.className; m.className = 'msg'; m.textContent = t; setTimeout(() => { m.textContent = o; m.className = c; }, 1500); }
function originalPages(it) {
  if (it.srcFiles?.length) return it.srcFiles.map(file => ({ label: file.name, blob: file }));
  if (it.pagePics) return Object.entries(it.pagePics).sort((a,b) => Number(a[0])-Number(b[0])).map(([n,p]) => ({ label: `Trang ${n}`, blob: new Blob([p.data], { type: 'image/jpeg' }) }));
  return [];
}
function showOriginal(it, delta = 0) {
  const u = it.ui, pages = originalPages(it); if (!pages.length) return;
  u.sourceIndex = ((u.sourceIndex || 0) + delta + pages.length) % pages.length;
  const item = pages[u.sourceIndex];
  if (u.sourceUrl) URL.revokeObjectURL(u.sourceUrl);
  u.sourceUrl = URL.createObjectURL(item.blob); u.sourceImage.src = u.sourceUrl;
  u.sourceLabel.textContent = item.label; renderPreviewInto(it, u.sourcePreview);
  u.sourceCount.textContent = `${u.sourceIndex + 1} / ${pages.length}`;
  u.sourcePrev.disabled = pages.length < 2; u.sourceNext.disabled = pages.length < 2;
}
function toggleOriginal(it) {
  const u = it.ui, opening = u.sourceReview.classList.contains('hidden');
  u.sourceReview.classList.toggle('hidden', !opening); u.sourceBtn.classList.toggle('on', opening);
  if (opening) { showOriginal(it); u.sourceReview.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
  else if (u.sourceUrl) { URL.revokeObjectURL(u.sourceUrl); u.sourceUrl = null; }
}
function renderPreviewInto(it, target) {
  try {
    const doc = mdToDom(it.md), body = el('div', { class: 'preview-content' });
    body.innerHTML = doc.body.innerHTML;
    body.querySelectorAll('a[href]').forEach(a => { // không để bấm link làm mất trang kết quả
      if (/^(https?:|mailto:|#)/i.test(a.getAttribute('href') || '')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; } else a.removeAttribute('href');
    });
    let wide = false;
    body.querySelectorAll('table:not([data-plain])').forEach(t => { // bảng nhiều cột: cuộn ngang thay vì bóp ô
      if (tableGrid(t).nc >= 9) { wide = true; t.classList.add('wide'); const w = el('div', { class: 'table-scroll' }); t.replaceWith(w); w.append(t); }
    });
    if (wide) body.classList.add('has-wide');
    if (!body.textContent.trim() && it.md.trim()) body.append(el('pre', {}, it.plain ? it.plain.text : '')); // không bao giờ để khung trống nếu có chữ
    if (document.getElementById('viMark')?.checked && (it.isOcr || (it.ocrPages && it.ocrPages.length))) viMark(body);
    resolveImgs(body);
    target.replaceChildren(body); renderMathIn(body);
  } catch (e) { target.textContent = e.message; }
}
function refreshPreview(it, now) {
  const u = it.ui, cmp = u.sourceReview && !u.sourceReview.classList.contains('hidden');
  if (!now && u.pv.classList.contains('hidden') && !cmp) return;
  renderPreviewInto(it, u.pv); if (cmp) renderPreviewInto(it, u.sourcePreview);
}
function sync(it) {
  const u = it.ui, s = it.status;
  u.badge.className = 'badge ' + (s === 'done' ? (it.warn ? 'warn' : 'ok') : s === 'error' ? 'err' : '');
  u.badge.textContent = { wait: 'Chờ', run: 'Đang xử lý', done: 'Xong', error: 'Lỗi' }[s];
  u.prog.classList.toggle('hidden', s !== 'run');
  u.result.classList.toggle('hidden', s !== 'done');
  if (u.sourceBtn) u.sourceBtn.disabled = !originalPages(it).length;
  if (s === 'done') {
    refreshTa(it); refreshPreview(it, true); if (!u.sourceReview.classList.contains('hidden')) showOriginal(it); showNd(it); u.msg.className = 'msg' + (it.warn ? ' warn' : '');
    if (it.focus) { it.focus = false; it.node.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    u.msg.textContent = [it.info, it.warn].filter(Boolean).join(' — ');
  }
  if (s === 'error') { u.msg.className = 'msg err'; u.msg.textContent = it.error; }
  updateDlLabels(); summary();
}
function showNd(it) {
  const on = it.status === 'done' && it.ui.nd;
  it.ui.nd.classList.toggle('hidden', !on);
  if (on) { try { if (!ND.analyze(it.md).hasHead) { it.ui.nd.classList.add('hidden'); return; } } catch { }
    try { const M = ND.analyze(it.md); it.ui.nd.textContent = 'Nhận diện thể thức (cho nút Word chuẩn) → ' + ND.summary(M); it.ui.nd.className = 'msg nd' + (M.hasHead && M.missing.length ? ' warn' : ''); } catch (e) { it.ui.nd.textContent = 'Không phân tích được: ' + e.message; } }
}
function updateDlLabels() {
  const f = curFmt();
  items.forEach(it => { showNd(it); });
  $('#dlAll').disabled = !items.some(i => i.status === 'done');
}
function summary() {
  const d = items.filter(i => i.status === 'done').length;
  $('#sum').textContent = items.length ? `${d}/${items.length} file đã xong` : '';
  if (!items.length) $('#bar').classList.add('hidden');
  updateDlLabels();
}
const outName = (it, f) => {
  const en = window.appI18n?.language === 'en';
  return `${baseName(it.file.name)}${f === 'docx30' ? (en ? ' - official format' : ' - chuan the thuc') : f === 'md' ? (en ? ' (formatted)' : ' (co format)') : ''}.${FORMATS[f].ext}`;
};
async function download(it, f) {
  const btns = [it.ui.dlWord, it.ui.dl30, it.ui.dlRaw, it.ui.dl, it.ui.dlMdRaw, it.ui.dlMdFmt];
  try {
    btns.forEach(b => b.disabled = true);
    saveBlob(await exportBlob(it.md, f, it.file.name, $('#embed').checked ? it.pics : null, it.meta), outName(it, f));
  } catch (e) { alert('Không xuất được: ' + e.message); } finally { btns.forEach(b => b.disabled = false); }
}
async function runQueue() {
  if (running) return; running = true;
  try {
    for (;;) {
      const it = items.find(i => i.status === 'wait'); if (!it) break;
      it.status = 'run'; sync(it); it.ui.msg.className = 'msg'; it.ui.msg.textContent = 'Bắt đầu…';
      const progress = (f, label) => { it.ui.bar.style.width = Math.round(f * 100) + '%'; if (label) it.ui.msg.textContent = label; };
      await sleep(30);
      try {
        const ctx = { opts: getOpts(), progress };
        const r = it.files ? await convertMany(it.files, ctx) : await convertFile(it.file, ctx);
        it.pics = r.pics || null; it.meta = r.meta || null; it.pagePics = r.pagePics || null; it.ocrPages = r.ocrPages || null; it.isOcr = !!r.isOcr; it.fixLog = []; it.mdBeforeAI = null; it.md = (r.md || '').trim() + '\n'; it.info = r.info || ''; it.warn = r.warn || ''; it.status = 'done';
        if (!r.md.trim() && !it.warn) it.warn = 'Kết quả trống.';
        const o = ctx.opts;
        if (it.isOcr || (it.ocrPages && it.ocrPages.length)) it.info += viProcess(it, o);
        if (o.engine !== 'tess' && o.aiKey && !useAiOcr(o) && (r.isOcr || (r.ocrPages && r.ocrPages.length)) && r.md.trim()) {
          it.status = 'run'; sync(it); progress(1, 'Tesseract xong – AI đang sửa chỗ sai…');
          const n = await aiFixIt(it, { ...o, skipClean: $('#viSkip').checked }, (k, t) => { it.ui.msg.textContent = `AI đang đối chiếu & sửa lỗi trang ${k + 1}/${t}…`; });
          it.status = 'done'; if (n.applied) it.info += ` · AI đã sửa ${n.applied} chỗ`; if (n.skipped) it.info += ` · bỏ qua AI ${n.skipped} trang sạch`; if (n.error) it.warn = (it.warn ? it.warn + ' ' : '') + 'AI chưa sửa được (' + n.error.slice(0, 110) + ') – giữ kết quả Tesseract; bấm "AI sửa lỗi OCR" để thử lại.';
        }
      } catch (e) { console.error(e); it.status = 'error'; it.error = e.message || String(e); }
      sync(it);
    }
  } finally { running = false; }
}

/* sự kiện */
const openAiCard = () => { $('#settings').open = true; $('#aiCard').scrollIntoView({ behavior: 'smooth' }); };
const drop = $('#drop'), pick = $('#pick');
pick.onchange = () => { addFiles(pick.files, { focus: items.length > 0 }); pick.value = ''; };
$('#moreBtn').onclick = () => pick.click();
window.addEventListener('dragover', e => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
window.addEventListener('drop', e => { if (e.defaultPrevented) return; if (e.dataTransfer?.files?.length) { e.preventDefault(); addFiles(e.dataTransfer.files, { focus: items.length > 0 }); } });
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => addFiles(e.dataTransfer.files));
window.addEventListener('paste', e => { const fs = [...(e.clipboardData?.files || [])]; if (fs.length) addFiles(fs); });
$('#fmt').onchange = updateDlLabels;
$('#docKind').onchange = () => { if ($('#docKind').value === 'free') { $('#embed').checked = true; if ($('#engine').value === 'tess') alert('Ghi chú/sơ đồ viết tay cần công cụ AI (Gemini hoặc Claude). Hãy chọn trong mục Tuỳ chọn → Công cụ OCR.'); } };
$('#clear').onclick = () => { items.length = 0; $('#list').innerHTML = ''; summary(); };
$('#dlAll').onclick = async () => {
  const zip = new JSZip(), btn = $('#dlAll'), used = new Set();
  btn.disabled = true; setBtn(btn, 'download', 'Đang nén…');
  try {
    for (const it of items.filter(i => i.status === 'done')) {
      for (const f of [...new Set(['docx', 'docx30', 'mdraw', 'md', curFmt()])]) {
        let n = outName(it, f), k = 1; const [b, e] = [n.replace(/\.[^.]+$/, ''), n.match(/\.[^.]+$/)[0]];
        if (used.has(n)) continue;
        while (used.has(n)) n = `${b} (${k++})${e}`;
        used.add(n); zip.file(n, await exportBlob(it.md, f, it.file.name, $('#embed').checked ? it.pics : null, it.meta));
      }
    }
    saveBlob(await zip.generateAsync({ type: 'blob' }), 'converted.zip');
  } catch (e) { alert('Lỗi: ' + e.message); } finally { setBtn(btn, 'download', 'Tải tất cả (.zip)'); btn.disabled = false; }
};
updateDlLabels();

/* ===== tiện ích UI mới: sao chép, AI soát lỗi, camera, lưu tuỳ chọn ===== */
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); }
  catch { const a = el('textarea'); a.value = t; document.body.append(a); a.select(); document.execCommand('copy'); a.remove(); }
}
async function polish(it) {
  const o = getOpts();
  if (o.engine === 'tess' || !o.aiKey) { alert('Hãy chọn Gemini hoặc Claude và dán API key ở khung "AI".'); openAiCard(); return; }
  const btn = it.ui.dlFix; btn.disabled = true; const old = it.ui.msg.textContent; it.ui.msg.className = 'msg'; it.ui.msg.textContent = 'AI đang sửa lỗi…';
  const n = await aiFixIt(it, o, (k, t) => { it.ui.msg.textContent = `AI đang đối chiếu & sửa lỗi trang ${k + 1}/${t}…`; });
  btn.disabled = false;
  if (n.error) { it.ui.msg.className = 'msg err'; it.ui.msg.textContent = 'AI chưa sửa được: ' + n.error; setTimeout(() => { it.ui.msg.className = 'msg'; it.ui.msg.textContent = old; }, 6000); }
  else { it.ui.msg.className = 'msg'; it.ui.msg.textContent = n.applied ? `AI đã sửa ${n.applied} chỗ – xem danh sách bên dưới, có thể hoàn tác.` : 'AI không thấy chỗ nào cần sửa.'; }
}
const store = { get: k => { try { return localStorage.getItem(k) || ''; } catch { return ''; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { } } };
['srvUrl', 'srvToken'].forEach(id => { const e = $('#' + id), k = id === 'srvUrl' ? 'dc_srv_url' : 'dc_srv_token'; if (e) { e.value = store.get(k); e.addEventListener('change', () => store.set(k, e.value.trim())); } });
function aiOpts() { const e = $('#engine').value; return { engine: e, aiKey: $('#aiKey').value.trim(), aiModel: $('#aiModel').value.trim() }; }
function applyEngineState() {
  const e = $('#engine').value, ai = e !== 'tess', st = $('#aiState'), name = { gemini: 'Gemini', claude: 'Claude' }[e];
  if (!ai) { st.textContent = 'Đang tắt – dùng Tesseract'; st.className = 'badge'; }
  else if ($('#aiKey').value.trim()) { st.textContent = name + ' · đã có key'; st.className = 'badge ok'; }
  else { st.textContent = name + ' · thiếu API key'; st.className = 'badge warn'; }
}
function applyEngine() {
  const e = $('#engine').value, ai = e !== 'tess';
  document.querySelectorAll('.aiF').forEach(x => x.classList.toggle('hidden', !ai));
  $('#aiOff').classList.toggle('hidden', ai); $('#langBox').classList.toggle('hidden', ai);
  if (ai) { $('#aiKey').value = store.get('dc_key_' + e); fillModels(e, aiModelList(e), store.get('dc_model_' + e)); }
  const st = $('#aiState'), name = { gemini: 'Gemini', claude: 'Claude' }[e];
  if (!ai) { st.textContent = 'Đang tắt – dùng Tesseract'; st.className = 'badge'; }
  else if ($('#aiKey').value.trim()) { st.textContent = name + ' · đã có key'; st.className = 'badge ok'; }
  else { st.textContent = name + ' · thiếu API key'; st.className = 'badge warn'; }
}
$('#engine').value = store.get('dc_engine') || 'tess';
$('#viMark').checked = store.get('dc_vimark') !== '0'; $('#viMark').onchange = () => { store.set('dc_vimark', $('#viMark').checked ? '1' : '0'); items.forEach(i => refreshPreview(i, true)); };
$('#engine').onchange = () => { store.set('dc_engine', $('#engine').value); applyEngine(); if ($('#engine').value !== 'tess' && $('#aiKey').value.trim().length >= 20 && !aiModelList($('#engine').value).length) loadModels(true); };
$('#aiKey').oninput = () => { store.set('dc_key_' + $('#engine').value, $('#aiKey').value.trim()); const k = $('#aiKey').value.trim(); const sv = $('#aiModel').value; const st = $('#aiState'); applyEngineState(); clearTimeout(keyTimer); if (k.length >= 20) keyTimer = setTimeout(() => loadModels(true), 700); };
const bestModel = list => list.filter(m => /flash|haiku|sonnet/i.test(m) && !/lite|image|tts|live|audio|embed|robot|vision|preview|exp/i.test(m))[0]
  || list.filter(m => /flash|haiku|sonnet/i.test(m) && !/image|tts|live|audio|embed|robot|vision/i.test(m))[0] || list[0];
function fillModels(engine, list, selected) {
  const sel = $('#aiModel'), loaded = list.length > 0, best = bestModel(list);
  const base = loaded ? list : [...new Set([AI_DEFAULTS[engine], ...AI_FALLBACK[engine]])];
  const cur = selected && (loaded ? list.includes(selected) : true) ? selected : (best || base[0]);
  const opts = base.map(m => `<option value="${m}">${m}${m === best ? '  khuyên dùng' : ''}</option>`);
  if (!loaded) opts.unshift('<option value="" disabled>— chưa tải danh sách: dán API key hoặc bấm nút làm mới —</option>');
  sel.innerHTML = opts.join(''); sel.value = cur; store.set('dc_model_' + engine, cur);
}
async function loadModels(silent) {
  const b = $('#aiList'), o = aiOpts(); if (!o.aiKey) { if (!silent) alert('Hãy dán API key trước.'); return; }
  b.disabled = true; b.replaceChildren('…');
  try {
    const list = await aiListModels(o); store.set('dc_models_' + o.engine, JSON.stringify(list));
    fillModels(o.engine, list, store.get('dc_model_' + o.engine));
    const st = $('#aiState'); st.textContent = `✓ Có ${list.length} model dùng được · đang chọn ${$('#aiModel').value}`; st.className = 'badge ok';
  } catch (e) { const st = $('#aiState'); st.textContent = '✗ ' + e.message.slice(0, 140); st.className = 'badge err'; }
  finally { b.disabled = false; b.replaceChildren(ic('refresh')); }
}
$('#aiList').onclick = () => loadModels(false);
let keyTimer = null;
$('#aiShow').onclick = () => { const k = $('#aiKey'); k.type = k.type === 'password' ? 'text' : 'password'; };
$('#aiTest').onclick = async () => {
  const b = $('#aiTest'), st = $('#aiState'); b.disabled = true; b.textContent = 'Đang thử…';
  try { const r = await aiCall(aiOpts(), 'Chỉ trả lời đúng một từ: OK', null); st.textContent = '✓ Key hoạt động (' + r.trim().slice(0, 12) + ')'; st.className = 'badge ok'; }
  catch (e) { st.textContent = '✗ ' + e.message.slice(0, 120); st.className = 'badge err'; }
  finally { b.disabled = false; b.textContent = 'Kiểm tra key'; }
};
$('#aiModel').onchange = () => { store.set('dc_model_' + $('#engine').value, $('#aiModel').value); applyEngine(); };
applyEngine();
$('#settings').open = false;
$('#pickBtn').onclick = () => pick.click();

const cam = { stream: null, shots: [], url: null };
let camStamp = '';
/* Lưu ảnh: điện thoại → bảng chia sẻ (chọn "Lưu hình ảnh" để vào Ảnh); máy tính/không hỗ trợ → tải file về */
async function saveToPhotos(files) {
  if (!files || !files.length) return;
  try {
    if (navigator.canShare && navigator.canShare({ files })) { await navigator.share({ files, title: window.appI18n?.language === 'en' ? 'Scanned images' : 'Ảnh quét' }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  files.forEach((f, i) => setTimeout(() => saveBlob(f, f.name || `scan-${i + 1}.jpg`), i * 350));
}
const updCam = () => {
  $('#camDone').disabled = !cam.shots.length; $('#camDone').textContent = cam.shots.length ? `Xong (${cam.shots.length})` : 'Xong';
  $('#camCnt').textContent = cam.shots.length ? `Đã chụp ${cam.shots.length} trang – chụp tiếp hoặc bấm Xong` : 'Đặt tài liệu vào khung, giữ máy thẳng và đủ sáng';
  const t = $('#camThumb'); t.classList.toggle('hidden', !cam.shots.length);
  if (cam.shots.length) { if (cam.url) URL.revokeObjectURL(cam.url); t.src = cam.url = URL.createObjectURL(cam.shots[cam.shots.length - 1]); }
};
async function openCam() {
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('no camera api');
    cam.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false });
  } catch { $('#camNative').click(); return; } // http (không phải https) hoặc bị từ chối → dùng camera hệ thống
  cam.shots = []; camStamp = new Date().toTimeString().slice(0, 5).replace(':', ''); try { $('#camSave').checked = localStorage.getItem('dc_camsave') !== '0'; } catch { } updCam();
  const v = $('#camVideo'); v.srcObject = cam.stream; $('#cam').classList.remove('hidden');
  try { await v.play(); } catch { }
}
function closeCam() { cam.toScan = false; cam.stream?.getTracks().forEach(t => t.stop()); cam.stream = null; $('#camVideo').srcObject = null; $('#cam').classList.add('hidden'); }
async function shoot() {
  const v = $('#camVideo'); if (!v.videoWidth) return;
  const cv = el('canvas'); cv.width = v.videoWidth; cv.height = v.videoHeight; cv.getContext('2d').drawImage(v, 0, 0);
  const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.92));
  cam.shots.push(new File([blob], `scan-${camStamp}-${String(cam.shots.length + 1).padStart(2, '0')}.jpg`, { type: 'image/jpeg' }));
  const f = $('#camFlash'); f.classList.remove('on'); void f.offsetWidth; f.classList.add('on'); updCam();
}
function doneCam() {
  const shots = cam.shots.slice(), keep = $('#camSave').checked, toScan = !!cam.toScan; try { localStorage.setItem('dc_camsave', keep ? '1' : '0'); } catch { }
  if (keep && shots.length) saveToPhotos(shots); // gọi ngay trong lần chạm để trình duyệt cho phép mở bảng chia sẻ
  closeCam(); if (!shots.length) return;
  if (toScan && window.scnAddShots) { window.scnAddShots(shots); return; }
  const en = window.appI18n?.language === 'en';
  const t = new Date().toLocaleTimeString(en ? 'en-US' : 'vi-VN', { hour: '2-digit', minute: '2-digit' });
  if (shots.length === 1) addFiles([new File([shots[0]], `${en ? 'Camera scan' : 'Quét camera'} ${t}.jpg`, { type: 'image/jpeg' })], { focus: true });
  else addFiles(shots, { merge: true, name: `${en ? 'Camera scan' : 'Quét camera'} ${t} (${shots.length} ${en ? 'pages' : 'trang'})`, focus: true });
}
$('#camBtn').onclick = openCam; $('#camClose').onclick = closeCam; $('#camShot').onclick = shoot; $('#camDone').onclick = doneCam;
$('#camNative').onchange = e => { addFiles(e.target.files, { focus: true }); e.target.value = ''; };

/* ===== Tóm tắt trực quan bằng AI: dựng lại nội dung thành trang HTML có thẻ, số liệu, sơ đồ SVG ===== */
function summaryPrompt(hasImg) {
  return 'Bạn là chuyên gia thiết kế thông tin (infographic). Từ NỘI DUNG đã chuyển đổi dưới đây' + (hasImg ? ' (kèm ảnh gốc để bạn đối chiếu bố cục và sơ đồ)' : '') +
    ', hãy tạo MỘT trang HTML tự chứa giúp người đọc hiểu nhanh nội dung. Yêu cầu: (1) Tiêu đề + 2–3 câu tóm tắt ngắn. (2) Khối "Điểm chính" dạng thẻ. (3) Số liệu then chốt dạng thẻ số lớn (kèm nhãn, đơn vị). (4) Nếu có quy trình, luồng, quan hệ, phân bổ, công thức hoặc sơ đồ trong tài liệu: VẼ LẠI bằng SVG nội tuyến (hộp, mũi tên có nhãn, cột/biểu đồ đơn giản), rõ ràng, chữ đủ lớn. (5) Bảng gọn cho dữ liệu dạng bảng; timeline cho mốc thời gian; mục "Việc cần làm" / "Lưu ý" nếu có. (6) Giữ NGUYÊN số liệu, tên riêng, không bịa; chỗ không chắc ghi [?]. (7) Viết bằng ngôn ngữ của tài liệu (mặc định tiếng Việt). (8) Phong cách: nền sáng, bo góc, màu nhã (tối đa 4 màu nhấn), bố cục rộng tối đa 920px, hiển thị tốt trên điện thoại. RÀNG BUỘC KỸ THUẬT: chỉ HTML + CSS trong <style> + SVG nội tuyến; KHÔNG script, KHÔNG ảnh/phông/CSS từ bên ngoài, KHÔNG liên kết ngoài. Chỉ trả về mã HTML bắt đầu bằng <!doctype html>, không giải thích, không code fence.';
}
function cleanSummaryHtml(raw) {
  let t = stripFence(raw); const i = t.search(/<!doctype html|<html/i); if (i > 0) t = t.slice(i);
  const doc = new DOMParser().parseFromString(t, 'text/html'); sanitize(doc, { keepStyle: true });
  doc.querySelectorAll('[style]').forEach(n => n.setAttribute('style', n.getAttribute('style').replace(/url\((?!['"]?data:)[^)]*\)/g, 'none')));
  doc.querySelectorAll('img,video,audio,source,a[href^="http"]').forEach(n => n.tagName === 'A' ? n.removeAttribute('href') : n.remove());
  doc.querySelectorAll('style').forEach(st => { st.textContent = st.textContent.replace(/@import[^;]+;?/g, '').replace(/url\((?!['"]?data:)[^)]*\)/g, 'none'); });
  return '<!doctype html>\n' + doc.documentElement.outerHTML;
}
async function makeSummary(it) {
  const o = aiOpts();
  if (o.engine === 'tess' || !o.aiKey) { alert('Tính năng này cần AI: chọn Gemini hoặc Claude và dán API key ở khung "AI" phía trên.'); openAiCard(); return; }
  const box = it.ui.sum, btn = it.ui.dlSum; btn.disabled = true; setBtn(btn, 'palette', 'AI đang thiết kế…');
  box.className = 'msg'; box.textContent = 'AI đang dựng trang tóm tắt (30–90 giây)…';
  try {
    const text = toPlainMd(it.md).slice(0, 40000);
    const pic = it.pics && it.pics[0]; let b64 = null;
    if (pic) { let bin = ''; for (let i = 0; i < pic.data.length; i += 8192) bin += String.fromCharCode(...pic.data.subarray(i, i + 8192)); b64 = btoa(bin); }
    const html = cleanSummaryHtml(await aiCall(o, summaryPrompt(!!b64) + '\n\n=== NỘI DUNG ===\n' + text, b64, 16000));
    it.summaryHtml = html;
    box.className = ''; box.innerHTML = '';
    const fr = el('iframe', { class: 'sum', sandbox: '' }); fr.srcdoc = html;
    const url = () => URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    box.append(
      el('div', { class: 'acts' },
        el('button', { class: 'primary', onclick: () => saveBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), `${baseName(it.file.name)} - ${window.appI18n?.language === 'en' ? 'summary' : 'tom tat'}.html`) }, 'Tải trang tóm tắt (.html)'),
        el('button', { onclick: () => window.open(url(), '_blank') }, 'Mở tab mới / In → PDF'),
        el('button', { onclick: () => makeSummary(it) }, 'Làm lại')),
      fr);
  } catch (e) { box.className = 'msg err'; box.textContent = 'Không tạo được: ' + e.message; }
  finally { btn.disabled = false; setBtn(btn, 'palette', 'Tóm tắt trực quan'); }
}

/* ===== AI đối chiếu ảnh gốc ↔ văn bản OCR, chỉ ra chỗ có khả năng lỗi ===== */
function reviewPrompt(hasImg) {
  return 'Bạn là người kiểm tra chất lượng OCR cho văn bản tiếng Việt. ' + (hasImg ? 'Hãy đối chiếu ẢNH GỐC với VĂN BẢN OCR bên dưới. ' : 'Không có ảnh gốc; hãy dựa vào ngữ cảnh và tính toán. ') +
    'Liệt kê các chỗ CÓ KHẢ NĂNG SAI hoặc đáng ngờ: ký tự/dấu bị nhầm (0/O, 1/l/I, 5/S, 8/B, dấu thanh), chữ bị dính hoặc tách, số liệu và đơn vị, mã số/số hiệu, ngày tháng, tên riêng, dòng hoặc ô bị thiếu/thừa, bảng lệch cột hoặc gộp nhầm ô, số liệu không khớp tiêu đề cột, các tổng/phép cộng trừ không khớp (hãy tự cộng kiểm tra), chữ viết tay có thể đọc sai. Không liệt kê chỗ đã đúng. ' +
    'Chỉ trả về DUY NHẤT một mảng JSON (tối đa 40 phần tử), mỗi phần tử dạng {"where":"trích NGUYÊN VĂN ≤60 ký tự từ văn bản OCR để định vị","problem":"mô tả ngắn","suggest":"phiên bản đúng của đúng đoạn where (để rỗng nếu không chắc)","level":"cao|vừa|thấp"}. Nếu không phát hiện gì trả về []. Không giải thích thêm, không code fence.';
}
function splitPages(md) {
  const re = /<!--\s*Trang\s+(\d+)\s*-->/g, marks = [...md.matchAll(re)];
  if (!marks.length) return [{ n: 1, md }];
  return marks.map((m, i) => ({ n: +m[1], md: md.slice(m.index + m[0].length, i + 1 < marks.length ? marks[i + 1].index : undefined).trim() }));
}
const toB64 = u8 => { let b = ''; for (let i = 0; i < u8.length; i += 8192) b += String.fromCharCode(...u8.subarray(i, i + 8192)); return btoa(b); };
async function reviewIt(it) {
  const o = aiOpts();
  if (o.engine === 'tess' || !o.aiKey) { alert('Tính năng này cần AI: chọn Gemini hoặc Claude và dán API key ở khung "AI" phía trên.'); openAiCard(); return; }
  const box = it.ui.review, btn = it.ui.dlRev; btn.disabled = true; box.className = 'msg'; box.textContent = 'AI đang đối chiếu…';
  const issues = [], pages = splitPages(it.md), lim = pages.slice(0, 12), errs = [];
  try {
    for (const [k, pg] of lim.entries()) {
      box.textContent = `AI đang đối chiếu trang ${k + 1}/${lim.length}…`;
      const pic = (it.pagePics && it.pagePics[pg.n]) || (it.pics && it.pics[pg.n - 1]);
      try {
        const raw = await aiCall(o, reviewPrompt(!!pic) + '\n\n=== VĂN BẢN OCR ===\n' + toEdit(pg.md).slice(0, 30000), pic ? toB64(pic.data) : null, 8000);
        const a = raw.indexOf('['), b = raw.lastIndexOf(']');
        (JSON.parse(raw.slice(a, b + 1)) || []).forEach(x => x && x.where && issues.push({ ...x, page: pg.n }));
      } catch (e) { errs.push(`trang ${pg.n}: ${e.message.slice(0, 80)}`); }
    }
    box.className = ''; box.innerHTML = '';
    const rank = { 'cao': 0, 'vừa': 1, 'thấp': 2 }; issues.sort((x, y) => (rank[x.level] ?? 3) - (rank[y.level] ?? 3));
    box.append(el('div', { class: 'msg' + (issues.length ? ' warn' : '') }, issues.length ? `AI nghi ngờ ${issues.length} chỗ${pages.length > lim.length ? ` (mới kiểm ${lim.length}/${pages.length} trang)` : ''} – bấm "Tới chỗ" để xem, "Áp dụng" để sửa:` : 'AI không phát hiện chỗ đáng ngờ.' + (errs.length ? ' (có lỗi: ' + errs.join('; ') + ')' : '')));
    issues.forEach(is => {
      const row = el('div', { class: 'rv' });
      const go = () => {
        it.ui.tab('md'); const ta = it.ui.taMd; let i = ta.value.indexOf(is.where); if (i < 0) i = ta.value.indexOf(is.where.slice(0, 25));
        if (i < 0) { alert('Không tìm thấy đoạn này trong văn bản (có thể đã sửa).'); return; }
        ta.focus(); ta.setSelectionRange(i, i + is.where.length);
        const ln = ta.value.slice(0, i).split('\n').length; ta.scrollTop = Math.max(0, (ln - 4) * 21); ta.scrollIntoView({ block: 'center', behavior: 'smooth' });
      };
      const apply = () => {
        const ta = it.ui.taMd, i = ta.value.indexOf(is.where); if (i < 0) { alert('Không tìm thấy đoạn này (có thể đã sửa).'); return; }
        ta.value = ta.value.slice(0, i) + is.suggest + ta.value.slice(i + is.where.length); it.md = fromEdit(ta.value); refreshTa(it); refreshPreview(it); showNd(it); row.classList.add('done');
      };
      row.append(
        el('div', {}, el('span', { class: 'badge ' + (is.level === 'cao' ? 'err' : is.level === 'vừa' ? 'warn' : '') }, is.level || '?'), ` Tr.${is.page} · ${is.problem || ''}`),
        el('div', {}, el('code', {}, is.where), is.suggest ? ' → ' : '', is.suggest ? el('code', {}, is.suggest) : ''),
        el('div', { class: 'r2' }, el('button', { onclick: go }, 'Tới chỗ'), is.suggest ? el('button', { class: 'primary', onclick: apply }, 'Áp dụng') : ''));
      box.append(row);
    });
  } catch (e) { box.className = 'msg err'; box.textContent = 'Không kiểm tra được: ' + e.message; }
  finally { btn.disabled = false; }
}

/* ===== Tesseract đọc trước → AI chỉ trả về DANH SÁCH SỬA (ít token) rồi app tự áp dụng ===== */
function fixPrompt(hasImg) {
  return 'Bạn là bộ sửa lỗi OCR cho văn bản tiếng Việt. ' + (hasImg ? 'Hãy đối chiếu ẢNH GỐC với VĂN BẢN OCR (do Tesseract đọc) bên dưới. ' : 'Không có ảnh gốc; chỉ sửa những lỗi hiển nhiên theo ngữ cảnh. ') +
    'CHỈ trả về một mảng JSON các chỗ cần sửa, mỗi phần tử {"where":"trích NGUYÊN VĂN đoạn sai (≤80 ký tự, đủ dài để không trùng chỗ khác)","fix":"đúng đoạn đó sau khi sửa theo ảnh"}. ' +
    'Chỉ nêu chỗ CHẮC CHẮN sai: ký tự/dấu bị nhầm, số liệu, mã số/mã lớp, tên riêng, ngày tháng, chữ dính/tách, ô bảng sai hoặc thiếu chữ. KHÔNG sửa văn phong, KHÔNG thêm bớt nội dung. Nếu một đoạn OCR là RÁC do chữ ký, con dấu, hình vẽ, logo, đường kẻ hoặc vùng không phải chữ (không có chữ tương ứng trong ảnh) thì xoá nó (fix để rỗng), KHÔNG đụng vào cấu trúc: giữ nguyên mọi ký hiệu {…}, thẻ HTML, dấu ¦ ↵ và dấu **; công thức LaTeX trong \\( … \\) và \\[ … \\] chỉ sửa khi sai rõ ràng so với ảnh và vẫn giữ nguyên cặp dấu bao. "where" phải xuất hiện NGUYÊN VĂN trong văn bản OCR. Nếu văn bản OCR bị THIẾU hẳn một dòng/đoạn so với ảnh, dùng where = dòng liền trước chỗ thiếu và fix = dòng đó + xuống dòng + phần còn thiếu. Tối đa 80 mục. Không có lỗi thì trả []. Không giải thích, không code fence.';
}
function parseJsonArray(raw) { try { const a = raw.indexOf('['), b = raw.lastIndexOf(']'); const v = JSON.parse(raw.slice(a, b + 1)); return Array.isArray(v) ? v : []; } catch { return []; } }
async function aiFixIt(it, o, onProg) {
  const marks = /<!--\s*Trang\s+\d+\s*-->/.test(it.md), pages = splitPages(it.md), changes = [], out = []; let error = '', stop = false, skipped = 0;
  it.mdBeforeAI = it.mdBeforeAI || it.md;
  for (const [k, pg] of pages.entries()) {
    const isOcr = it.ocrPages ? it.ocrPages.includes(pg.n) : true;
    if (stop || !isOcr || !pg.md.trim()) { out.push(pg); continue; }
    const vq = it.viPage && it.viPage[pg.n]; // trang sạch (≥98% âm tiết hợp lệ, không ký hiệu lạ, không bảng/nhiều số) thì khỏi tốn lượt AI
    if (o.skipClean && vq && vq.total >= 40 && vq.ratio >= 0.98 && !vq.sym && !vq.risky) { out.push(pg); skipped++; continue; }
    onProg && onProg(k, pages.length);
    const pic = (it.pagePics && it.pagePics[pg.n]) || (it.pics && it.pics[pg.n - 1]);
    let txt = toEdit(pg.md), n0 = changes.length;
    try {
      const raw = await aiCall(o, fixPrompt(!!pic) + '\n\n=== VĂN BẢN OCR ===\n' + txt.slice(0, 30000), pic ? toB64(pic.data) : null, 6000);
      for (const c of parseJsonArray(raw)) {
        if (!c || typeof c.where !== 'string' || typeof c.fix !== 'string' || !c.where || c.fix === c.where) continue;
        const i = txt.indexOf(c.where); if (i < 0) continue;
        txt = txt.slice(0, i) + c.fix + txt.slice(i + c.where.length); changes.push({ page: pg.n, where: c.where, fix: c.fix });
      }
      out.push(changes.length > n0 ? { n: pg.n, md: fromEdit(txt) } : pg);
    } catch (e) { error = e.message; stop = true; out.push(pg); }
  }
  if (changes.length) {
    it.md = joinPages(it, out, marks);
    refreshTa(it); refreshPreview(it); showNd(it);
  }
  it.fixLog = [...(it.fixLog || []), ...changes]; renderFixLog(it);
  return { applied: changes.length, error, skipped };
}
function renderFixLog(it) {
  const box = it.ui.review; box.className = ''; box.innerHTML = '';
  if (!it.fixLog || !it.fixLog.length) { box.className = 'hidden'; return; }
  const nv = it.fixLog.filter(c => c.src === 'vi').length, na = it.fixLog.length - nv;
  box.append(el('div', { class: 'msg' }, nv ? `Đã tự sửa ${it.fixLog.length} chỗ (từ điển: ${nv}, AI: ${na}). Xem lại cho chắc:` : `AI đã sửa ${it.fixLog.length} chỗ (Tesseract → AI). Xem lại cho chắc:`),
    el('div', { class: 'acts' }, el('button', { onclick: () => { it.md = it.mdBeforeAI; it.fixLog = []; it.mdBeforeAI = null; refreshTa(it); refreshPreview(it); showNd(it); renderFixLog(it); } }, ...ib('undo', 'Hoàn tác tất cả sửa của AI'))));
  it.fixLog.forEach(c => box.append(el('div', { class: 'rv' }, el('div', {}, `Tr.${c.page} · `, c.src === 'vi' ? '📖 ' : '', el('code', {}, c.where), ' → ', el('code', {}, c.fix)))));
}
