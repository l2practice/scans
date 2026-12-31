// Kiểm tra cổng server/app.py: xác thực, giới hạn, định dạng (không cần MinerU/OCRmyPDF thật; mô phỏng MinerU bằng http.server)
const { execFileSync, spawn } = require('child_process'), http = require('http'), path = require('path'), assert = require('assert');
try { execFileSync('python3', ['-c', 'import fastapi,httpx,multipart,uvicorn'], { stdio: 'ignore' }); } catch { console.log('SKIP server (thiếu fastapi/httpx/uvicorn/python-multipart)'); process.exit(0); }
const mock = http.createServer((q, r) => { q.resume(); q.on('end', () => { r.writeHead(200, { 'Content-Type': 'application/octet-stream' }); r.end('FAKEDOCX'); }); }).listen(18000);
const env = { ...process.env, DOC_TOKEN: 'secret', MINERU_URL: 'http://127.0.0.1:18000', MAX_MB: '1' };
const srv = spawn('python3', ['-m', 'uvicorn', 'app:app', '--port', '18080', '--log-level', 'warning'], { cwd: path.join(__dirname, '..', '..', 'server'), env, stdio: 'inherit' });
const send = (tok, fmt, size = 10) => { const fd = new FormData(); fd.append('file', new Blob([Buffer.alloc(size, 65)]), 'a.pdf'); fd.append('format', fmt); return fetch('http://127.0.0.1:18080/convert', { method: 'POST', headers: tok ? { Authorization: 'Bearer ' + tok } : {}, body: fd }); };
(async () => {
  for (let i = 0; i < 50; i++) { try { await fetch('http://127.0.0.1:18080/health'); break; } catch { await new Promise(r => setTimeout(r, 200)); } }
  try {
    assert.strictEqual((await send('', 'docx')).status, 401, 'không token → 401');
    assert.strictEqual((await send('sai', 'docx')).status, 401, 'sai token → 401');
    assert.strictEqual((await send('secret', 'exe')).status, 400, 'format lạ → 400');
    assert.strictEqual((await send('secret', 'docx', 2 << 20)).status, 413, 'quá lớn → 413');
    const ok = await send('secret', 'docx'); assert.strictEqual(ok.status, 200); assert.strictEqual(await ok.text(), 'FAKEDOCX');
    assert.ok(/wordprocessingml/.test(ok.headers.get('content-type')), 'mime docx');
    // OCRmyPDF thật (nếu có): ảnh chụp không DPI → vẫn ra PDF có lớp chữ
    if (require('child_process').spawnSync('which', ['ocrmypdf']).status === 0) {
      const fd = new FormData(); fd.append('file', new Blob([require('fs').readFileSync(path.join(__dirname, '..', 'real-photo', 'vocab-table.jpg'))]), 'v.jpg');
      const r = await fetch('http://127.0.0.1:18080/scan-pdf', { method: 'POST', headers: { Authorization: 'Bearer secret' }, body: fd });
      assert.strictEqual(r.status, 200, 'scan-pdf ảnh không DPI');
      const f = path.join(require('os').tmpdir(), 'dc-scan-test.pdf'); require('fs').writeFileSync(f, Buffer.from(await r.arrayBuffer()));
      const txt = execFileSync('pdftotext', [f, '-'], { encoding: 'utf8' }).toLowerCase(); assert.ok(/censor/.test(txt) && /exaggerate/.test(txt), 'lớp chữ có nội dung');
    } else console.log('(bỏ qua scan-pdf thật: chưa cài ocrmypdf)');
    console.log('PASS server'); const u = require('child_process').spawnSync('node', [path.join(__dirname, 'ui.cjs')], { stdio: 'inherit', env: process.env }); if (u.status) throw new Error('UI máy chủ');
  } catch (e) { console.log('FAIL server', e.message); process.exitCode = 1; } finally { srv.kill(); mock.close(); }
})();
