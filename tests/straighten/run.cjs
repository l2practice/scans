// Tự nắn thẳng ảnh chụp trước khi OCR: ảnh chụp xiên trên nền gỗ phải được nắn và đọc tốt hơn; trang scan đã vừa khung phải giữ nguyên.
const { chromium } = require('playwright');
(async () => {
  const port = process.env.PORT || 8765, b = await chromium.launch(), p = await (await b.newContext({ viewport: { width: 1200, height: 900 } })).newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto(`http://localhost:${port}/index.html`); await p.waitForTimeout(500); await require('../scanner/synth.cjs').install(p);
  const dl = await p.evaluate(() => { const s = makeScene(); return { photo: s.photo.toDataURL('image/jpeg', 0.9).split(',')[1], flat: s.page.toDataURL('image/jpeg', 0.9).split(',')[1] }; });
  const run = async (b64, straighten) => {
    await p.evaluate(s => { document.getElementById('straighten').checked = s; }, straighten);
    await p.evaluate(() => { items.length = 0; });
    const n = await p.evaluate(() => items.length);
    await p.evaluate(async b64 => { const f = new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], 'x.jpg', { type: 'image/jpeg' }); await addFiles([f]); }, b64);
    await p.waitForFunction(() => items.length === 1 && items[0].status === 'done', null, { timeout: 300000 });
    return p.evaluate(() => ({ md: items[0].md.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), info: items[0].info }));
  };
  const score = md => { const want = ['CỘNG', 'HÒA', 'XÃ', 'HỘI']; let s = want.filter(w => md.includes(w)).length; s += (md.match(/tài liệu thử nghiệm/g) || []).length; return s; };
  const on = await run(dl.photo, true), off = await run(dl.photo, false), flat = await run(dl.flat, true);
  console.log(on.md.slice(0, 500)); const R = { onInfo: on.info, offInfo: off.info, flatInfo: flat.info, onScore: score(on.md), offScore: score(off.md), flatScore: score(flat.md) };
  console.log(JSON.stringify(R)); const ok = /nắn thẳng/.test(on.info) && !/nắn thẳng/.test(off.info) && !/nắn thẳng/.test(flat.info) && R.onScore >= 15 && R.onScore >= R.offScore * 2 && R.flatScore >= 24 && errs.length === 0;
  console.log(ok ? 'PASS' : 'FAIL', errs.slice(0, 3)); await b.close(); process.exit(ok ? 0 : 1);
})();
