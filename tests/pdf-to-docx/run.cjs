// Kiểm tra PDF → Word giữ định dạng: tạo PDF thử (hình, bảng, màu, danh sách, mã), chuyển bằng app, mở file .docx và đếm.
//   python3 -m http.server 8765 &      NODE_PATH=$(npm root -g) node tests/pdf-to-docx/run.cjs
const { chromium } = require('playwright'); const fs = require('fs'), os = require('os'), path = require('path');
(async () => {
  const port = process.env.PORT || 8765, pdf = path.join(os.tmpdir(), 'pdf-to-docx-test.pdf'), b = await chromium.launch();
  const g = await b.newPage(); await g.goto('file://' + path.resolve(__dirname, 'page.html')); await g.waitForTimeout(500);
  await g.pdf({ path: pdf, format: 'A4', printBackground: true, preferCSSPageSize: true });
  const p = await (await b.newContext({ viewport: { width: 1300, height: 1000 } })).newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
  await p.goto(`http://localhost:${port}/index.html`); await p.waitForTimeout(500); await p.evaluate(() => { document.getElementById('layout').checked = true; });
  await p.setInputFiles('#pick', [pdf]); await p.waitForFunction(() => items.length == 1 && items[0].status === 'done', null, { timeout: 300000 });
  const r = await p.evaluate(async () => {
    const it = items[0], bl = await exportBlob(it.md, 'docx', 'x', null, it.meta), z = await JSZip.loadAsync(await bl.arrayBuffer()), xml = await z.file('word/document.xml').async('string');
    const media = Object.keys(z.files).filter(n => /^word\/media\/./.test(n) && !z.files[n].dir).length, cnt = re => (xml.match(re) || []).length;
    return { media, drawings: cnt(/<w:drawing>/g), tables: cnt(/<w:tbl>/g), borders: cnt(/<w:tblBorders>/g), center: cnt(/<w:jc w:val="center"\/>/g), red: cnt(/w:color w:val="C00000"/gi), blue: cnt(/w:color w:val="1F4E79"/gi), arial: cnt(/w:ascii="Arial"/g), mono: cnt(/Consolas/g), bullets: (it.md.match(/• /g) || []).length, sizeTitle: cnt(/<w:sz w:val="40"\/>/g), pages: (it.md.match(/<!-- Trang/g) || []).length };
  });
  console.log(JSON.stringify(r));
  const ok = r.media === 3 && r.drawings === 3 && r.tables >= 2 && r.red >= 1 && r.blue >= 2 && r.arial > 0 && r.mono >= 1 && r.bullets === 2 && r.sizeTitle >= 1 && errs.length === 0;
  console.log(ok ? 'PASS' : 'FAIL', errs.length ? JSON.stringify(errs.slice(0, 3)) : ''); await b.close(); process.exit(ok ? 0 : 1);
})();
