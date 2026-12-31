// Giao diện "Quét ảnh → PDF" đầu-cuối: nạp ảnh chụp giả, tự dò góc, chỉnh tay 1 góc, xem kết quả, tải PDF có lớp chữ (OCR tiếng Việt), chuyển sang OCR → Word.
//   NODE_PATH=$(npm root -g) node tests/scan-ui/run.cjs
const { chromium } = require('playwright'); const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
(async () => {
  const port = process.env.PORT || 8765, b = await chromium.launch(), ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true }), p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
  await p.goto(`http://localhost:${port}/index.html`); await p.waitForTimeout(500); await require('../scanner/synth.cjs').install(p);
  const photoB64 = await p.evaluate(() => makeScene().photo.toDataURL('image/jpeg', 0.9).split(',')[1]), gt = await p.evaluate(() => makeScene().quadPx.map(q => [q.x / 1400, q.y / 1000]));
  const photo = Buffer.from(photoB64, 'base64'); const R = {};
  await p.click('#scnBtn'); R.open = await p.isVisible('#scn');
  await p.setInputFiles('#scnPick', [{ name: 'a.jpg', mimeType: 'image/jpeg', buffer: photo }, { name: 'b.jpg', mimeType: 'image/jpeg', buffer: photo }]);
  await p.waitForFunction(() => __scn.pages.length === 2 && !__scn.busy, null, { timeout: 60000 });
  R.pages = await p.evaluate(() => __scn.pages.length); R.thumbs = await p.locator('#scnThumbs .th').count();
  R.cornerErr = await p.evaluate(g => Math.max(...__scn.pages[0].quad.map((q, i) => Math.hypot((q.x - g[i][0]) * 1400, (q.y - g[i][1]) * 1000))), gt); R.found = await p.evaluate(() => __scn.pages[0].found);
  // kéo góc trên-trái ra xa một đoạn bằng chuột, rồi "Tự dò góc" phải đưa về đúng
  const box = await p.locator('#scnCv').boundingBox(), q0 = await p.evaluate(() => __scn.pages[0].quad[0]);
  await p.mouse.move(box.x + q0.x * box.width, box.y + q0.y * box.height); await p.mouse.down(); await p.mouse.move(box.x + 30, box.y + 30, { steps: 6 }); await p.mouse.up();
  R.dragged = await p.evaluate(() => { const c = __scn.pages[0].quad[0]; return c.x < 0.1 && c.y < 0.1; });
  await p.click('#scnAuto'); R.redetect = await p.evaluate(g => Math.max(...__scn.pages[0].quad.map((q, i) => Math.hypot((q.x - g[i][0]) * 1400, (q.y - g[i][1]) * 1000))), gt);
  await p.click('#scnMode'); await p.waitForFunction(() => __scn.result, null, { timeout: 10000 }); R.resultAspect = await p.evaluate(() => __scn.result.width / __scn.result.height);
  await p.click('#scnMode');
  // xuất PDF có lớp chữ
  const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 240000 }), p.click('#scnPdf')]); const f = path.join(os.tmpdir(), 'scan-ui-test.pdf'); await dl.saveAs(f); R.fileName = dl.suggestedFilename();
  await p.waitForFunction(() => !__scn.busy, null, { timeout: 30000 });
  const txt = execFileSync('pdftotext', [f, '-'], { encoding: 'utf8' }), info = execFileSync('pdfinfo', [f], { encoding: 'utf8' }); R.pdfPages = +(info.match(/Pages:\s+(\d+)/) || [])[1]; R.pageSize = (info.match(/Page size:\s+([^\n]+)/) || [])[1]; R.size = fs.statSync(f).size;
  R.textHas = ['CỘNG', 'HÒA', 'XÃ', 'HỘI', 'văn bản số', 'tài liệu thử nghiệm'].map(s => txt.includes(s)); R.textSample = txt.replace(/\s+/g, ' ').slice(0, 120);
  console.log(JSON.stringify(R));
  // chuyển sang luồng OCR → Word
  await p.click('#scnWord'); await p.waitForFunction(() => items.length >= 1 && items[0].status === 'done', null, { timeout: 300000 }); await p.waitForTimeout(300);
  R.hidden = await p.evaluate(() => document.getElementById('scn').classList.contains('hidden')); R.item = await p.evaluate(() => ({ n: items.length, md: items[0].md.replace(/<!--.*?-->/g, '').slice(0, 160) })); console.log(JSON.stringify(R.item));
  const ok = R.open && R.pages === 2 && R.thumbs === 2 && R.found && R.cornerErr < 8 && R.dragged && R.redetect < 8 && Math.abs(R.resultAspect - 800 / 1100) < 0.05 && R.pdfPages === 2 && /\.pdf$/.test(R.fileName) && R.textHas.every(Boolean) && R.hidden && /CỘNG/i.test(R.item.md) && errs.length === 0;
  console.log(ok ? 'PASS' : 'FAIL', errs.slice(0, 3)); await b.close(); process.exit(ok ? 0 : 1);
})();
