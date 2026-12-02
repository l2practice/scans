// Chấm khả năng giữ định dạng khi quét ảnh song ngữ Việt–Anh (cần playwright; app chạy ở http://localhost:8765).
//   python3 -m http.server 8765 &      NODE_PATH=$(npm root -g) node tests/format-scan/run.cjs
// Chụp page.html, quét bằng app, rồi so từ/in đậm/in nghiêng với nội dung đã biết của trang.
const { chromium } = require('playwright'); const fs = require('fs'), os = require('os'), path = require('path');
const norm = s => String(s).normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
(async () => {
  const port = process.env.PORT || 8765, png = path.join(os.tmpdir(), 'format-scan-page.png');
  const b = await chromium.launch();
  const shot = await (await b.newContext({ viewport: { width: 1020, height: 900 }, deviceScaleFactor: 1.5 })).newPage();
  await shot.goto('file://' + path.resolve(__dirname, 'page.html')); await shot.waitForTimeout(300); await shot.screenshot({ path: png, fullPage: true });
  const gt = await shot.evaluate(() => { const out = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const el = n.parentElement, cs = getComputedStyle(el); if (!el.closest('h1,h2,p,li,div')) continue; for (const t of n.nodeValue.split(/\s+/)) if (t) out.push({ t, b: parseInt(cs.fontWeight) >= 600, i: cs.fontStyle === 'italic' }); } return out; });
  const p = await (await b.newContext({ viewport: { width: 1300, height: 1000 } })).newPage(); p.on('dialog', d => d.accept());
  await p.goto(`http://localhost:${port}/index.html`); await p.waitForTimeout(500); await p.evaluate(() => { document.getElementById('layout').checked = true; });
  await p.setInputFiles('#pick', [png]); await p.waitForFunction(() => items.length == 1 && items[0].status === 'done', null, { timeout: 200000 });
  const r = await p.evaluate(() => { const doc = mdToDom(items[0].md), out = [], w = document.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { let bo = false, it = false, el = n.parentElement; while (el && el !== doc.body) { if (/^(B|STRONG|H[1-6])$/.test(el.tagName)) bo = true; if (/^(I|EM)$/.test(el.tagName)) it = true; el = el.parentElement; } for (const t of n.nodeValue.split(/\s+/)) if (t) out.push({ t, b: bo, i: it }); } return { md: items[0].md, words: out }; });
  const A = gt.map(x => norm(x.t)), B = r.words.map(x => norm(x.t)), N = A.length, M = B.length, dp = Array.from({ length: N + 1 }, () => new Uint16Array(M + 1));
  for (let i = N - 1; i >= 0; i--) for (let j = M - 1; j >= 0; j--) dp[i][j] = A[i] && A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const pairs = []; for (let i = 0, j = 0; i < N && j < M;) { if (A[i] && A[i] === B[j]) { pairs.push([i, j]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++; }
  const st = k => { let tp = 0, fp = 0, fn = 0; for (const [a, c] of pairs) { const g = gt[a][k], o = r.words[c][k]; if (g && o) tp++; else if (!g && o) fp++; else if (g && !o) fn++; } return { precision: tp / (tp + fp || 1), recall: tp / (tp + fn || 1) }; };
  const rec = pairs.length / A.filter(Boolean).length, bo = st('b'), it = st('i'), bul = (r.md.match(/•/g) || []).length, head = (r.md.match(/^#{1,3} /gm) || []).length;
  console.log(`từ: ${(rec * 100).toFixed(1)}% | đậm P ${(bo.precision * 100).toFixed(0)}% R ${(bo.recall * 100).toFixed(0)}% | nghiêng P ${(it.precision * 100).toFixed(0)}% R ${(it.recall * 100).toFixed(0)}% | đầu dòng • ${bul} (cần 3) | tiêu đề # ${head}`);
  const ok = rec >= 0.97 && bo.precision >= 0.9 && bo.recall >= 0.9 && it.precision >= 0.9 && it.recall >= 0.85 && bul === 3;
  console.log(ok ? 'PASS' : 'FAIL'); await b.close(); process.exit(ok ? 0 : 1);
})();
