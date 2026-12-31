// Web: điền địa chỉ máy chủ → nút "Word chất lượng cao (máy chủ)" hiện ra, bấm gửi file lên /convert với token và tải về .docx
const { chromium } = require('playwright'), http = require('http'), fs = require('fs'), path = require('path');
const PORT = process.env.PORT || '8765';
(async () => {
  let got = null;
  const mock = http.createServer((q, r) => { const ch = []; q.on('data', c => ch.push(c)); q.on('end', () => { got = { url: q.url, auth: q.headers.authorization, size: Buffer.concat(ch).length };
    r.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization', 'Content-Type': 'application/octet-stream' }); r.end(q.method === 'OPTIONS' ? '' : 'DOCX'); }); }).listen(18090);
  const b = await chromium.launch(), p = await b.newPage({ acceptDownloads: true }); await p.goto(`http://localhost:${PORT}/index.html`);
  await p.evaluate(() => { localStorage.setItem('dc_srv_url', 'http://127.0.0.1:18090'); localStorage.setItem('dc_srv_token', 'tok'); }); await p.reload();
  await p.setInputFiles('#pick', path.join(__dirname, '..', 'real-photo', 'vocab-table.jpg'));
  await p.waitForSelector('.rbar', { timeout: 240000 });
  await p.click('details.more summary');
  const btn = p.locator('button', { hasText: 'Word chất lượng cao (máy chủ)' }); await btn.waitFor();
  const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 30000 }), btn.click()]);
  const R = { file: dl.suggestedFilename(), url: got && got.url, auth: got && got.auth, sent: got && got.size > 1000 };
  await b.close(); mock.close(); console.log(JSON.stringify(R));
  if (R.file !== 'vocab-table.docx' || R.url !== '/convert' || R.auth !== 'Bearer tok' || !R.sent) { console.log('FAIL', R); process.exit(1); } console.log('PASS');
})().catch(e => { console.log('FAIL', e.message); process.exit(1); });
