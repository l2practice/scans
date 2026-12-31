/* Giao diện "Quét ảnh → PDF": thêm ảnh/chụp camera, tự dò 4 góc rồi cho kéo chỉnh, xem kết quả đã nắn + lọc, xuất PDF (có lớp chữ vô hình để tìm kiếm)
   hoặc chuyển các trang đã nắn sang luồng OCR → Word/Markdown. Dùng lõi SCN (scanner.js) và các hàm của app.js (getWorker, addFiles, openCam, saveBlob, VI). */
(() => {
  'use strict';
  const $q = s => document.querySelector(s);
  const root = $q('#scn'); if (!root) return;
  const en = () => window.appI18n?.language === 'en';
  const T = (vi, e) => en() ? e : vi;
  const cv = $q('#scnCv'), view = $q('#scnView'), msg = $q('#scnMsg');
  const S = { pages: [], sel: -1, mode: 'edit', busy: false, seq: 0, drag: -1, result: null };
  const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
  const WORK = 1500, QUALITY = { good: [3200, 0.88], bal: [2300, 0.8], small: [1600, 0.68] };
  const say = t => { msg.textContent = t || ''; };
  const cur = () => S.pages[S.sel];
  window.__scn = S; // cho kiểm thử

  /* ---------- nạp trang ---------- */
  async function decode(file, cap) {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }), k = Math.min(1, cap / Math.max(bmp.width, bmp.height)), c = mk(bmp.width * k, bmp.height * k);
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close && bmp.close(); return c;
  }
  async function addFiles(files) {
    const list = [...files].filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|bmp|tiff?|heic)$/i.test(f.name));
    if (!list.length) { say(T('Chọn tệp ảnh (jpg, png, webp…).', 'Choose image files (jpg, png, webp…).')); return; }
    S.busy = true; sync();
    for (const [i, f] of list.entries()) {
      say(T(`Đang nạp ảnh ${i + 1}/${list.length}…`, `Loading image ${i + 1}/${list.length}…`));
      try {
        const work = await decode(f, WORK), det = SCN.detectQuad(work);
        S.pages.push({ id: ++S.seq, name: f.name, file: f, rot: 0, work, quad: det.quad, found: det.found });
      } catch (e) { say(T('Không đọc được ' + f.name, 'Cannot read ' + f.name)); }
      await new Promise(r => setTimeout(r));
    }
    S.busy = false; S.sel = Math.max(0, S.pages.length - list.length); say(''); S.result = null; renderThumbs(); draw(); sync();
  }

  /* ---------- vẽ ---------- */
  const HR = 12; // bán kính chấm kéo (px CSS)
  function layout() { // kích thước hiển thị của canvas theo khung
    const p = cur(); if (!p) return null;
    const src = S.mode === 'result' && S.result ? S.result : p.work, vw = view.clientWidth - 8, vh = view.clientHeight - 8;
    const k = Math.min(vw / src.width, vh / src.height, 1.6), w = Math.max(40, Math.round(src.width * k)), h = Math.max(40, Math.round(src.height * k));
    return { src, w, h };
  }
  function draw() {
    const p = cur(); $q('#scnEmpty').classList.toggle('hidden', !!p);
    if (!p) { cv.width = cv.height = 1; cv.style.width = cv.style.height = '0'; return; }
    const L = layout(), dpr = Math.min(2, window.devicePixelRatio || 1); cv.style.width = L.w + 'px'; cv.style.height = L.h + 'px'; cv.width = Math.round(L.w * dpr); cv.height = Math.round(L.h * dpr);
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.imageSmoothingQuality = 'high'; g.drawImage(L.src, 0, 0, L.w, L.h);
    if (S.mode === 'edit') {
      const q = p.quad.map(c => ({ x: c.x * L.w, y: c.y * L.h }));
      g.save(); g.fillStyle = 'rgba(0,0,0,.42)'; g.beginPath(); g.rect(0, 0, L.w, L.h); g.moveTo(q[0].x, q[0].y); for (let i = 3; i >= 0; i--) g.lineTo(q[i].x, q[i].y); g.closePath(); g.fill('evenodd'); g.restore();
      g.lineWidth = 2.5; g.strokeStyle = '#ffb347'; g.beginPath(); g.moveTo(q[0].x, q[0].y); for (let i = 1; i < 4; i++) g.lineTo(q[i].x, q[i].y); g.closePath(); g.stroke();
      for (const c of q) { g.beginPath(); g.arc(c.x, c.y, HR, 0, 7); g.fillStyle = 'rgba(255,255,255,.9)'; g.fill(); g.lineWidth = 3; g.strokeStyle = '#ef694f'; g.stroke(); }
    }
  }
  function renderThumbs() {
    const box = $q('#scnThumbs'); box.textContent = '';
    S.pages.forEach((p, i) => {
      const d = document.createElement('div'); d.className = 'th' + (i === S.sel ? ' on' : ''); d.tabIndex = 0; d.setAttribute('role', 'button'); d.setAttribute('aria-label', T('Trang ', 'Page ') + (i + 1));
      const c = mk(p.work.width * 88 / p.work.height, 88); c.getContext('2d').drawImage(p.work, 0, 0, c.width, c.height); d.appendChild(c);
      const n = document.createElement('i'); n.textContent = i + 1; d.appendChild(n);
      d.onclick = () => select(i); d.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(i); } };
      box.appendChild(d);
    });
  }
  function sync() {
    const has = S.pages.length > 0, off = S.busy || !has;
    $q('#scnPdf').disabled = off; $q('#scnWord').disabled = off;
    for (const id of ['scnRotL', 'scnRotR', 'scnAuto', 'scnFull', 'scnMode', 'scnLeft', 'scnRight', 'scnDel']) $q('#' + id).disabled = S.busy || !has;
    $q('#scnMode').setAttribute('aria-pressed', S.mode === 'result'); $q('#scnMode').textContent = S.mode === 'result' ? T('Sửa góc', 'Edit corners') : T('Xem kết quả', 'Preview result');
    $q('#scnAdd').disabled = S.busy; $q('#scnCam').disabled = S.busy;
  }
  async function select(i) { S.sel = i; S.result = null; renderThumbs(); if (S.mode === 'result') await showResult(); draw(); sync(); }

  /* ---------- kết quả xem trước (độ phân giải làm việc) ---------- */
  let resultTimer = 0;
  async function showResult() {
    const p = cur(); if (!p) return;
    const w = SCN.warp(p.work, p.quad, 1100); S.result = SCN.enhance(w, $q('#scnFilter').value); w.width = 0;
  }
  const refreshResult = () => { clearTimeout(resultTimer); S.result = null; if (S.mode !== 'result') return; resultTimer = setTimeout(async () => { await showResult(); draw(); }, 120); };

  /* ---------- kéo góc ---------- */
  const pos = e => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left), y: (e.clientY - r.top), w: r.width, h: r.height }; };
  cv.addEventListener('pointerdown', e => {
    const p = cur(); if (!p || S.mode !== 'edit') return; const a = pos(e); let best = -1, bd = 1e9;
    p.quad.forEach((c, i) => { const d = Math.hypot(c.x * a.w - a.x, c.y * a.h - a.y); if (d < bd) { bd = d; best = i; } });
    if (bd <= HR * 2.4) { S.drag = best; cv.setPointerCapture(e.pointerId); e.preventDefault(); }
  });
  cv.addEventListener('pointermove', e => { if (S.drag < 0) return; const p = cur(), a = pos(e); p.quad[S.drag] = { x: Math.min(1, Math.max(0, a.x / a.w)), y: Math.min(1, Math.max(0, a.y / a.h)) }; p.found = true; draw(); });
  const endDrag = () => { if (S.drag >= 0) { S.drag = -1; S.result = null; } };
  cv.addEventListener('pointerup', endDrag); cv.addEventListener('pointercancel', endDrag);

  /* ---------- nút ---------- */
  $q('#scnBtn').onclick = () => { root.classList.remove('hidden'); document.body.style.overflow = 'hidden'; sync(); requestAnimationFrame(draw); };
  const close = () => { root.classList.add('hidden'); document.body.style.overflow = ''; };
  $q('#scnClose').onclick = () => { if (S.busy) return; if (S.pages.length && !confirm(T('Đóng sẽ giữ các trang đã thêm. Tiếp tục?', 'Closing keeps the pages you added. Continue?'))) return; close(); };
  $q('#scnAdd').onclick = () => $q('#scnPick').click();
  $q('#scnPick').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
  $q('#scnCam').onclick = () => { if (typeof cam !== 'undefined') cam.toScan = true; openCam(); };
  $q('#scnMode').onclick = async () => { S.mode = S.mode === 'edit' ? 'result' : 'edit'; if (S.mode === 'result') await showResult(); draw(); sync(); };
  $q('#scnFilter').onchange = refreshResult;
  const rotate = async d => { const p = cur(); if (!p) return; p.rot = (p.rot + d + 4) % 4; p.work = SCN.rotate(p.work, d); const det = SCN.detectQuad(p.work); p.quad = det.quad; p.found = det.found; S.result = null; renderThumbs(); if (S.mode === 'result') await showResult(); draw(); };
  $q('#scnRotL').onclick = () => rotate(-1); $q('#scnRotR').onclick = () => rotate(1);
  $q('#scnAuto').onclick = () => { const p = cur(); const det = SCN.detectQuad(p.work); p.quad = det.quad; p.found = det.found; say(det.found ? '' : T('Không thấy rõ mép trang — hãy kéo 4 góc bằng tay.', 'Page edges not found — drag the 4 corners by hand.')); S.result = null; draw(); };
  $q('#scnFull').onclick = () => { const p = cur(); p.quad = SCN.FULL.map(c => ({ ...c })); S.result = null; draw(); };
  const move = d => { const i = S.sel, j = i + d; if (j < 0 || j >= S.pages.length) return; [S.pages[i], S.pages[j]] = [S.pages[j], S.pages[i]]; S.sel = j; renderThumbs(); };
  $q('#scnLeft').onclick = () => move(-1); $q('#scnRight').onclick = () => move(1);
  $q('#scnDel').onclick = () => { S.pages.splice(S.sel, 1); S.sel = Math.min(S.sel, S.pages.length - 1); S.result = null; renderThumbs(); draw(); sync(); };
  window.addEventListener('resize', () => { if (!root.classList.contains('hidden')) draw(); });

  /* ---------- xuất ---------- */
  async function fullCanvas(p) { const c = await decode(p.file, 4600); const r = SCN.rotate(c, p.rot); if (r !== c) c.width = 0; return r; }
  async function words(c, lang) { // chữ + khung từ trên ảnh đã nắn; sửa dấu bằng bộ âm tiết nếu OCR tiếng Việt
    const k = Math.min(1, 2600 / Math.max(c.width, c.height)); let img = c; if (k < 1) { img = mk(c.width * k, c.height * k); img.getContext('2d').drawImage(c, 0, 0, img.width, img.height); }
    const worker = await getWorker(lang), saved = ocr.onProgress; ocr.onProgress = null; let data;
    try { await worker.setParameters({ tessedit_pageseg_mode: '6' }); ({ data } = await worker.recognize(img)); } finally { ocr.onProgress = saved; if (img !== c) img.width = 0; }
<<<<<<< HEAD
    const lines = (data.blocks || []).flatMap(b => b.paragraphs || []).flatMap(p => p.lines || []), out = [], viet = /vie/.test(lang) && typeof viReady === 'function' && viReady();
    if (viet && typeof viWordsReady === 'function') viWordsReady();
    for (const l of lines) {
      const ws = (l.words || []).filter(w => (w.text || '').trim() && w.bbox && !((w.confidence != null && w.confidence < 20) && !/[\p{L}\p{N}]{3}/u.test(w.text))).sort((a, b) => a.bbox.x0 - b.bbox.x0), toks = ws.map(w => w.text.trim());
      if (viet) { // 1) sửa âm tiết vô nghĩa (ứng viên duy nhất); 2) cụm mất dấu hoàn toàn khớp đúng một từ ghép ("dan toc" → "dân tộc")
        toks.forEach((t, i) => { try { toks[i] = VI.autoCorrect(t).text; } catch { } });
        const nv = toks.filter(t => /[^\x00-\x7f]/.test(t)).length, ctxOk = nv >= 2 && nv >= toks.length * 0.3;
        for (const h of VI.asciiPairSeq(toks, null, toks.map(t => VI.asciiEligible(t, ctxOk)))) h.fixed.forEach((f, j) => { toks[h.i + j] = f; });
      }
      ws.forEach((w, i) => out.push({ t: toks[i], x0: w.bbox.x0 / k, y0: w.bbox.y0 / k, x1: w.bbox.x1 / k, y1: w.bbox.y1 / k }));
    }
=======
    const ws = (data.blocks || []).flatMap(b => b.paragraphs || []).flatMap(p => p.lines || []).flatMap(l => l.words || []), out = [], vi = /vie/.test(lang) && typeof viReady === 'function' && viReady();
    for (const w of ws) { let t = (w.text || '').trim(); if (!t || !w.bbox || (w.confidence != null && w.confidence < 20 && !/[\p{L}\p{N}]{3}/u.test(t))) continue; if (vi) { try { t = VI.autoCorrect(t).text; } catch { } } out.push({ t, x0: w.bbox.x0 / k, y0: w.bbox.y0 / k, x1: w.bbox.x1 / k, y1: w.bbox.y1 / k }); }
>>>>>>> origin/main
    return out;
  }
  async function renderPage(p, maxSide, filter) { const full = await fullCanvas(p), w = SCN.warp(full, p.quad, maxSide); full.width = 0; const o = SCN.enhance(w, filter); w.width = 0; return o; }
  const stamp = () => { const d = new Date(), z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`; };

  async function exportPdf() {
    if (S.busy || !S.pages.length) return; S.busy = true; sync();
    const [maxSide, q] = QUALITY[$q('#scnQuality').value] || QUALITY.bal, filter = $q('#scnFilter').value, wantText = $q('#scnOcr').checked, lang = ($q('#lang') && $q('#lang').value) || 'vie+eng', out = [];
    try {
      for (const [i, p] of S.pages.entries()) {
        say(T(`Đang xử lý trang ${i + 1}/${S.pages.length}…`, `Processing page ${i + 1}/${S.pages.length}…`));
        await new Promise(r => setTimeout(r));
        const c = await renderPage(p, maxSide, filter), jpeg = await SCN.toJpeg(c, q); let ws;
        if (wantText) { say(T(`Đang OCR trang ${i + 1}/${S.pages.length} để thêm lớp chữ…`, `OCR page ${i + 1}/${S.pages.length} for the text layer…`)); try { ws = await words(c, lang); } catch (e) { console.warn('OCR lớp chữ:', e.message); } }
        out.push({ jpeg, w: c.width, h: c.height, words: ws, dpi: Math.max(c.width, c.height) * 72 / 842 }); c.width = 0;
      }
      say(T('Đang ghép PDF…', 'Building PDF…'));
      const blob = await SCN.buildPdf(out, { paper: $q('#scnPaper').value, title: T('Tài liệu quét ', 'Scanned document ') + stamp() });
      saveBlob(blob, `${T('quet', 'scan')}-${stamp()}.pdf`);
      const n = out.reduce((a, o) => a + (o.words ? o.words.length : 0), 0);
      say(T(`Đã tạo PDF ${out.length} trang (${(blob.size / 1048576).toFixed(1)} MB)` + (wantText ? `, ${n} từ trong lớp chữ.` : '.'), `PDF created: ${out.length} pages (${(blob.size / 1048576).toFixed(1)} MB)` + (wantText ? `, ${n} words in the text layer.` : '.')));
    } catch (e) { console.error(e); say(T('Lỗi tạo PDF: ', 'PDF error: ') + e.message); }
    S.busy = false; sync();
  }
  async function toConverter() { // đưa các trang đã nắn thẳng sang luồng OCR → Word/Markdown (cùng một "tài liệu" nhiều trang)
    if (S.busy || !S.pages.length) return; S.busy = true; sync(); const files = [];
    try {
      const f = $q('#scnFilter').value, filter = f === 'bw' ? 'gray' : (f === 'orig' ? 'orig' : f);
      for (const [i, p] of S.pages.entries()) { say(T(`Đang nắn trang ${i + 1}/${S.pages.length}…`, `Straightening page ${i + 1}/${S.pages.length}…`)); await new Promise(r => setTimeout(r)); const c = await renderPage(p, 3600, filter), blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92)); c.width = 0; files.push(new File([blob], `${T('trang', 'page')}-${String(i + 1).padStart(2, '0')}.jpg`, { type: 'image/jpeg' })); }
    } catch (e) { say(T('Lỗi: ', 'Error: ') + e.message); S.busy = false; sync(); return; }
    S.busy = false; sync(); say(''); close();
    if (files.length === 1) addFiles2(files, { focus: true }); else addFiles2(files, { merge: true, name: T(`Quét ${stamp()} (${files.length} trang)`, `Scan ${stamp()} (${files.length} pages)`), focus: true });
  }
  const addFiles2 = (...a) => window.addFiles ? window.addFiles(...a) : null; // addFiles của app.js (tên trùng với hàm cục bộ nên gọi qua window)
  $q('#scnPdf').onclick = exportPdf; $q('#scnWord').onclick = toConverter;

  window.scnAddShots = shots => { root.classList.remove('hidden'); document.body.style.overflow = 'hidden'; addFiles(shots); }; // app.js gọi sau khi chụp camera
  sync();
})();
