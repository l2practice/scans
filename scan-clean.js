/* Lọc dấu chữ của ứng dụng quét ("Scanned with CamScanner"…) khỏi kết quả PDF/ảnh.
   Ý tưởng từ SCANNER_WATERMARK_PATTERNS của Media2MD Studio (MIT); mở rộng thêm các app quét phổ biến và tiếng Việt.
   Chỉ bỏ DÒNG chỉ gồm watermark (sau khi bỏ thẻ HTML), không đụng tới dòng có nội dung khác. */
(function (root) {
  'use strict';
  const APP = '(?:cs\\s*)?(?:camscanner|cam\\s*scanner|tapscanner|tap\\s*scanner|genius\\s*scan|adobe\\s*scan|microsoft\\s*lens|office\\s*lens|clear\\s*scanner|scanner\\s*pro|notebloc|vflat|swiftscan|simplescan|scanbot|clearscan)';
  const LEAD = '(?:scanned\\s+(?:with|by|using)|được\\s+quét\\s+(?:bằng|bởi|với)|quét\\s+(?:bằng|bởi|với)|scan\\s+(?:with|by)|created\\s+(?:with|by)|made\\s+with)';
  const PATS = [
    new RegExp('^\\s*' + LEAD + '\\s*$', 'i'),                                  // "Scanned with" nằm riêng một dòng
    new RegExp('^\\s*(?:' + LEAD + '\\s*)?' + APP + '[™®©]?\\s*$', 'i'),         // "CamScanner", "Scanned with CamScanner"
    new RegExp('^\\s*' + LEAD + '\\s*' + APP + '.*$', 'i'),                     // kèm đuôi (liên kết, khẩu hiệu)
  ];
  const plain = l => l.replace(/<!--[\s\S]*?-->|<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
  function isWatermark(line) { const t = plain(line); return !!t && t.length < 80 && PATS.some(p => p.test(t)); }
  function strip(md) {
    if (!md) return md;
    const out = md.split('\n').filter(l => !isWatermark(l)); const s = out.join('\n');
    return s.length === md.length ? md : s.replace(/\n{3,}/g, '\n\n').trimEnd();
  }
  root.SCANCLEAN = { strip, isWatermark };
})(typeof window !== 'undefined' ? window : globalThis);
