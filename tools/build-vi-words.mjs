// Sinh vi-words.js: danh sách từ tiếng Việt nhiều âm tiết (2–4) để kiểm tra "cặp âm tiết có phải một từ không".
// Nguồn: undertheseanlp/dictionary (words.txt; dữ liệu gốc Hồ Ngọc Đức, tudientv, Wiktionary).  Dùng:
//   node tools/build-vi-words.mjs /đường/dẫn/words.txt
// Lọc: chữ thường, NFC, 2–4 âm tiết cách nhau bằng 1 dấu cách, MỌI âm tiết phải có trong bộ âm tiết hợp lệ (vi-data.js) → loại từ ngoại, ký hiệu, rác.
import fs from 'node:fs'; import vm from 'node:vm';
const src = process.argv[2]; if (!src) { console.error('Thiếu đường dẫn words.txt'); process.exit(1); }
const ctx = { globalThis: {} }; vm.createContext(ctx); vm.runInContext(fs.readFileSync(new URL('../vi-data.js', import.meta.url), 'utf8').replace(/^\s*globalThis\./m, 'globalThis.'), ctx);
const data = ctx.globalThis.VI_DATA || ctx.VI_DATA; const SYL = new Set(data.syllables.split(/\s+/).map(s => s.normalize('NFC')));
const by = new Map(); let total = 0, kept = 0;
for (const line of fs.readFileSync(src, 'utf8').split('\n')) {
  if (!line.trim()) continue; let o; try { o = JSON.parse(line); } catch { continue; } total++;
  const t = String(o.text || '').normalize('NFC'); if (t !== t.toLowerCase()) continue;       // bỏ tên riêng viết hoa
  const p = t.split(' '); if (p.length < 2 || p.length > 4 || !p.every(s => SYL.has(s))) continue; // bỏ từ có gạch nối, từ ngoại, 1 âm tiết
  const k = p[0], rest = p.slice(1).join(' '); if (!by.has(k)) by.set(k, new Set()); by.get(k).add(rest); kept++;
}
const body = [...by.keys()].sort((a, b) => a.localeCompare(b, 'vi')).map(k => k + ':' + [...by.get(k)].sort().join(',')).join('|');
fs.writeFileSync(new URL('../vi-words.js', import.meta.url), `// GENERATED - do not edit. Sinh bởi tools/build-vi-words.mjs từ undertheseanlp/dictionary (GPL-3.0 mã nguồn; dữ liệu: Hồ Ngọc Đức, tudientv, Wiktionary). ${kept} từ.\nglobalThis.VI_WORDS = { version: 1, count: ${kept}, words: ${JSON.stringify(body)} };\n`);
console.log(`đọc ${total} mục, giữ ${kept} từ, ${by.size} âm tiết đầu, ${(fs.statSync(new URL('../vi-words.js', import.meta.url)).size / 1024).toFixed(0)} KB`);
