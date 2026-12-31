/* Lõi quét tài liệu: dò 4 góc trang trong ảnh chụp, nắn phối cảnh, lọc ảnh (màu/xám/đen trắng), dựng PDF (kèm lớp chữ vô hình để tìm kiếm).
   Không dùng thư viện ngoài. Ý tưởng: paperless-ngx (ảnh gốc + lớp chữ vô hình = "sandwich PDF", tự tính DPI) và MinerU (nắn nghiêng/phối cảnh trước khi OCR);
   phần cài đặt là tự viết. Toạ độ góc luôn theo thứ tự TL, TR, BR, BL; bản lưu cho trang dùng toạ độ chuẩn hoá 0..1. */
(function (root) {
  'use strict';
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const FULL = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];

  /* ---------- dò khung trang ---------- */
  function otsu(hist, n) {
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sB = 0, wB = 0, best = 0, thr = 0;
    for (let t = 0; t < 256; t++) {
      wB += hist[t]; if (!wB) continue; const wF = n - wB; if (!wF) break;
      sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) * (mB - mF);
      if (v > best) { best = v; thr = t; }
    }
    return thr;
  }
  function quadOk(q) { // lồi, góc 55–125°, cạnh đối không lệch quá 2 lần
    const ang = i => { const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4]; const v1 = { x: a.x - b.x, y: a.y - b.y }, v2 = { x: c.x - b.x, y: c.y - b.y }; return Math.acos(clamp((v1.x * v2.x + v1.y * v2.y) / (Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y) || 1), -1, 1)) * 180 / Math.PI; };
    for (let i = 0; i < 4; i++) { const a = ang(i); if (a < 55 || a > 125) return false; }
    const w1 = dist(q[0], q[1]), w2 = dist(q[3], q[2]), h1 = dist(q[0], q[3]), h2 = dist(q[1], q[2]);
    return Math.max(w1, w2) / Math.max(1, Math.min(w1, w2)) < 2 && Math.max(h1, h2) / Math.max(1, Math.min(h1, h2)) < 2;
  }
  const polyArea = q => { let s = 0; for (let i = 0; i < 4; i++) { const a = q[i], b = q[(i + 1) % 4]; s += a.x * b.y - b.x * a.y; } return Math.abs(s) / 2; };

  /* Làm mịn bo tròn góc: với mỗi cạnh, gom điểm biên nằm gần cạnh (đoạn giữa 10–90%), khớp đường thẳng (loại ngoại lai), rồi lấy giao điểm hai cạnh kề. Không khớp được thì giữ góc cũ. */
  function refineByEdges(q, pts, lab, id, w, h) {
    const bnd = []; for (const i of pts) { const x = i % w, y = (i / w) | 0; if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || lab[i - 1] !== id || lab[i + 1] !== id || lab[i - w] !== id || lab[i + w] !== id) bnd.push(i); }
    const lines = [];
    for (let e = 0; e < 4; e++) {
      const a = q[e], b = q[(e + 1) % 4], len = Math.hypot(b.x - a.x, b.y - a.y), ux = (b.x - a.x) / len, uy = (b.y - a.y) / len, tol = Math.max(3, len * 0.06);
      let sel = []; for (const i of bnd) { const x = i % w, y = (i / w) | 0, t = ((x - a.x) * ux + (y - a.y) * uy) / len, dn = (x - a.x) * -uy + (y - a.y) * ux; if (t > 0.1 && t < 0.9 && Math.abs(dn) < tol) sel.push([x, y]); }
      let line = null;
      for (let it = 0; it < 3 && sel.length >= 12; it++) {
        let mx = 0, my = 0; for (const p of sel) { mx += p[0]; my += p[1]; } mx /= sel.length; my /= sel.length;
        let sxx = 0, sxy = 0, syy = 0; for (const p of sel) { const dx = p[0] - mx, dy = p[1] - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
        const th = 0.5 * Math.atan2(2 * sxy, sxx - syy); let dx = Math.cos(th), dy = Math.sin(th); if (dx * ux + dy * uy < 0) { dx = -dx; dy = -dy; }
        line = { mx, my, dx, dy }; const res = sel.map(p => Math.abs((p[0] - mx) * -dy + (p[1] - my) * dx)), sorted = res.slice().sort((p, r) => p - r), mad = sorted[sorted.length >> 1] || 0.5, lim = Math.max(1.2, mad * 2.5);
        const keep = sel.filter((_, k) => res[k] <= lim); if (keep.length === sel.length || keep.length < 12) break; sel = keep;
      }
      lines.push(line);
    }
    const meet = (l1, l2) => { const det = l1.dx * l2.dy - l1.dy * l2.dx; if (Math.abs(det) < 1e-3) return null; const t = ((l2.mx - l1.mx) * l2.dy - (l2.my - l1.my) * l2.dx) / det; return { x: l1.mx + l1.dx * t, y: l1.my + l1.dy * t }; };
    const out = q.map(p => ({ ...p })), span = Math.max(w, h) * 0.08;
    for (let c = 0; c < 4; c++) { const l1 = lines[(c + 3) % 4], l2 = lines[c]; if (!l1 || !l2) continue; const p = meet(l1, l2); if (p && Math.hypot(p.x - q[c].x, p.y - q[c].y) < span) out[c] = p; }
    return out;
  }

  /* Trả về {quad (toạ độ chuẩn hoá), found, conf}. Trang = vùng khác màu nền (màu trung vị của viền ảnh); lấy thành phần liên thông lớn nhất, bốn góc là điểm cực trị theo x±y. */
  function detectQuad(src) {
    const S = 560 / Math.max(src.width, src.height), w = Math.max(8, Math.round(src.width * Math.min(1, S))), h = Math.max(8, Math.round(src.height * Math.min(1, S)));
    const c = mk(w, h), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data, N = w * h;
    const bw = Math.max(2, Math.round(Math.min(w, h) * 0.025)), samp = [[], [], []];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < bw || y < bw || x >= w - bw || y >= h - bw) { const p = (y * w + x) * 4; samp[0].push(d[p]); samp[1].push(d[p + 1]); samp[2].push(d[p + 2]); }
    const med = a => { a.sort((p, q) => p - q); return a[a.length >> 1]; }, bg = samp.map(med);
    let diff = new Uint8Array(N); const hist = new Uint32Array(256);
    for (let i = 0, p = 0; i < N; i++, p += 4) { const v = Math.max(Math.abs(d[p] - bg[0]), Math.abs(d[p + 1] - bg[1]), Math.abs(d[p + 2] - bg[2])); diff[i] = v; hist[v]++; }
    { const t = new Uint8Array(N), r = 2; // làm mịn hộp 5x5 (chữ trong trang không cắt rời mép trang)
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, n = 0; for (let dy = -r; dy <= r; dy++) { const yy = y + dy; if (yy < 0 || yy >= h) continue; for (let dx = -r; dx <= r; dx++) { const xx = x + dx; if (xx < 0 || xx >= w) continue; s += diff[yy * w + xx]; n++; } } t[y * w + x] = s / n; }
      diff = t; hist.fill(0); for (let i = 0; i < N; i++) hist[diff[i]]++; }
    const thr = Math.max(22, otsu(hist, N)), mask = new Uint8Array(N); let on = 0;
    for (let i = 0; i < N; i++) if (diff[i] > thr) { mask[i] = 1; on++; }
    if (on < N * 0.08) return { quad: FULL.map(p => ({ ...p })), found: false, conf: 0 };
    // thành phần liên thông lớn nhất (4 láng giềng)
    const lab = new Int32Array(N); let best = 0, bestN = 0, id = 0; const st = new Int32Array(N);
    for (let s0 = 0; s0 < N; s0++) {
      if (!mask[s0] || lab[s0]) continue; id++; let sp = 0, cnt = 0; st[sp++] = s0; lab[s0] = id;
      while (sp) { const p = st[--sp]; cnt++; const x = p % w, y = (p / w) | 0; if (x > 0 && mask[p - 1] && !lab[p - 1]) { lab[p - 1] = id; st[sp++] = p - 1; } if (x < w - 1 && mask[p + 1] && !lab[p + 1]) { lab[p + 1] = id; st[sp++] = p + 1; } if (y > 0 && mask[p - w] && !lab[p - w]) { lab[p - w] = id; st[sp++] = p - w; } if (y < h - 1 && mask[p + w] && !lab[p + w]) { lab[p + w] = id; st[sp++] = p + w; } }
      if (cnt > bestN) { bestN = cnt; best = id; }
    }
    if (bestN < N * 0.1) return { quad: FULL.map(p => ({ ...p })), found: false, conf: 0 };
    // cực trị: trung bình 0,3% điểm cực nhất theo từng hướng, tránh nhiễu từng điểm
    const pts = []; for (let i = 0; i < N; i++) if (lab[i] === best) pts.push(i);
    const pick = f => { const idx = pts.slice().sort((a, b) => f(a) - f(b)), k = Math.max(3, Math.round(idx.length * 0.003)); let sx = 0, sy = 0; for (let i = 0; i < k; i++) { sx += idx[i] % w; sy += (idx[i] / w) | 0; } return { x: sx / k, y: sy / k }; };
    const X = i => i % w, Y = i => (i / w) | 0;
    const q = [pick(i => X(i) + Y(i)), pick(i => -(X(i) - Y(i))), pick(i => -(X(i) + Y(i))), pick(i => X(i) - Y(i))];
    const q2 = refineByEdges(q, pts, lab, best, w, h);
    const qn = q2.map(p => ({ x: clamp((p.x + 0.5) / w, 0, 1), y: clamp((p.y + 0.5) / h, 0, 1) }));
    const area = polyArea(qn), fill = bestN / N / Math.max(area, 1e-6);
    if (!quadOk(qn.map(p => ({ x: p.x * w, y: p.y * h }))) || area < 0.15) return { quad: FULL.map(p => ({ ...p })), found: false, conf: 0 };
    if (area > 0.96) return { quad: FULL.map(p => ({ ...p })), found: false, conf: 1 }; // trang đã chiếm gần hết khung: không cắt
    return { quad: qn, found: true, conf: clamp(fill, 0, 1) };
  }

  /* ---------- nắn phối cảnh ---------- */
  function homographySquareToQuad(q) { // (0,0)(1,0)(1,1)(0,1) → q0..q3  [Heckbert]
    const [p0, p1, p2, p3] = q, dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x, dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y;
    let a, b, c, d, e, f, gg, hh;
    if (Math.abs(dx3) < 1e-9 && Math.abs(dy3) < 1e-9) { a = p1.x - p0.x; b = p2.x - p1.x; c = p0.x; d = p1.y - p0.y; e = p2.y - p1.y; f = p0.y; gg = 0; hh = 0; }
    else { const den = dx1 * dy2 - dx2 * dy1; gg = (dx3 * dy2 - dx2 * dy3) / den; hh = (dx1 * dy3 - dx3 * dy1) / den; a = p1.x - p0.x + gg * p1.x; b = p3.x - p0.x + hh * p3.x; c = p0.x; d = p1.y - p0.y + gg * p1.y; e = p3.y - p0.y + hh * p3.y; f = p0.y; }
    return [a, b, c, d, e, f, gg, hh];
  }
  /* Tỉ lệ rộng/cao thật của tờ giấy từ 4 góc ảnh chụp (camera lỗ kim, điểm chính ở tâm ảnh, điểm ảnh vuông): Zhang & He, "Whiteboard scanning and image enhancement".
     Chụp xiên làm cạnh gần dài hơn cạnh xa nên đo theo cạnh sẽ sai khổ giấy; công thức này khôi phục tỉ lệ. Trả về null khi gần song song (không cần) hoặc không hợp lệ. */
  function estimateAspect(Q, W, H) {
    const m = Q.map(p => [p.x - W / 2, p.y - H / 2, 1]), cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const m1 = m[0], m2 = m[1], m3 = m[3], m4 = m[2]; // TL, TR, BL, BR
    const k2 = dot(cr(m1, m4), m3) / dot(cr(m2, m4), m3), k3 = dot(cr(m1, m4), m2) / dot(cr(m3, m4), m2);
    if (!isFinite(k2) || !isFinite(k3)) return null;
    const n2 = [k2 * m2[0] - m1[0], k2 * m2[1] - m1[1], k2 * m2[2] - m1[2]], n3 = [k3 * m3[0] - m1[0], k3 * m3[1] - m1[1], k3 * m3[2] - m1[2]];
    if (Math.abs(n2[2] * n3[2]) < 1e-6) return null;
    const f2 = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]); if (!(f2 > 0) || !isFinite(f2)) return null;
    const nn = n => (n[0] * n[0] + n[1] * n[1]) / f2 + n[2] * n[2], a = Math.sqrt(nn(n2) / nn(n3));
    return isFinite(a) && a > 0.25 && a < 4 ? a : null;
  }
  /* quad: toạ độ chuẩn hoá. Kích thước đích đo từ cạnh quad; không phóng to hơn ảnh nguồn; tối đa maxSide. */
  function warp(src, quad, maxSide = 3200) {
    const Q = quad.map(p => ({ x: p.x * src.width, y: p.y * src.height }));
    let w = Math.max(dist(Q[0], Q[1]), dist(Q[3], Q[2])), h = Math.max(dist(Q[0], Q[3]), dist(Q[1], Q[2]));
    const asp = estimateAspect(Q, src.width, src.height);
    if (asp) { h = Math.max(dist(Q[0], Q[3]), dist(Q[1], Q[2])); w = h * asp; }
    const k = Math.min(1, maxSide / Math.max(w, h)); w = Math.max(8, Math.round(w * k)); h = Math.max(8, Math.round(h * k));
    const out = mk(w, h);
    if (Q.every((p, i) => Math.abs(p.x - FULL[i].x * src.width) < 1 && Math.abs(p.y - FULL[i].y * src.height) < 1)) { out.getContext('2d').drawImage(src, 0, 0, w, h); return out; }
    const sg = src.getContext('2d', { willReadFrequently: true }), sd = sg.getImageData(0, 0, src.width, src.height).data, sw = src.width, sh = src.height;
    const [a, b, c, d, e, f, gg, hh] = homographySquareToQuad(Q), og = out.getContext('2d'), img = og.createImageData(w, h), od = img.data;
    for (let y = 0; y < h; y++) {
      const v = (y + 0.5) / h;
      for (let x = 0; x < w; x++) {
        const u = (x + 0.5) / w, z = gg * u + hh * v + 1, sx = (a * u + b * v + c) / z - 0.5, sy = (d * u + e * v + f) / z - 0.5;
        const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0, o = (y * w + x) * 4;
        const xa = clamp(x0, 0, sw - 1), xb = clamp(x0 + 1, 0, sw - 1), ya = clamp(y0, 0, sh - 1), yb = clamp(y0 + 1, 0, sh - 1);
        const p00 = (ya * sw + xa) * 4, p10 = (ya * sw + xb) * 4, p01 = (yb * sw + xa) * 4, p11 = (yb * sw + xb) * 4;
        for (let ch = 0; ch < 3; ch++) od[o + ch] = (sd[p00 + ch] * (1 - fx) + sd[p10 + ch] * fx) * (1 - fy) + (sd[p01 + ch] * (1 - fx) + sd[p11 + ch] * fx) * fy;
        od[o + 3] = 255;
      }
    }
    og.putImageData(img, 0, 0); return out;
  }
  function rotate(src, turns) { // quay thuận chiều kim đồng hồ turns*90°
    turns = ((turns % 4) + 4) % 4; if (!turns) return src;
    const sw = src.width, sh = src.height, out = mk(turns % 2 ? sh : sw, turns % 2 ? sw : sh), g = out.getContext('2d');
    g.translate(out.width / 2, out.height / 2); g.rotate(turns * Math.PI / 2); g.drawImage(src, -sw / 2, -sh / 2); return out;
  }

  /* ---------- lọc ảnh ---------- */
  /* Chuẩn hoá nền: ước lượng màu giấy bằng "lớn nhất theo khối" rồi làm mịn, chia từng điểm cho nền → bỏ bóng đổ, giấy trắng đều. */
  function normalize(cv) {
    const w = cv.width, h = cv.height, g = cv.getContext('2d', { willReadFrequently: true }), img = g.getImageData(0, 0, w, h), d = img.data;
    const B = Math.max(8, Math.round(Math.min(w, h) / 48)), gw = Math.ceil(w / B), gh = Math.ceil(h / B), bgc = [new Float32Array(gw * gh), new Float32Array(gw * gh), new Float32Array(gw * gh)];
    for (let by = 0; by < gh; by++) for (let bx = 0; bx < gw; bx++) {
      const hist = [new Uint16Array(256), new Uint16Array(256), new Uint16Array(256)]; let n = 0;
      for (let y = by * B; y < Math.min(h, by * B + B); y += 2) for (let x = bx * B; x < Math.min(w, bx * B + B); x += 2) { const p = (y * w + x) * 4; hist[0][d[p]]++; hist[1][d[p + 1]]++; hist[2][d[p + 2]]++; n++; }
      for (let ch = 0; ch < 3; ch++) { let acc = 0, v = 255; const target = n * 0.9; for (let i = 0; i < 256; i++) { acc += hist[ch][i]; if (acc >= target) { v = i; break; } } bgc[ch][by * gw + bx] = v; } // phân vị 90%: bỏ qua mực, bắt màu giấy
    }
    for (let ch = 0; ch < 3; ch++) for (let it = 0; it < 2; it++) { const a = bgc[ch], t = new Float32Array(a.length); for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { let s = 0, n = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= gw || yy >= gh) continue; s += a[yy * gw + xx]; n++; } t[y * gw + x] = s / n; } bgc[ch] = t; }
    for (let y = 0; y < h; y++) {
      const fy = clamp(y / B - 0.5, 0, gh - 1), y0 = Math.floor(fy), y1 = Math.min(gh - 1, y0 + 1), ty = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = clamp(x / B - 0.5, 0, gw - 1), x0 = Math.floor(fx), x1 = Math.min(gw - 1, x0 + 1), tx = fx - x0, p = (y * w + x) * 4;
        for (let ch = 0; ch < 3; ch++) { const a = bgc[ch], bgv = (a[y0 * gw + x0] * (1 - tx) + a[y0 * gw + x1] * tx) * (1 - ty) + (a[y1 * gw + x0] * (1 - tx) + a[y1 * gw + x1] * tx) * ty; const v = d[p + ch] * 250 / Math.max(60, bgv); d[p + ch] = v > 255 ? 255 : v; }
      }
    }
    g.putImageData(img, 0, 0);
  }
  /* mode: 'orig' | 'color' | 'gray' | 'bw'. Trả về canvas mới (không sửa canvas vào). */
  function enhance(src, mode) {
    const out = mk(src.width, src.height); out.getContext('2d').drawImage(src, 0, 0);
    if (mode === 'orig' || !mode) return out;
    normalize(out);
    const g = out.getContext('2d', { willReadFrequently: true }), img = g.getImageData(0, 0, out.width, out.height), d = img.data, N = out.width * out.height;
    if (mode === 'color') { for (let i = 0; i < d.length; i += 4) for (let ch = 0; ch < 3; ch++) { const v = d[i + ch] / 255; d[i + ch] = 255 * (v * v * (3 - 2 * v) * 0.35 + v * 0.65); } } // chữ đậm hơn nhẹ, giấy vẫn trắng
    else {
      const hist = new Uint32Array(256);
      for (let i = 0, p = 0; i < N; i++, p += 4) { const y = (0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]) | 0; d[p] = d[p + 1] = d[p + 2] = y; hist[y]++; }
      if (mode === 'gray') { for (let i = 0; i < d.length; i += 4) { const v = d[i] / 255; d[i] = d[i + 1] = d[i + 2] = 255 * (v * v * (3 - 2 * v) * 0.45 + v * 0.55); } }
      else { const t = clamp(otsu(hist, N), 110, 205); for (let i = 0; i < d.length; i += 4) { const v = d[i] < t ? 0 : 255; d[i] = d[i + 1] = d[i + 2] = v; } }
    }
    g.putImageData(img, 0, 0); return out;
  }

  /* ---------- ghi PDF ---------- */
  const enc = new TextEncoder();
  const u8cat = parts => { let n = 0; for (const p of parts) n += p.length; const o = new Uint8Array(n); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; };
  async function deflate(u8) {
    if (typeof CompressionStream === 'undefined') return null;
    try { const cs = new CompressionStream('deflate'), w = cs.writable.getWriter(); w.write(u8); w.close(); return new Uint8Array(await new Response(cs.readable).arrayBuffer()); } catch { return null; }
  }
  const be16 = (n) => [(n >> 8) & 255, n & 255], be32 = (n) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
  function sumTable(u8) { let s = 0; for (let i = 0; i < u8.length; i += 4) s = (s + (((u8[i] << 24) | ((u8[i + 1] || 0) << 16) | ((u8[i + 2] || 0) << 8) | (u8[i + 3] || 0)) >>> 0)) >>> 0; return s; }
  /* Phông TrueType "không glyph" (1 glyph rỗng): chỉ để PDF có phông nhúng hợp lệ cho chữ vô hình (Tr 3), như cách Tesseract làm. Dựng thẳng bằng byte, không cần tệp phông. */
  function glyphlessFont() {
    const rec = (...f) => { const n = f.reduce((a, [t]) => a + ({ u8: 1, u16: 2, i16: 2, u32: 4 })[t], 0), dv = new DataView(new ArrayBuffer(n)); let o = 0; for (const [t, v] of f) { if (t === 'u8') dv.setUint8(o++, v); else if (t === 'u16') { dv.setUint16(o, v); o += 2; } else if (t === 'i16') { dv.setInt16(o, v); o += 2; } else { dv.setUint32(o, v >>> 0); o += 4; } } return new Uint8Array(dv.buffer); };
    const z = (t, n) => Array.from({ length: n }, () => [t, 0]);
    const T = {
      head: rec(['u32', 0x00010000], ['u32', 0x00010000], ['u32', 0], ['u32', 0x5F0F3CF5], ['u16', 0x000B], ['u16', 1000], ...z('u32', 4) /* created+modified */, ...z('i16', 4) /* bbox */, ['u16', 0], ['u16', 8], ['i16', 2], ['i16', 0], ['i16', 0]),
      hhea: rec(['u32', 0x00010000], ['i16', 800], ['i16', -200], ['i16', 0], ['u16', 1000], ['i16', 0], ['i16', 0], ['i16', 0], ['i16', 1], ['i16', 0], ['i16', 0], ...z('i16', 4), ['i16', 0], ['u16', 1]),
      maxp: rec(['u32', 0x00010000], ['u16', 1], ['u16', 0], ['u16', 0], ['u16', 0], ['u16', 0], ['u16', 1], ...z('u16', 8)),
      hmtx: rec(['u16', 1000], ['i16', 0]),
      loca: rec(['u16', 0], ['u16', 6]),
      glyf: rec(['i16', 0], ['i16', 0], ['i16', 0], ['i16', 0], ['i16', 0], ['u16', 0]), // 1 glyph rỗng (0 đường viền), 12 byte
      cmap: rec(['u16', 0], ['u16', 1], ['u16', 3], ['u16', 1], ['u32', 12], ['u16', 4], ['u16', 24], ['u16', 0], ['u16', 2], ['u16', 2], ['u16', 0], ['u16', 0], ['u16', 0xFFFF], ['u16', 0], ['u16', 0xFFFF], ['u16', 1], ['u16', 0]),
      name: rec(['u16', 0], ['u16', 0], ['u16', 6]),
      post: rec(['u32', 0x00030000], ['u32', 0], ['i16', -100], ['i16', 50], ['u32', 0], ['u32', 0], ['u32', 0], ['u32', 0], ['u32', 0]),
    };
    const tags = Object.keys(T).sort(), n = tags.length; let off = 12 + 16 * n; const dir = [], bodies = [];
    for (const t of tags) { const body = T[t], padded = u8cat([body, new Uint8Array((4 - body.length % 4) % 4)]); dir.push({ t, sum: sumTable(padded), off, len: body.length }); bodies.push(padded); off += padded.length; }
    const hdr = rec(['u32', 0x00010000], ['u16', n], ['u16', 128], ['u16', 3], ['u16', n * 16 - 128 > 0 ? n * 16 - 128 : 0]);
    const dirBytes = u8cat(dir.map(e => u8cat([enc.encode(e.t), rec(['u32', e.sum], ['u32', e.off], ['u32', e.len])])));
    const font = u8cat([hdr, dirBytes, ...bodies]), he = dir.find(e => e.t === 'head');
    font.set(rec(['u32', (0xB1B0AFBA - sumTable(font)) >>> 0]), he.off + 8); return font;
  }
  const hex16 = s => { let o = ''; for (let i = 0; i < s.length; i++) o += s.charCodeAt(i).toString(16).padStart(4, '0'); return o; };

  /* pages: [{jpeg:Uint8Array, w, h (px ảnh), words?:[{t,x0,y0,x1,y1}] (px ảnh)}]. opts: {paper:'auto'|'a4', title, dpi}. Trả về Blob PDF. */
  async function buildPdf(pages, opts = {}) {
    const objs = []; // mỗi phần tử: Uint8Array thân đối tượng (không gồm "n 0 obj")
    const add = (...parts) => { objs.push(u8cat(parts.map(p => typeof p === 'string' ? enc.encode(p) : p))); return objs.length; };
    const reserve = () => { objs.push(null); return objs.length; };
    const set = (id, ...parts) => { objs[id - 1] = u8cat(parts.map(p => typeof p === 'string' ? enc.encode(p) : p)); };
    const stream = async (dict, data, compress = true) => { const z = compress ? await deflate(data) : null, body = z && z.length < data.length ? z : data; return u8cat([enc.encode(`<<${dict}${body !== data ? ' /Filter /FlateDecode' : ''} /Length ${body.length}>>\nstream\n`), body, enc.encode('\nendstream')]); };
    const catalog = reserve(), pagesId = reserve(), kids = [];
    const hasText = pages.some(p => p.words && p.words.length);
    // chữ vô hình: gán CID cho từng ký tự khác nhau
    const cid = new Map(), cids = [0]; const cidOf = ch => { let v = cid.get(ch); if (!v) { v = cids.length; cid.set(ch, v); cids.push(ch); } return v; };
    const pageObjs = [];
    for (const p of pages) {
      const dpi = p.dpi || opts.dpi || 150; let pw, ph;
      if (opts.paper === 'a4') { const land = p.w > p.h; pw = land ? 841.89 : 595.28; ph = land ? 595.28 : 841.89; } else { pw = p.w * 72 / dpi; ph = p.h * 72 / dpi; }
      const sc = Math.min(pw / p.w, ph / p.h), dw = p.w * sc, dh = p.h * sc, ox = (pw - dw) / 2, oy = (ph - dh) / 2;
      const img = add(await stream(`/Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, p.jpeg, false).then(s => s));
      let content = `q ${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${ox.toFixed(2)} ${oy.toFixed(2)} cm /Im0 Do Q\n`;
      if (p.words && p.words.length) {
        content += 'BT 3 Tr\n';
        for (const w of p.words) {
          const t = [...(w.t || '')].filter(ch => ch.codePointAt(0) > 31); if (!t.length) continue;
          const wp = (w.x1 - w.x0) * sc, hp = (w.y1 - w.y0) * sc, size = Math.max(2, hp * 0.9);
          const tz = clamp(wp / (t.length * 0.5 * size) * 100, 10, 2000), x = ox + w.x0 * sc, y = oy + (p.h - w.y1) * sc + hp * 0.18;
          content += `/F1 ${size.toFixed(2)} Tf ${tz.toFixed(1)} Tz 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm <${t.map(ch => cidOf(ch).toString(16).padStart(4, '0')).join('')}> Tj\n`;
        }
        content += 'ET\n';
      }
      const cs = add(await stream('', enc.encode(content)));
      pageObjs.push({ img, cs, pw, ph });
    }
    let fontRef = '';
    if (hasText) {
      const ffile = add(await stream(`/Length1 ${glyphlessFont().length}`, glyphlessFont()));
      const desc = add(`<</Type /FontDescriptor /FontName /GlyphLessFont /Flags 5 /FontBBox [0 0 500 1000] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 800 /StemV 80 /FontFile2 ${ffile} 0 R>>`);
      const c2g = add(await stream('', new Uint8Array(2 * (cids.length + 1))));
      const cff = add(`<</Type /Font /Subtype /CIDFontType2 /BaseFont /GlyphLessFont /CIDSystemInfo <</Registry (Adobe) /Ordering (Identity) /Supplement 0>> /FontDescriptor ${desc} 0 R /CIDToGIDMap ${c2g} 0 R /DW 500>>`);
      let cm = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo <</Registry (Adobe) /Ordering (UCS) /Supplement 0>> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange\n';
      for (let i = 1; i < cids.length; i += 100) { const chunk = cids.slice(i, Math.min(cids.length, i + 100)); cm += `${chunk.length} beginbfchar\n` + chunk.map((ch, k) => `<${(i + k).toString(16).padStart(4, '0')}> <${hex16(String.fromCodePoint(ch.codePointAt(0)) )}>`).join('\n') + '\nendbfchar\n'; }
      cm += 'endcmap CMapName currentdict /CMap defineresource pop end end';
      const tu = add(await stream('', enc.encode(cm)));
      fontRef = String(add(`<</Type /Font /Subtype /Type0 /BaseFont /GlyphLessFont /Encoding /Identity-H /DescendantFonts [${cff} 0 R] /ToUnicode ${tu} 0 R>>`));
    }
    for (const p of pageObjs) { kids.push(add(`<</Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${p.pw.toFixed(2)} ${p.ph.toFixed(2)}] /Resources <</XObject <</Im0 ${p.img} 0 R>>${fontRef ? ` /Font <</F1 ${fontRef} 0 R>>` : ''}>> /Contents ${p.cs} 0 R>>`)); }
    const info = add(`<</Title <FEFF${hex16(opts.title || 'Tài liệu quét')}> /Producer <FEFF${hex16('DocConverter')}> /CreationDate (D:${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z)>>`);
    set(catalog, '<</Type /Catalog /Pages ', `${pagesId} 0 R>>`); set(pagesId, `<</Type /Pages /Count ${kids.length} /Kids [${kids.map(k => k + ' 0 R').join(' ')}]>>`);
    const out = [enc.encode('%PDF-1.5\n%\xE2\xE3\xCF\xD3\n')], offs = []; let pos = out[0].length;
    objs.forEach((body, i) => { offs.push(pos); const a = enc.encode(`${i + 1} 0 obj\n`), z = enc.encode('\nendobj\n'); out.push(a, body, z); pos += a.length + body.length + z.length; });
    let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`; for (const o of offs) xref += String(o).padStart(10, '0') + ' 00000 n \n';
    out.push(enc.encode(xref + `trailer\n<</Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R>>\nstartxref\n${pos}\n%%EOF\n`));
    return new Blob(out, { type: 'application/pdf' });
  }
  const toJpeg = (cv, q = 0.85) => new Promise(r => cv.toBlob(async b => r(new Uint8Array(await b.arrayBuffer())), 'image/jpeg', q));

  root.SCN = { estimateAspect, detectQuad, warp, rotate, enhance, buildPdf, toJpeg, FULL, quadOk, glyphlessFont };
})(typeof window !== 'undefined' ? window : globalThis);
