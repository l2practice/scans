# DocConverter

Web-app chuyển tài liệu → Markdown / Word / HTML / TXT / JSON / Excel / CSV, có OCR tiếng Việt cho PDF scan & ảnh chụp.
Chạy 100% trong trình duyệt (không server, không gửi file đi đâu). Thư viện đã được nhúng sẵn trong `libs/` nên chạy được offline.

## Chạy thử
```bash
python3 -m http.server 8000
```
Chạy lệnh từ thư mục repo `scans` (cùng cấp với `index.html`, `app.js` và thư mục `libs`), sau đó mở http://localhost:8000. Nếu chạy server từ repo cha, mở http://localhost:8000/scans/.
(Không mở bằng file:// vì trình duyệt chặn Web Worker.)

## Deploy GitHub Pages
Đẩy cả thư mục lên repo → Settings → Pages → chọn branch/root.

## PDF → Word giữ định dạng
Bật "Giữ hình, màu, bảng, phông khi chuyển PDF → Word" (mặc định bật): hình/biểu đồ được tách và đặt đúng vị trí (hai hình cạnh nhau vẫn cạnh nhau), giữ màu chữ, bảng có đường kẻ, dấu đầu dòng, phông chữ và cỡ chữ, cỡ giấy và lề của PDF. Trang quét: dò hình và bảng trên ảnh. Kiểm tra: `NODE_PATH=$(npm root -g) node tests/pdf-to-docx/run.cjs`.

## Bảng nhiều cột
PDF chữ: bảng có đường kẻ giữ ô gộp (rowspan/colspan), bề rộng theo trang, không bẻ chữ trong cột hẹp; bảng không đường kẻ được chia cột theo khoảng trống (kể cả ô trống, tiêu đề căn giữa/số căn phải). Ảnh chụp bảng: quét cả bảng một lượt (đã xoá đường kẻ), ô yếu mới đọc lại riêng, số điểm sửa theo định dạng cột. Ảnh nhỏ/mờ (dưới ~800px) nên dùng chế độ AI. Kiểm tra: `NODE_PATH=$(npm root -g) node tests/pdf-tables/run.cjs`.

## PDF: đầu/chân trang lặp và hình vector

- **Đầu/chân trang lặp**: hàng trên cùng (≤14% trang) và dưới cùng (≥88%) có cùng chữ (số → `#`) ở ≥2 trang khác trong ±8 trang, cùng độ cao ±3pt thì bị bỏ (tuỳ chọn "Bỏ đầu trang / chân trang lặp lại"). Hàng toàn số vẫn phải đổi giữa các trang mới tính là số trang. Test: `tests/running-heads`.
- **Dấu chữ của app quét** ("Scanned with CamScanner", "Được quét bằng…", Adobe Scan, Office Lens…): dòng chỉ gồm watermark bị bỏ khỏi kết quả PDF/ảnh (`scan-clean.js`, test `tests/scan-clean.test.mjs`). Ý tưởng từ Media2MD Studio (MIT).
- **Hình vector** (biểu đồ, sơ đồ vẽ bằng nét, không phải ảnh nhúng): gom các nét vẽ thành cụm (dung sai 5pt), loại đường kẻ trang trí, nền trang, lưới bảng, khung chữ; kéo thêm nhãn trục ngắn sát mép; ghép chú thích "Hình/Figure/Biểu đồ/Sơ đồ n" (dưới ≤96pt, trên ≤68pt, lan sang hình cùng hàng); gộp mảnh chung chú thích. Vùng được cắt từ trang đã dựng thành ảnh, chữ nằm trong (nhãn trục) không lặp lại thành văn bản. Test: `tests/pdf-vector`. Ý tưởng theo `figure_detector` của Luka-Loop (chỉ ý tưởng, không dùng mã – dự án đó theo AGPL).

## Chạy toàn bộ test

```bash
NODE_PATH=$(npm root -g) node tests/run-all.cjs            # tất cả
NODE_PATH=$(npm root -g) node tests/run-all.cjs pdf-vector # chọn bài
```

Tự bật máy chủ tĩnh (cổng 8765, đổi bằng `PORT`), chạy từng `tests/<tên>/run.cjs` và `tests/*.test.mjs`.

## Quét ảnh → PDF

Nút **Quét ảnh → PDF** (hoặc "Chụp bằng camera" trong cửa sổ đó) mở trình quét tài liệu, chạy 100% trong trình duyệt:

- **Tự tìm trang và nắn thẳng** (`scanner.js`): lấy màu nền từ viền ảnh, tìm vùng khác nền lớn nhất, khớp đường thẳng từng cạnh rồi lấy giao điểm 4 góc (sai số vài px); nắn phối cảnh bằng ma trận homography; ước lượng **tỉ lệ khổ giấy thật** từ 4 góc bằng mô hình camera (Zhang & He, "Whiteboard scanning") nên ảnh chụp xiên không bị méo tỉ lệ. Kéo chấm tròn để chỉnh tay; "Tự dò góc" / "Cả ảnh" để đặt lại.
- **Bộ lọc**: Màu nền trắng (bỏ bóng đổ), Xám, Đen trắng, Giữ nguyên. Sắp xếp / xoay / xoá trang.
- **PDF** tự dựng (không cần thư viện): ảnh JPEG mỗi trang, khổ A4 hoặc theo tỉ lệ ảnh, 3 mức dung lượng. Tuỳ chọn **lớp chữ vô hình** (OCR Tesseract vie+eng, sửa dấu bằng bộ âm tiết tiếng Việt) để tìm kiếm / chọn chữ trong PDF — cách "sandwich PDF" của paperless-ngx, phông nhúng là phông "không glyph" tự dựng bằng byte.
- **OCR → Word / Markdown**: chuyển các trang đã nắn thẳng sang luồng OCR giữ định dạng.
- **Tự nắn thẳng ảnh chụp trước khi OCR** (mục "Tự nắn thẳng ảnh chụp trang giấy", mặc định bật): ảnh chụp tờ giấy đặt trên bàn được tìm 4 góc, cắt nền và nắn phối cảnh trước khi Tesseract đọc (ảnh thử: độ tin cậy 64% → 92%); chỉ làm khi dò chắc chắn và trang chiếm 15–93% khung, ảnh scan đã vừa khung giữ nguyên. Test: `tests/straighten`.
- Test: `tests/scanner` (dò góc, nắn, lọc, PDF), `tests/scan-ui` (giao diện đầu-cuối).

## Bảng không đường kẻ có cột số thứ tự

Bảng từ vựng/danh mục dạng "1 | từ | nghĩa | …" (ô tô xám, không có đường kẻ) trước đây bị chẻ thành nhiều bảng nhỏ. Giờ `numberedGrid` (app.js) dựng lại: cột số bên trái là mốc hàng (số bị Tesseract bỏ sót được chèn mốc ảo vào khoảng trống đều nhau), cột chia ở các khoảng trống chữ, mỗi ô gom chữ theo dòng. Ô đọc kém (độ tin cậy < 82) được cắt riêng, phóng to và đọc lại bằng `ocrCells`. Tiêu đề chữ to bị lượt đọc cả trang bỏ sót (bị coi là "hình") được đọc lại như một dòng chữ. Kết quả là một bảng HTML có hàng tiêu đề, xuất Word thành đúng một bảng. Test: `tests/real-photo` (ảnh chụp thật, 41/41 từ khoá, 16 hàng).

## Máy chủ riêng: MinerU + OCRmyPDF (tuỳ chọn)

Tesseract trong trình duyệt có giới hạn (bảng phức tạp, công thức, chữ mờ). Thư mục `server/` là một cổng FastAPI bọc hai công cụ mã nguồn mở, chạy trên máy chủ của bạn:

- `POST /convert` → [MinerU](https://github.com/opendatalab/mineru) (`/v1/file_parse` do `mineru-kit file-parse-server` cung cấp, bọc `mineru-api`): PDF/ảnh → **Word** (`docx`), `html` hoặc `zip` (Markdown + ảnh), dựng lại bảng, công thức, bố cục.
- `POST /scan-pdf` → [OCRmyPDF](https://github.com/ocrmypdf/OCRmyPDF) (`vie+eng`, `--deskew`): **PDF có lớp chữ ẩn**, giữ nguyên ảnh trang (cách paperless-ngx lưu bản scan).
- Bảo vệ bằng `DOC_TOKEN` (header `Authorization: Bearer`), giới hạn `MAX_MB`, CORS chỉ cho `ALLOW_ORIGIN`.

Chạy: `cd server && echo DOC_TOKEN=... > .env && docker compose up -d` (MinerU chạy được trên CPU, có GPU thì nhanh hơn; image MinerU tự dựng theo `docker/` của repo gốc). Đặt cổng 8080 sau HTTPS (trang web chạy trên https nên trình duyệt chặn http). Trên web: *Tuỳ chọn & AI → Máy chủ riêng*, điền địa chỉ + token; trong mục "Khác" của kết quả sẽ có "Word chất lượng cao (máy chủ)" và "PDF tìm kiếm được (máy chủ)". Để trống thì mọi thứ vẫn chạy hoàn toàn trong trình duyệt.

Đã kiểm thử với công cụ thật (CPU, ảnh bảng từ vựng `tests/real-photo`):

| | Từ khoá | Cấu trúc | Ghi chú |
|---|---|---|---|
| App trong trình duyệt (Tesseract) | 41/41 | Word 1 bảng 16 hàng | phiên âm IPA thường sai |
| MinerU `basic` (CPU, ~15 giây) | 41/41 | Word 1 bảng 16 hàng | IPA đúng hơn; cần tải mô hình lần đầu |
| OCRmyPDF `vie+eng` (PDF tìm kiếm được) | 41/41 | PDF giữ ảnh gốc + lớp chữ | ảnh chụp không có DPI phải thêm `--image-dpi` (cổng đã xử lý) |

Hai điểm rút ra khi chạy thật: `mineru-api` chỉ có Tasks API, `/v1/file_parse` thuộc dịch vụ `file-parse-server` riêng; OCRmyPDF báo `DpiError` với ảnh chụp thiếu DPI nếu không có `--image-dpi`. Lần đầu MinerU tải mô hình từ huggingface (máy chủ cần ra được `huggingface.co` và `cas-server.xethub.hf.co`).

## Từ điển từ ghép tiếng Việt (`vi-words.js`)

- `vi-words.js` (~500 KB, nạp `async`, không chặn trang) là 60.529 từ ghép 2–4 âm tiết rút từ [undertheseanlp/dictionary](https://github.com/undertheseanlp/dictionary) (79.226 mục; dữ liệu gốc Hồ Ngọc Đức, tudientv, Wiktionary). Sinh lại bằng `node tools/build-vi-words.mjs <words.txt>`; chỉ giữ từ chữ thường mà MỌI âm tiết đều hợp lệ theo `vi-data.js`.
- **Dùng ở đâu**: cụm **mất dấu hoàn toàn** ("dan toc") có khung chữ cái khớp ĐÚNG MỘT từ ghép → gợi ý cả từ ("dân tộc"), chính xác hơn đoán từng âm tiết theo tần suất. Hiện ở (1) tô sáng trong xem trước (rê chuột để xem gợi ý), (2) lớp chữ vô hình của PDF quét (tự thay để tìm kiếm đúng). Chỉ xét đoạn chủ yếu tiếng Việt, bỏ từ Anh/viết tắt/mã.
- **Đã thử và không đưa vào**: tự sửa âm tiết hợp lệ nhưng sai ngữ cảnh bằng từ điển ("văn bán" → "văn bản"). Đo trên văn bản đúng: đổi nhầm ~3% token ("đi đâu" → "đi đầu" cũng là từ ghép hợp lệ); lọc theo độ tin cậy Tesseract (lỗi thật vẫn 84–97%) hay tần suất đều không tách được lỗi thật. Test `tests/vi-words.test.mjs` giữ mốc 0 dương tính giả trên văn bản đúng.
- `skypediacode/english-vietnamese-dictionary` (121.099 mục Anh–Việt, CC BY-SA 4.0) chưa dùng: danh sách tiếng Anh đầy đủ sẽ chứa cả "chav", "thyt"… (đúng loại chữ rác OCR cần bắt), nên giữ danh sách `EN_OK` ngắn trong `vi-syllables.js`.
- **Giấy phép dữ liệu**: kho `undertheseanlp/dictionary` dùng GPL-3.0 và dữ liệu có nguồn Wiktionary (CC BY-SA); nếu phát hành lại ứng dụng, cần ghi công và xem lại điều kiện giấy phép của `vi-words.js`.

## Khi sửa file .js
Chạy `node tools/stamp-versions.mjs` trước khi commit: lệnh này đóng dấu `?v=<hash>` cho các script trong `index.html` để trình duyệt không giữ bản cũ (GitHub Pages cache 10 phút).

## Hỗ trợ
PDF (chữ + scan/ảnh), ảnh (jpg/png/webp/bmp/gif), docx, xlsx/xls/ods/csv/tsv, pptx, html, epub, zip (đệ quy), xml/rss, json, ipynb, txt/md.
Chưa hỗ trợ: .doc/.ppt/.rtf cũ (hãy Lưu thành .docx/.pptx), audio.



## Hai dạng Word
Mỗi file có 2 nút: **Word chuẩn thể thức** (theo bộ mẫu V-Format/NĐ 30) và **Word gốc (raw)** (giữ bố cục như nhận dạng được). Nút "Tải tất cả (.zip)" chứa cả hai.

## Ghi chú / sơ đồ viết tay
Chọn "Loại tài liệu: Ghi chú / bài giải / sơ đồ viết tay" + công cụ AI (Gemini/Claude). Sơ đồ được diễn đạt thành bảng/danh sách, phần tô vàng giữ nguyên highlight, và có thể chèn ảnh gốc vào cuối file Word.

## Markdown: 2 dạng
- **.md thuần**: Markdown sạch, không có thẻ HTML (bảng đầu trang tách thành các đoạn theo cột).
- **.md có format**: có thẻ HTML nhỏ (căn giữa, bảng không viền, đậm…) để dựng lại bố cục.

## AI (khung "🤖 AI" ngay dưới ô kéo thả)
Chọn Gemini/Claude, dán API key, bấm "Kiểm tra key". Dùng cho: OCR chính xác + chữ viết tay, "✨ AI soát lỗi", và "🎨 Tóm tắt trực quan" (trang HTML có thẻ, số liệu, sơ đồ SVG).

## Bảng (nhiều cột, ô gộp)
- Tesseract: tự dò khung kẻ (tables.js), OCR từng ô, nhận diện ô gộp (rowspan/colspan). Bảng rộng (≥9 cột) tự xuất Word khổ ngang. Excel giữ ô gộp.
- AI: chép bảng thành HTML có rowspan/colspan (chính xác hơn nhiều với bảng lớn/ảnh mờ).

## 🔍 AI soát chỗ có thể lỗi
Đối chiếu ảnh gốc ↔ văn bản, liệt kê chỗ đáng ngờ (nhầm ký tự, số liệu, tổng không khớp, bảng lệch cột...). Mỗi mục có "Tới chỗ" và "Áp dụng".

## Cách dùng AI tiết kiệm token
Mặc định ("Tesseract đọc trước, AI chỉ sửa chỗ sai"): Tesseract OCR cả file (nhanh, miễn phí), sau đó AI nhận ảnh + văn bản và chỉ trả về danh sách chỗ cần sửa (JSON nhỏ), app tự áp dụng và liệt kê để bạn xem/hoàn tác. Chọn "AI đọc toàn bộ" nếu cần đọc chữ viết tay (tài liệu viết tay luôn dùng AI đọc toàn bộ).

## Khung "Văn bản (sửa được)" và lọc chữ rác
- Tab "Văn bản" chỉ hiển thị chữ thuần (không ký hiệu); sửa ở đây được ánh xạ ngược vào bản có định dạng nên Word/Markdown có format vẫn giữ căn lề, bảng, in đậm. Ký hiệu bố cục nằm ở tab "Markdown + bố cục".
- "Lọc chữ rác ở vùng không phải chữ": bỏ vùng Tesseract nhận là hình/nhiễu/đường kẻ, từ có độ tin cậy thấp, ký hiệu lẻ; loại mực xanh và dấu đỏ khi làm sạch ảnh; AI sửa lỗi cũng xoá đoạn rác.

## Lưu ảnh chụp từ camera
Khi bấm "Xong" trong chế độ quét camera, ảnh gốc được lưu: trên điện thoại mở bảng chia sẻ (chọn "Lưu hình ảnh"/"Save Image" để vào thư viện Ảnh), trên máy tính tải file về. Mỗi kết quả ảnh cũng có nút "💾 Lưu ảnh gốc". Tắt bằng ô tick trong màn hình camera.
