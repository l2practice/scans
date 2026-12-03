// Chạy: node tests/scan-clean.test.mjs
import assert from 'node:assert/strict';
await import('../scan-clean.js');
const S = globalThis.SCANCLEAN; let pass = 0;
const t = (n, f) => { try { f(); pass++; console.log('PASS ', n); } catch (e) { console.log('FAIL ', n, '\n     ', e.message); process.exitCode = 1; } };
t('bỏ "Scanned with CamScanner"', () => assert.equal(S.strip('Nội dung\n\nScanned with CamScanner\n'), 'Nội dung'));
t('bỏ hai dòng tách rời', () => assert.equal(S.strip('A\nScanned with\nCS CamScanner\nB'), 'A\nB'));
t('bỏ khi bọc thẻ HTML', () => assert.equal(S.strip('A\n<p align="left">Scanned with CamScanner</p>\nB'), 'A\nB'));
t('tiếng Việt', () => assert.equal(S.strip('A\nĐược quét bằng CamScanner\nB'), 'A\nB'));
t('app khác', () => assert.equal(S.strip('A\nScanned by Adobe Scan\nB'), 'A\nB'));
t('giữ dòng có nội dung nói về CamScanner', () => { const s = 'Chúng tôi dùng CamScanner để quét hồ sơ rồi nộp lại.'; assert.equal(S.strip(s), s); });
t('giữ văn bản thường', () => { const s = 'Ngày 3 tháng 12\n\nKính gửi Sở'; assert.equal(S.strip(s), s); });
console.log(pass + ' test đạt');
