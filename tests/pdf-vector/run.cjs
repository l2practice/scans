// Hình vector: PDF có biểu đồ SVG (cột + đường + nhãn trục) kèm chú thích "Hình 1", một sơ đồ gồm 2 mảnh chung chú thích "Hình 2", khung chữ viền, đường kẻ trang trí.
// Kỳ vọng: đúng 2 hình (ảnh) được tách, nhãn trục nằm trong ảnh (không lặp thành chữ), chú thích và đoạn văn vẫn là chữ, khung chữ KHÔNG thành hình.
//   python3 -m http.server 8765 &      NODE_PATH=$(npm root -g) node tests/pdf-vector/run.cjs
const { chromium } = require('playwright'); const os = require('os'), path = require('path');
(async () => {
  const port = process.env.PORT || 8765, pdf = path.join(os.tmpdir(), 'pdf-vector-test.pdf'), b = await chromium.launch();
  const g = await b.newPage();
  const bars = [60, 110, 80, 140, 100].map((h, i) => `<rect x="${40 + i * 44}" y="${170 - h}" width="30" height="${h}" fill="#4472c4"/><text x="${44 + i * 44}" y="186" font-size="11">Q${i + 1}</text>`).join('');
  const chart = `<svg width="300" height="200" xmlns="http://www.w3.org/2000/svg"><line x1="36" y1="10" x2="36" y2="170" stroke="#000"/><line x1="36" y1="170" x2="280" y2="170" stroke="#000"/>${bars}<polyline points="55,100 99,60 143,90 187,40 231,70" fill="none" stroke="#c00" stroke-width="2"/><circle cx="55" cy="100" r="4" fill="#c00"/><circle cx="99" cy="60" r="4" fill="#c00"/><circle cx="143" cy="90" r="4" fill="#c00"/></svg>`;
  const flow = `<svg width="150" height="70" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="15" width="50" height="35" fill="#ffe699" stroke="#333"/><path d="M52 32 L95 32" stroke="#333"/><polygon points="95,26 105,32 95,38" fill="#333"/><ellipse cx="125" cy="32" rx="22" ry="17" fill="#c5e0b4" stroke="#333"/></svg>`;
  const html = `<html><body style="margin:30px;font:15px Arial"><h2>Báo cáo doanh thu</h2><hr><p>Đoạn mở đầu nói về doanh thu theo quý của công ty trong năm vừa qua.</p>${chart}<p>Hình 1. Doanh thu theo quý</p><p>Đoạn giữa mô tả quy trình xử lý đơn hàng và các bước kiểm tra.</p><div style="display:flex;gap:30px">${flow}${flow}</div><p>Hình 2. Quy trình xử lý đơn hàng</p><div style="border:2px solid #333;padding:8px;width:380px">Lưu ý: khung chữ này có viền nhưng chỉ là văn bản, không phải hình minh hoạ cần tách ra.</div><p>Kết luận cuối cùng của báo cáo.</p></body></html>`;
  await g.setContent(html); await g.waitForTimeout(300); await g.pdf({ path: pdf, format: 'A4' });
  const p = await (await b.newContext({ viewport: { width: 1300, height: 1000 } })).newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
  await p.goto(`http://localhost:${port}/index.html`); await p.waitForTimeout(500);
  await p.setInputFiles('#pick', [pdf]); await p.waitForFunction(() => items.length == 1 && items[0].status === 'done', null, { timeout: 300000 });
  const md = await p.evaluate(() => items[0].md); const c = re => (md.match(re) || []).length;
  const r = { imgs: c(/data-img=/g), cap1: c(/Hình 1\. Doanh thu/g), cap2: c(/Hình 2\. Quy trình/g), q1: c(/\bQ1\b/g), body: c(/Đoạn mở đầu/g) + c(/Đoạn giữa/g) + c(/Kết luận cuối/g), box: c(/khung chữ này/g) };
  console.log(JSON.stringify(r)); console.log(md.replace(/\s+/g, ' ').slice(0, 700));
  const ok = r.imgs === 2 && r.cap1 === 1 && r.cap2 === 1 && r.q1 === 0 && r.body === 3 && r.box === 1 && !errs.length;
  console.log(ok ? 'PASS' : 'FAIL', errs.slice(0, 3)); await b.close(); process.exit(ok ? 0 : 1);
})();
