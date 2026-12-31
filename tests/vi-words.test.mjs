// Chạy: node tests/vi-words.test.mjs   — từ điển từ ghép (vi-words.js): gợi ý cụm mất dấu hoàn toàn, không dương tính giả trên văn bản đúng.
import assert from 'node:assert/strict'; import fs from 'node:fs';
await import('../vi-data.js'); await import('../vi-freq.js'); await import('../vi-words.js'); await import('../vi-syllables.js');
const VI = globalThis.VI; VI.init(globalThis.VI_DATA.syllables); VI.initFreq(globalThis.VI_FREQ.freq); const nw = VI.initWords(globalThis.VI_WORDS.words);
let pass = 0; const t = (name, fn) => { try { fn(); pass++; console.log('PASS ', name); } catch (e) { console.log('FAIL ', name, '\n     ', e.message); process.exitCode = 1; } };
t('đã nạp > 50.000 từ ghép', () => assert.ok(nw > 50000, nw));
t('isWord', () => { assert.ok(VI.isWord('văn bản')); assert.ok(VI.isWord('Dân tộc')); assert.ok(!VI.isWord('văn bán')); });
t('cụm mất dấu hoàn toàn → gợi ý cả từ', () => {
  const sg = x => VI.asciiPairSuspects(x).map(h => h.text + '→' + h.suggestion);
  assert.deepEqual(sg('Chúng tôi tôn trọng các dan toc thiểu số và các hoạt động của họ'), ['dan toc→dân tộc']);
  assert.deepEqual(sg('Tài liệu này gửi tới ban giam hieu của trường đại học và các khoa'), ['ban giam hieu→ban giám hiệu']);
  assert.deepEqual(sg('We use the can do approach'), []);                       // đoạn tiếng Anh: bỏ qua
  assert.deepEqual(sg('Văn bản này có file mat khau, dùng để đăng nhập hệ thống của trường'), ['mat khau→mật khẩu']);
});
t('asciiPairSeq trên mảng (lớp chữ PDF)', () => { const r = VI.asciiPairSeq(['dan', 'toc', 'viet'], [true, true], [true, true, false]); assert.equal(r.length, 1); assert.deepEqual(r[0].fixed, ['dân', 'tộc']); });
// Dương tính giả: văn bản tiếng Việt ĐÚNG không được bị đổi nhiều. Đo trên mọi tệp .md/.txt trong repo (README, docs…).
t('không có dương tính giả trên văn bản đúng (README…)', () => {
  let toks = 0, ch = []; for (const f of fs.readdirSync(new URL('..', import.meta.url)).filter(f => /\.(md|txt)$/i.test(f))) {
    const text = fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8').split('\n').filter(l => !/^\s*(```|\||#|[-*] `)/.test(l) && !/→/.test(l)).join('\n');
    toks += VI.tokenize(text).length; ch.push(...VI.asciiPairSuspects(text).map(c => `${f}: ${c.text}→${c.suggestion}`));
  }
  console.log(`      ${toks} token, ${ch.length} chỗ bị đổi`, ch.slice(0, 12));
  assert.ok(toks > 1000 && ch.length === 0, ch.join('; '));
});
console.log(`\n${pass} đạt`);
