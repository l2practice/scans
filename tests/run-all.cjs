// Chạy toàn bộ bài kiểm tra hồi quy bằng một lệnh (tự bật máy chủ tĩnh):
//   NODE_PATH=$(npm root -g) node tests/run-all.cjs [tên-thư-mục-test ...]
// Mỗi thư mục tests/<tên>/run.cjs là một bài; tests/*.test.mjs là bài không cần trình duyệt.
const { spawn } = require('child_process'), fs = require('fs'), path = require('path'), http = require('http');
const root = path.resolve(__dirname, '..'), port = process.env.PORT || '8765', only = process.argv.slice(2);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.traineddata': 'application/octet-stream' };
const srv = http.createServer((q, s) => { const f = path.join(root, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html')); if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end(); } s.writeHead(200, { 'Content-Type': mime[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(s); });
const run = (j) => new Promise(res => { let out = ''; const c = spawn(j.cmd[0], j.cmd.slice(1), { cwd: root, env: { ...process.env, PORT: port } }); c.stdout.on('data', d => out += d); c.stderr.on('data', d => out += d); const to = setTimeout(() => c.kill(), 900000); c.on('close', code => { clearTimeout(to); res({ ok: code === 0, out }); }); });
srv.listen(+port, async () => {
  const jobs = [];
  for (const d of fs.readdirSync(__dirname, { withFileTypes: true })) {
    if (d.isDirectory() && fs.existsSync(path.join(__dirname, d.name, 'run.cjs'))) jobs.push({ name: d.name, cmd: ['node', path.join(__dirname, d.name, 'run.cjs')] });
    else if (d.isFile() && d.name.endsWith('.test.mjs')) jobs.push({ name: d.name, cmd: ['node', path.join(__dirname, d.name)] });
  }
  let fail = 0;
  for (const j of jobs.filter(j => !only.length || only.includes(j.name))) {
    const t = Date.now(), r = await run(j); if (!r.ok) fail++;
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${j.name}  (${((Date.now() - t) / 1000).toFixed(0)}s)`); if (!r.ok) console.log(r.out.split('\n').slice(-8).join('\n'));
  }
  console.log(fail ? `${fail} bài lỗi` : 'Tất cả đạt'); srv.close(); process.exit(fail ? 1 : 0);
});
