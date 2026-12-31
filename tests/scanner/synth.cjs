// Bộ tạo cảnh giả dùng chung cho các bài kiểm tra quét: trang 800x1100 (chữ Việt + khung viền) đặt trên nền gỗ tối, chụp bằng camera lỗ kim
// (xoay 24°/14°/4°), có bóng đổ ngang trang. window.makeScene() → { page, photo, quadPx } (canvas + 4 góc thật theo px ảnh chụp).
module.exports.install = page => page.evaluate(() => {
  window.makeScene = () => {
    const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
    // trang giả 800x1100: chữ đen trên nền trắng
    const page = mk(800, 1100), g = page.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 800, 1100); g.fillStyle = '#111'; g.font = 'bold 38px Arial'; g.fillText('CỘNG HÒA XÃ HỘI', 160, 90);
    g.font = '26px Arial'; for (let i = 0; i < 28; i++) g.fillText('Dòng văn bản số ' + (i + 1) + ' của tài liệu thử nghiệm', 70, 170 + i * 30);
    g.strokeStyle = '#333'; g.lineWidth = 4; g.strokeRect(20, 20, 760, 1060);
    // ảnh chụp giả 1400x1000: nền gỗ + trang đặt nghiêng, méo phối cảnh, có bóng đổ
    const W = 1400, H = 1000, F = 1250; // camera lỗ kim: trang 800x1100 xoay (cao độ 24°, hướng 14°, nghiêng 4°), đặt cách 2300 đơn vị
    const proj = (u, v) => { let X = u - 400, Y = v - 550, Z = 0; const rx = 24 * Math.PI / 180, ry = 14 * Math.PI / 180, rz = 4 * Math.PI / 180; let y1 = Y * Math.cos(rx) - Z * Math.sin(rx), z1 = Y * Math.sin(rx) + Z * Math.cos(rx); let x2 = X * Math.cos(ry) + z1 * Math.sin(ry), z2 = -X * Math.sin(ry) + z1 * Math.cos(ry); const x3 = x2 * Math.cos(rz) - y1 * Math.sin(rz), y3 = x2 * Math.sin(rz) + y1 * Math.cos(rz); return { x: W / 2 + 60 + F * x3 / (z2 + 2300), y: H / 2 + F * y3 / (z2 + 2300) }; };
    const quadPx = [proj(0, 0), proj(800, 0), proj(800, 1100), proj(0, 1100)];
    const solve = (A, B) => { const n = 8, M = A.map((r, i) => [...r, B[i]]); for (let i = 0; i < n; i++) { let m = i; for (let k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[m][i])) m = k;[M[i], M[m]] = [M[m], M[i]]; for (let k = i + 1; k < n; k++) { const f = M[k][i] / M[i][i]; for (let j = i; j <= n; j++) M[k][j] -= f * M[i][j]; } } const x = Array(n).fill(0); for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j]; x[i] = s / M[i][i]; } return x; };
    const src = quadPx, dst = [[0, 0], [800, 0], [800, 1100], [0, 1100]], A = [], B = [];
    for (let i = 0; i < 4; i++) { const [x, y] = [src[i].x, src[i].y], [u, v] = dst[i]; A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); B.push(u); A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); B.push(v); }
    const hm = solve(A, B), photo = mk(W, H), pg = photo.getContext('2d'), pd = pg.createImageData(W, H), sd = g.getImageData(0, 0, 800, 1100).data; let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const inside = (x, y) => { let s = 0; for (let i = 0; i < 4; i++) { const a = quadPx[i], c = quadPx[(i + 1) % 4], cr = (c.x - a.x) * (y - a.y) - (c.y - a.y) * (x - a.x); if (cr < 0) s++; } return s === 0 || s === 4; };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 4; let r, gg, bb; if (inside(x, y)) { const z = hm[6] * x + hm[7] * y + 1, u = (hm[0] * x + hm[1] * y + hm[2]) / z, v = (hm[3] * x + hm[4] * y + hm[5]) / z, ui = Math.min(799, Math.max(0, Math.round(u))), vi = Math.min(1099, Math.max(0, Math.round(v))), q = (vi * 800 + ui) * 4, shade = 1 - 0.25 * (x / W); r = sd[q] * shade; gg = sd[q + 1] * shade; bb = sd[q + 2] * shade; } else { const t = 0.8 + 0.2 * Math.sin(y / 9 + Math.sin(x / 50) * 2); r = 92 * t + rnd() * 14; gg = 58 * t + rnd() * 12; bb = 34 * t + rnd() * 10; } pd.data[o] = r; pd.data[o + 1] = gg; pd.data[o + 2] = bb; pd.data[o + 3] = 255; }
    pg.putImageData(pd, 0, 0);
    return { page, photo, quadPx, W, H };
  };
});
