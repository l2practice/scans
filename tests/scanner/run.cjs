// Lõi quét tài liệu: dò 4 góc trên ảnh chụp giả (nền gỗ tối, trang nghiêng + méo phối cảnh), nắn lại, lọc ảnh, dựng PDF có lớp chữ vô hình.
//   NODE_PATH=$(npm root -g) node tests/scanner/run.cjs   (hoặc qua tests/run-all.cjs)
const { chromium } = require('playwright'); const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
(async () => {
  const port = process.env.PORT || 8765, b = await chromium.launch(), p = await (await b.newContext({ viewport: { width: 1200, height: 900 } })).newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
  await p.goto(`http://localhost:${port}/index.html`); await p.waitForTimeout(500); await require('./synth.cjs').install(p);
  const r = await p.evaluate(async () => {
    const out = {};
    const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
    const { page, photo, quadPx, W, H } = makeScene(); out.quadPx = quadPx.map(q => [Math.round(q.x), Math.round(q.y)]);
    // 1) dò góc
    const det = SCN.detectQuad(photo), gt = quadPx.map(q => ({ x: q.x / W, y: q.y / H }));
    out.found = det.found; out.maxCornerErr = Math.max(...det.quad.map((q, i) => Math.hypot((q.x - gt[i].x) * W, (q.y - gt[i].y) * H))); out.conf = det.conf;
    out.photoUrl = photo.toDataURL('image/jpeg', 0.8);
    // 2) nắn
    const wp = SCN.warp(photo, det.quad, 1600); out.warpSize = [wp.width, wp.height]; out.warpUrl = SCN.enhance(wp, 'color').toDataURL('image/jpeg', 0.85); out.aspectErr = Math.abs(wp.width / wp.height - 800 / 1100) / (800 / 1100);
    const gsm = c => { const s = mk(60, 82); s.getContext('2d').drawImage(SCN.enhance(c, 'gray'), 0, 0, 60, 82); const d = s.getContext('2d').getImageData(0, 0, 60, 82).data, o = []; for (let i = 0; i < d.length; i += 4) o.push(d[i]); return o; };
    const ncc = (x, y) => { const n = x.length, mx = x.reduce((p, q) => p + q, 0) / n, my = y.reduce((p, q) => p + q, 0) / n; let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; } return sxy / Math.sqrt(sxx * syy); };
    out.ncc = ncc(gsm(page), gsm(wp));
    // 3) lọc ảnh
    const bw = SCN.enhance(wp, 'bw'), bd = bw.getContext('2d').getImageData(0, 0, bw.width, bw.height).data; let mid = 0, white = 0; for (let i = 0; i < bd.length; i += 4) { if (bd[i] !== 0 && bd[i] !== 255) mid++; if (bd[i] === 255) white++; } out.bwMid = mid; out.bwWhite = white / (bd.length / 4);
    const col = SCN.enhance(wp, 'color'), cd = col.getContext('2d').getImageData(8, 8, 6, 6).data; out.colorTopLeft = cd[0]; // vùng giấy sát góc sau nắn: phải sáng
    // 4) trang đã phẳng thì không cắt
    out.flatFound = SCN.detectQuad(page).found;
    // 5) PDF
    const jp = await SCN.toJpeg(SCN.enhance(page, 'color'), 0.85);
    const words = [{ t: 'CỘNG', x0: 160, y0: 55, x1: 260, y1: 95 }, { t: 'HÒA', x0: 270, y0: 55, x1: 340, y1: 95 }, { t: 'Nguyễn', x0: 70, y0: 150, x1: 180, y1: 180 }, { t: 'được', x0: 190, y0: 150, x1: 250, y1: 180 }, { t: 'Việt', x0: 260, y0: 150, x1: 320, y1: 180 }];
    const blob = await SCN.buildPdf([{ jpeg: jp, w: 800, h: 1100, words }, { jpeg: jp, w: 800, h: 1100 }], { title: 'Thử nghiệm', dpi: 100 });
    const bytes = new Uint8Array(await blob.arrayBuffer()); out.pdfBytes = Array.from(bytes);
    const pdf = await pdfjsLib.getDocument({ data: bytes }).promise; out.pdfPages = pdf.numPages; const tc = await (await pdf.getPage(1)).getTextContent(); out.pdfText = tc.items.map(i => i.str).join('|'); out.fontLen = SCN.glyphlessFont().length;
    const tc2 = await (await pdf.getPage(2)).getTextContent(); out.page2Text = tc2.items.length;
    return out;
  });
  if (process.env.DUMP) { for (const k of ['photoUrl', 'warpUrl']) fs.writeFileSync(path.join(process.env.DUMP, k + '.jpg'), Buffer.from(r[k].split(',')[1], 'base64')); } delete r.photoUrl; delete r.warpUrl;
  const bytes = Buffer.from(r.pdfBytes), f = path.join(os.tmpdir(), 'scanner-test.pdf'); fs.writeFileSync(f, bytes); delete r.pdfBytes;
  let pdftext = '', fonts = '', info = ''; try { pdftext = execFileSync('pdftotext', [f, '-'], { encoding: 'utf8' }); fonts = execFileSync('pdffonts', [f], { encoding: 'utf8' }); info = execFileSync('pdfinfo', [f], { encoding: 'utf8' }); execFileSync('pdftoppm', ['-r', '40', '-png', '-f', '1', '-l', '1', f, path.join(os.tmpdir(), 'scanner-test')]); } catch (e) { r.poppler = 'lỗi: ' + (e.stderr || e.message).slice(0, 200); }
  console.log(JSON.stringify(r)); console.log('pdftotext:', JSON.stringify(pdftext.trim())); console.log(fonts.trim().split('\n').slice(0, 3).join('\n')); console.log(info.split('\n').filter(l => /Pages|Page size|Title/.test(l)).join(' | '));
  const ok = r.found && r.maxCornerErr < 8 && r.aspectErr < 0.06 && r.ncc > 0.8 && r.bwMid === 0 && r.bwWhite > 0.7 && r.colorTopLeft > 200 && r.flatFound === false && r.pdfPages === 2 && /CỘNG/.test(r.pdfText) && /Nguyễn/.test(r.pdfText) && /được/.test(r.pdfText) && r.page2Text === 0 && /Nguyễn/.test(pdftext) && /Việt/.test(pdftext) && !r.poppler && errs.length === 0;
  console.log(ok ? 'PASS' : 'FAIL', errs.slice(0, 3)); await b.close(); process.exit(ok ? 0 : 1);
})();
