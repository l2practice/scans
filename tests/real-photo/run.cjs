// Ảnh chụp thật (bảng từ vựng tiếng Anh, ô tô xám, bóng đổ): phải nắn thẳng, nhận ra tiếng Anh và đọc đủ từ khoá; có nút "Lưu bản scan PDF" mở trình quét.
const { chromium } = require('playwright'); const fs = require('fs'), path = require('path');
(async () => {
  const port = process.env.PORT || 8765, b = await chromium.launch(), p = await (await b.newContext({ viewport: { width: 1200, height: 900 } })).newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto(`http://localhost:${port}/index.html`); await p.waitForTimeout(500);
  const b64 = fs.readFileSync(path.join(__dirname, 'vocab-table.jpg')).toString('base64');
  const want = 'censor censorship examine inspect duplicate twin extract withdraw victim collocation fierce strong powerful slightly better identical exactly indistinguishable impulsive attempt manipulate influence control overstate exaggerate dramatize proliferate increase multiply rational reasonable rival opponent competitor vet scrutinize carefully vocabulary synonym meaning advertising'.split(' ');
  await p.evaluate(async b64 => { const f = new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], 'vocab.jpg', { type: 'image/jpeg' }); await addFiles([f]); }, b64);
  await p.waitForFunction(() => items.length === 1 && items[0].status === 'done', null, { timeout: 300000 });
  const R = await p.evaluate(want => { const it = items[0], t = it.md.replace(/<[^>]+>/g, ' ').toLowerCase(); return { info: it.info, hit: want.filter(w => t.includes(w)).length, total: want.length, viChars: (t.match(/[ăâđêôơư]/g) || []).length, scanBtn: !!it.node.querySelector('button[title^="Mở trình quét"]') }; }, want);
  // cấu trúc bảng: tiêu đề thành chữ, đủ 15 hàng đánh số, mỗi từ nằm cùng hàng với nghĩa của nó; Word xuất ra có 1 bảng 16 hàng
  Object.assign(R, await p.evaluate(async () => {
    const md = items[0].md, rows = (md.match(/<tr>/g) || []).length, rowOf = k => (md.split('\n').find(l => l.includes(k)) || '');
    const blob = await exportBlob(md, 'docx', 'vocab.jpg', null, null), z = await JSZip.loadAsync(await blob.arrayBuffer()), xml = await z.file('word/document.xml').async('string');
    return { title: /<b>SET 2: ADVERTISING/.test(md), rows, overstate: /exaggerate/.test(rowOf('overstate')) && /dramatize/.test(rowOf('overstate')), vet: /scrutinize/.test(rowOf('vet')), attempt: /in an attempt to/.test(md), docxTables: (xml.match(/<w:tbl>/g) || []).length, docxRows: (xml.match(/<w:tr[ >]/g) || []).length };
  }));
  console.log(JSON.stringify(R));
  await p.click('button[title^="Mở trình quét"]'); await p.waitForFunction(() => __scn.pages.length === 1 && !__scn.busy, null, { timeout: 60000 }); R.scanOpened = await p.isVisible('#scn');
  // xuất PDF scan từ chính ảnh này: lớp chữ phải là tiếng Anh (không bịa dấu) và tìm được từ khoá
  const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 240000 }), p.click('#scnPdf')]); const f = path.join(require('os').tmpdir(), 'real-photo.pdf'); await dl.saveAs(f);
  const txt = require('child_process').execFileSync('pdftotext', [f, '-'], { encoding: 'utf8' }).toLowerCase(); R.pdfHit = want.filter(w => txt.includes(w)).length; R.pdfVi = (txt.match(/[ăâđêôơư]/g) || []).length; console.log(JSON.stringify(R));
  const ok = R.title && R.rows === 16 && R.overstate && R.vet && R.attempt && R.docxTables === 1 && R.docxRows === 16 && R.pdfHit >= 34 && R.pdfVi <= 3 && /nắn thẳng/.test(R.info) && /tiếng Anh/.test(R.info) && R.hit >= 34 && R.viChars <= 3 && R.scanBtn && R.scanOpened && errs.length === 0;
  console.log(ok ? 'PASS' : 'FAIL', errs.slice(0, 3)); await b.close(); process.exit(ok ? 0 : 1);
})();
