// PDF có bảng nhiều cột → Word: bảng 11 cột có ô gộp (đường kẻ) + bảng 8 cột không đường kẻ. Kiểm tra bằng cách mở .docx.
//   python3 -m http.server 8765 &      NODE_PATH=$(npm root -g) node tests/pdf-tables/run.cjs
const { chromium } = require('playwright'); const os = require('os'), path = require('path');
(async () => {
  const port = process.env.PORT || 8765, pdf = path.join(os.tmpdir(), 'pdf-tables-test.pdf'), b = await chromium.launch();
  const g = await b.newPage(); await g.goto('file://' + path.resolve(__dirname, 'page.html')); await g.waitForTimeout(400);
  await g.pdf({ path: pdf, format: 'A4', landscape: true, printBackground: true, preferCSSPageSize: true });
  const p = await (await b.newContext({ viewport: { width: 1300, height: 1000 } })).newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
  await p.goto(`http://localhost:${port}/index.html`); await p.waitForTimeout(500); await p.evaluate(() => { document.getElementById('layout').checked = true; });
  await p.setInputFiles('#pick', [pdf]); await p.waitForFunction(() => items.length == 1 && items[0].status === 'done', null, { timeout: 300000 });
  const r = await p.evaluate(async () => {
    const it = items[0], bl = await exportBlob(it.md, 'docx', 'x', null, it.meta), z = await JSZip.loadAsync(await bl.arrayBuffer()), xml = await z.file('word/document.xml').async('string');
    const tbls = xml.split('<w:tbl>').slice(1).map(t => ({ cols: (t.match(/<w:gridCol /g) || []).length, spans: (t.match(/<w:gridSpan /g) || []).length, vm: (t.match(/<w:vMerge/g) || []).length, rows: (t.match(/<w:tr[ >]/g) || []).length }));
    const text = xml.replace(/<[^>]+>/g, ' ');
    return { tbls, landscape: /w:orient="landscape"/.test(xml), has: ['Số tiết', 'Đánh giá', 'Tổng cộng', 'Cả năm', 'Tăng (%)', '1.250', '83,0', 'Thảo luận'].every(w => text.includes(w)) };
  });
  console.log(JSON.stringify(r));
  const [a, c] = r.tbls;
  const ok = r.tbls.length === 2 && a.cols === 11 && a.spans >= 3 && a.vm >= 1 && c.cols === 8 && c.rows === 5 && r.landscape && r.has && errs.length === 0;
  console.log(ok ? 'PASS' : 'FAIL', errs.length ? JSON.stringify(errs.slice(0, 3)) : ''); await b.close(); process.exit(ok ? 0 : 1);
})();
