// Đầu/chân trang lặp: PDF 5 trang có header "Giáo trình Ngôn ngữ học", footer "Đại học Đồng Nai", số trang → phải bị bỏ; nội dung mỗi trang giữ nguyên.
//   python3 -m http.server 8765 &      NODE_PATH=$(npm root -g) node tests/running-heads/run.cjs
const { chromium } = require('playwright'); const os = require('os'), path = require('path');
(async () => {
  const port = process.env.PORT || 8765, pdf = path.join(os.tmpdir(), 'running-heads-test.pdf'), b = await chromium.launch();
  const g = await b.newPage();
  const pages = [1, 2, 3, 4, 5].map(n => `<section style="height:1000px;box-sizing:border-box;padding-top:200px;position:relative;page-break-after:always;font:16px Arial"><div style="position:absolute;top:0">Giáo trình Ngôn ngữ học</div><p style="margin:0">Nội dung riêng của trang số ${n} nói về chủ đề ${'abcde'[n - 1]}${'abcde'[n - 1]}.</p><div style="position:absolute;bottom:0;left:0">Đại học Đồng Nai</div><div style="position:absolute;bottom:0;right:0">Trang ${n}</div></section>`).join('');
  await g.setContent(`<html><body style="margin:0">${pages}</body></html>`); await g.waitForTimeout(300);
  await g.pdf({ path: pdf, format: 'A4', margin: { top: '20px', bottom: '20px', left: '30px', right: '30px' } });
  const run = async drop => {
    const p = await (await b.newContext({ viewport: { width: 1300, height: 1000 } })).newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
    await p.goto(`http://localhost:${port}/index.html`); await p.waitForTimeout(500); await p.evaluate(d => { document.getElementById('dropHeads').checked = d; }, drop);
    await p.setInputFiles('#pick', [pdf]); await p.waitForFunction(() => items.length == 1 && items[0].status === 'done', null, { timeout: 300000 });
    const md = (await p.evaluate(() => items[0].md)).replace(/<!--.*?-->/g, ''); await p.close(); return { md, errs };
  };
  const on = await run(true), off = await run(false), c = (s, re) => (s.match(re) || []).length;
  const r = { headOn: c(on.md, /Giáo trình Ngôn ngữ học/g), footOn: c(on.md, /Đại học Đồng Nai/g), numOn: c(on.md, /Trang \d/g), bodyOn: c(on.md, /Nội dung riêng/g), headOff: c(off.md, /Giáo trình Ngôn ngữ học/g), bodyOff: c(off.md, /Nội dung riêng/g) };
  console.log(JSON.stringify(r));
  const ok = r.headOn === 0 && r.footOn === 0 && r.numOn === 0 && r.bodyOn === 5 && r.headOff === 5 && r.bodyOff === 5 && !on.errs.length;
  console.log(ok ? 'PASS' : 'FAIL', on.errs.slice(0, 3)); await b.close(); process.exit(ok ? 0 : 1);
})();
