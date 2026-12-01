/* E-Scanner-inspired local PDF utilities. Uses pdf-lib; never uploads selected files. */
(() => {
  const $ = s => document.querySelector(s);
  const PDFDocument = PDFLib.PDFDocument;
  const PDFKitDocument = window.PDFDocument;
  const A4 = [595.28, 841.89];
  const note = t => { $('#pdfToolStatus').textContent = t; };
  const selected = () => [...$('#pdfToolFiles').files];
  let redactState = null;
  const isPdf = f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
  const name = f => f.name.replace(/\.[^.]+$/, '') || 'document';
  const html = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const dataUrl = bytes => { let value = ''; for (let i = 0; i < bytes.length; i += 0x8000) value += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return `data:image/jpeg;base64,${btoa(value)}`; };
  const download = async (doc, filename) => {
    const bytes = await doc.save();
    saveBlob(new Blob([bytes], { type: 'application/pdf' }), filename);
  };
  const loadPdf = async f => PDFDocument.load(await f.arrayBuffer());
  const ranges = (value, count) => {
    if (!value.trim()) return Array.from({ length: count }, (_, i) => i);
    const out = [];
    for (const part of value.split(',').map(x => x.trim()).filter(Boolean)) {
      const m = part.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
      if (!m) throw new Error(`Khoảng trang không hợp lệ: ${part}`);
      const a = Number(m[1]), b = Number(m[2] || m[1]);
      if (a < 1 || b < a || b > count) throw new Error(`Trang ${part} nằm ngoài tài liệu (${count} trang).`);
      for (let n = a; n <= b; n++) if (!out.includes(n - 1)) out.push(n - 1);
    }
    return out;
  };
  const orderIndices = (value, count) => {
    const ids = ranges(value, count);
    if (!value.trim() || ids.length !== count) throw new Error(`Hãy nhập đủ ${count} trang, ví dụ: 3,1,2.`);
    return ids;
  };
  const imageBytes = async f => {
    if (/\.jpe?g$/i.test(f.name) || f.type === 'image/jpeg') return { kind: 'jpg', bytes: await f.arrayBuffer() };
    if (f.type === 'image/png' || /\.png$/i.test(f.name)) return { kind: 'png', bytes: await f.arrayBuffer() };
    const bmp = await createImageBitmap(f), c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height; c.getContext('2d').drawImage(bmp, 0, 0); bmp.close?.();
    const blob = await new Promise((resolve, reject) => c.toBlob(x => x ? resolve(x) : reject(new Error('Không đọc được ảnh.')), 'image/jpeg', .92));
    c.width = c.height = 0;
    return { kind: 'jpg', bytes: await blob.arrayBuffer() };
  };
  const embedImage = async (doc, f) => {
    const image = await imageBytes(f);
    return image.kind === 'png' ? doc.embedPng(image.bytes) : doc.embedJpg(image.bytes);
  };
  const renderPdfPages = async (f, password = '', scale = 1.5, quality = .88) => {
    const loaded = await pdfjsLib.getDocument({ data: new Uint8Array(await f.arrayBuffer()), password }).promise, pages = [];
    for (let n = 1; n <= loaded.numPages; n++) {
      note(`Đang xử lý trang ${n}/${loaded.numPages}…`);
      const page = await loaded.getPage(n), view = page.getViewport({ scale }), c = document.createElement('canvas');
      c.width = Math.round(view.width); c.height = Math.round(view.height);
      await page.render({ canvasContext: c.getContext('2d'), viewport: view }).promise;
      const blob = await new Promise((resolve, reject) => c.toBlob(x => x ? resolve(x) : reject(new Error('Không tạo được ảnh trang PDF.')), 'image/jpeg', quality));
      pages.push({ bytes: new Uint8Array(await blob.arrayBuffer()), width: view.width / scale, height: view.height / scale });
      page.cleanup(); c.width = c.height = 0;
    }
    await loaded.destroy(); return pages;
  };
  const rasterizePages = async pages => {
    const out = await PDFDocument.create();
    for (const item of pages) { const image = await out.embedJpg(item.bytes), page = out.addPage([item.width, item.height]); page.drawImage(image, { x: 0, y: 0, width: item.width, height: item.height }); }
    return out;
  };
  const rasterizePdf = async (f, password = '', scale = 1.5, quality = .88) => rasterizePages(await renderPdfPages(f, password, scale, quality));
  const openRedactEditor = async (f, pageNo, password) => {
    const page = await pdfjsLib.getDocument({ data: new Uint8Array(await f.arrayBuffer()), password }).promise;
    if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > page.numPages) { await page.destroy(); throw new Error(`Chọn trang từ 1 đến ${page.numPages}.`); }
    const p = await page.getPage(pageNo), scale = Math.min(1.6, 1200 / Math.max(p.view[2] - p.view[0], p.view[3] - p.view[1])), viewport = p.getViewport({ scale }), canvas = $('#pdfBlurCanvas');
    canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
    await p.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    redactState = { file: f, pageNo, password, numPages: page.numPages, box: null };
    p.cleanup(); await page.destroy(); $('#pdfBlurEditor').classList.remove('hidden'); $('#pdfBlurSelection').style.display = 'none';
  };
  const imagePdf = async files => {
    const doc = await PDFDocument.create();
    for (const f of files) {
      const image = await embedImage(doc, f), page = doc.addPage(A4), margin = 28;
      const size = image.scale(1), k = Math.min((A4[0] - margin * 2) / size.width, (A4[1] - margin * 2) / size.height);
      page.drawImage(image, { x: (A4[0] - size.width * k) / 2, y: (A4[1] - size.height * k) / 2, width: size.width * k, height: size.height * k });
    }
    return doc;
  };
  const getFiles = () => {
    const files = selected();
    if (!files.length) throw new Error('Chọn tệp trước.');
    return files;
  };
  const run = async () => {
    const action = $('#pdfToolAction').value, files = getFiles();
    if (action === 'redact') {
      const f = files.find(isPdf); if (!f) throw new Error('Chọn file PDF cần che thông tin.');
      await openRedactEditor(f, Number($('#pdfRedactPage').value), $('#pdfToolPassword').value); note('Kéo trên ảnh để chọn vùng cần che kín.'); return;
    }
    if (action === 'extract' || action === 'wordpdf') {
      if (action === 'wordpdf') {
        const f = files.find(x => /\.docx$/i.test(x.name));
        if (!f) throw new Error('Chọn một file .docx.');
        const printWin = window.open('', '_blank');
        if (!printWin) throw new Error('Trình duyệt đã chặn cửa sổ in. Hãy cho phép cửa sổ bật lên rồi thử lại.');
        try {
          const converted = await mammoth.convertToHtml({ arrayBuffer: await f.arrayBuffer() });
          const safe = new DOMParser().parseFromString(converted.value, 'text/html'); sanitize(safe);
          printWin.document.write(`<!doctype html><meta charset="utf-8"><title>${html(name(f))}</title><style>body{font:12pt/1.5 'Times New Roman',serif;max-width:900px;margin:24px auto}table{border-collapse:collapse;width:100%}td,th{border:1px solid #777;padding:4px}img{max-width:100%}@media print{body{margin:0}}</style>`);
          printWin.document.body.innerHTML = safe.body.innerHTML;
          printWin.document.close(); printWin.focus(); setTimeout(() => printWin.print(), 400);
        } catch (e) { printWin.close(); throw e; }
      } else addFiles(files, { focus: true });
      note(action === 'extract' ? 'Đã đưa PDF vào OCR/trích xuất ở danh sách kết quả.' : 'Chọn “Save as PDF / Lưu thành PDF” trong hộp thoại in.');
      return;
    }
    if (action === 'images' || action === 'idcard') {
      const imgs = files.filter(f => f.type.startsWith('image/'));
      if (action === 'idcard') {
        if (imgs.length < 2) throw new Error('Chọn ảnh mặt trước và mặt sau của thẻ.');
        const doc = await PDFDocument.create(), page = doc.addPage(A4), w = 243.4, h = 153.4;
        for (let i = 0; i < 2; i++) {
          const image = await embedImage(doc, imgs[i]), s = image.scale(1), k = Math.min(w / s.width, h / s.height);
          page.drawImage(image, { x: (A4[0] - w * k) / 2, y: A4[1] - 100 - h * (i + 1), width: s.width * k, height: s.height * k });
        }
        await download(doc, 'id-card-a4.pdf'); note('Đã tạo PDF A4 hai mặt thẻ.'); return;
      }
      if (!imgs.length) throw new Error('Chọn ảnh JPG, PNG hoặc WebP.');
      await download(await imagePdf(imgs), 'images.pdf'); note(`Đã tạo PDF từ ${imgs.length} ảnh.`); return;
    }
    const pdfs = files.filter(isPdf);
    if (!pdfs.length) throw new Error('Thao tác này cần ít nhất một file PDF.');
    if (action === 'lock' || action === 'unlock') {
      const f = pdfs[0], password = $('#pdfToolPassword').value;
      if (!password) throw new Error(action === 'lock' ? 'Nhập mật khẩu cần đặt cho PDF.' : 'Nhập mật khẩu mở PDF.');
      if (action === 'unlock') { await download(await rasterizePdf(f, password), `${name(f)}-unlocked.pdf`); note('Đã mở và xuất lại PDF dạng ảnh.'); return; }
      const ownerPassword = $('#pdfToolOwnerPassword').value || password;
      const kit = new PDFKitDocument({ autoFirstPage: false, userPassword: password, ownerPassword, pdfVersion: '1.7ext3', permissions: { printing: 'highResolution', copying: false, modifying: false, annotating: false } });
      const pages = await renderPdfPages(f), chunks = [];
      const blob = await new Promise((resolve, reject) => {
        kit.on('data', chunk => chunks.push(chunk)); kit.on('end', () => resolve(new Blob(chunks, { type: 'application/pdf' }))); kit.on('error', reject);
        for (const page of pages) { kit.addPage({ size: [page.width, page.height], margin: 0 }); kit.image(dataUrl(page.bytes), 0, 0, { width: page.width, height: page.height }); }
        kit.end();
      });
      saveBlob(blob, `${name(f)}-locked.pdf`); note('Đã khóa PDF bằng mật khẩu.'); return;
    }
    if (action === 'merge') {
      if (pdfs.length < 2) throw new Error('Chọn ít nhất hai file PDF để gộp.');
      const out = await PDFDocument.create();
      for (const f of pdfs) { const src = await loadPdf(f), pages = await out.copyPages(src, src.getPageIndices()); pages.forEach(p => out.addPage(p)); }
      await download(out, 'merged.pdf'); note(`Đã gộp ${pdfs.length} file PDF.`); return;
    }
    const f = pdfs[0], src = await loadPdf(f), count = src.getPageCount();
    if (action === 'split') {
      const zip = new JSZip();
      for (let i = 0; i < count; i++) { const part = await PDFDocument.create(); part.addPage((await part.copyPages(src, [i]))[0]); zip.file(`${name(f)}-page-${String(i + 1).padStart(3, '0')}.pdf`, await part.save()); }
      saveBlob(await zip.generateAsync({ type: 'blob' }), `${name(f)}-pages.zip`); note(`Đã tách ${count} trang vào ZIP.`); return;
    }
    if (action === 'reorder') {
      const ids = orderIndices($('#pdfToolOrder').value, count), out = await PDFDocument.create();
      (await out.copyPages(src, ids)).forEach(p => out.addPage(p)); await download(out, `${name(f)}-reordered.pdf`); note('Đã sắp xếp lại trang.'); return;
    }
    if (action === 'rotate') {
      const turn = Number($('#pdfToolDegrees').value), ids = new Set(ranges($('#pdfToolPages').value, count));
      src.getPages().forEach((page, i) => { if (ids.has(i)) page.setRotation(PDFLib.degrees(page.getRotation().angle + turn)); });
      await download(src, `${name(f)}-rotated.pdf`); note(`Đã xoay ${ids.size} trang.`); return;
    }
    if (action === 'watermark') {
      const text = $('#pdfToolMark').value.trim(); if (!text) throw new Error('Nhập nội dung dấu mờ.');
      for (const page of src.getPages()) {
        const { width, height } = page.getSize(), c = document.createElement('canvas'), size = Math.max(24, Math.round(Math.min(width, height) / 8));
        c.width = Math.ceil(width * 2); c.height = Math.ceil(height * 2);
        const x = c.getContext('2d'); x.translate(c.width / 2, c.height / 2); x.rotate(-Math.PI / 5); x.font = `bold ${size * 2}px sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = 'rgba(120,120,120,.24)'; x.fillText(text, 0, 0, c.width * .88);
        const blob = await new Promise(resolve => c.toBlob(resolve, 'image/png'));
        const image = await src.embedPng(await blob.arrayBuffer()); page.drawImage(image, { x: 0, y: 0, width, height }); c.width = c.height = 0;
      }
      await download(src, `${name(f)}-watermarked.pdf`); note('Đã đóng dấu mờ lên các trang.'); return;
    }
    if (action === 'sign') {
      const signature = files.find(x => x.type.startsWith('image/'));
      if (!signature) throw new Error('Chọn thêm ảnh chữ ký PNG/JPG trong cùng lần chọn tệp.');
      const image = await embedImage(src, signature), size = image.scale(1), ids = new Set(ranges($('#pdfToolPages').value, count));
      for (const i of ids) {
        const page = src.getPage(i), { width, height } = page.getSize(), k = Math.min(150 / size.width, 60 / size.height, 1);
        page.drawImage(image, { x: Math.max(24, width - size.width * k - 42), y: 32, width: size.width * k, height: size.height * k });
      }
      await download(src, `${name(f)}-signed.pdf`); note(`Đã chèn ảnh chữ ký vào ${ids.size} trang.`); return;
    }
    if (action === 'compress') {
      await download(await rasterizePdf(f, '', 1.25, .72), `${name(f)}-compressed.pdf`); note('Đã tạo nén PDF dạng ảnh.'); return;
    }
    throw new Error('Thao tác chưa hỗ trợ.');
  };
  const sync = () => {
    const action = $('#pdfToolAction').value;
    document.querySelectorAll('.pdfkit-opt').forEach(x => x.classList.toggle('hidden', !x.dataset.action.split(' ').includes(action)));
    if (action !== 'redact') { $('#pdfBlurEditor').classList.add('hidden'); redactState = null; }
  };
  const overlay = $('#pdfBlurOverlay'), selection = $('#pdfBlurSelection'); let dragStart = null;
  overlay.addEventListener('pointerdown', e => {
    if (!redactState) return; const r = $('#pdfBlurCanvas').getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    dragStart = { x, y }; overlay.setPointerCapture(e.pointerId); selection.style.display = 'block'; selection.style.left = `${x * 100}%`; selection.style.top = `${y * 100}%`; selection.style.width = '0'; selection.style.height = '0';
  });
  overlay.addEventListener('pointermove', e => {
    if (!dragStart || !redactState) return; const r = $('#pdfBlurCanvas').getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    const x0 = Math.min(dragStart.x, x), y0 = Math.min(dragStart.y, y), w = Math.abs(x - dragStart.x), h = Math.abs(y - dragStart.y);
    selection.style.left = `${x0 * 100}%`; selection.style.top = `${y0 * 100}%`; selection.style.width = `${w * 100}%`; selection.style.height = `${h * 100}%`;
    redactState.box = { x: x0, y: y0, w, h };
  });
  overlay.addEventListener('pointerup', () => { dragStart = null; });
  $('#pdfBlurApply').addEventListener('click', async e => {
    if (!redactState?.box || redactState.box.w < .004 || redactState.box.h < .004) { note('Kéo chọn một vùng đủ lớn trước khi che.'); return; }
    const button = e.currentTarget; button.disabled = true;
    try {
      const state = redactState, pages = await renderPdfPages(state.file, state.password), item = pages[state.pageNo - 1];
      const image = await createImageBitmap(new Blob([item.bytes], { type: 'image/jpeg' })), c = document.createElement('canvas');
      c.width = image.width; c.height = image.height; const ctx = c.getContext('2d'); ctx.drawImage(image, 0, 0); image.close?.();
      ctx.fillStyle = '#111'; ctx.fillRect(Math.round(state.box.x * c.width), Math.round(state.box.y * c.height), Math.max(1, Math.round(state.box.w * c.width)), Math.max(1, Math.round(state.box.h * c.height)));
      const blob = await new Promise((resolve, reject) => c.toBlob(x => x ? resolve(x) : reject(new Error('Không tạo được trang đã che.')), 'image/jpeg', .94));
      item.bytes = new Uint8Array(await blob.arrayBuffer()); c.width = c.height = 0;
      await download(await rasterizePages(pages), `${name(state.file)}-redacted.pdf`);
      $('#pdfBlurEditor').classList.add('hidden'); redactState = null; note('Đã che vùng chọn và xuất PDF đã làm phẳng.');
    } catch (err) { note(err.message || String(err)); }
    finally { button.disabled = false; }
  });
  $('#pdfToolAction').addEventListener('change', sync); sync();
  $('#pdfToolRun').addEventListener('click', async e => {
    const button = e.currentTarget; button.disabled = true; note('Đang xử lý…');
    try { await run(); } catch (err) { note(err.message || String(err)); }
    finally { button.disabled = false; }
  });
})();
