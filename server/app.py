"""Cổng HTTP cho DocConverter: MinerU (PDF/ảnh → Word giữ bố cục) và OCRmyPDF (ảnh/PDF scan → PDF tìm kiếm được).

Chạy:  uvicorn app:app --host 0.0.0.0 --port 8080
Biến môi trường:
  DOC_TOKEN       token bắt buộc (header Authorization: Bearer ...)
  MINERU_URL      địa chỉ dịch vụ file-parse của MinerU (có /v1/file_parse; mặc định http://file-parse:8003)
  ALLOW_ORIGIN    nguồn được gọi (mặc định https://l2practice.github.io)
  OCR_LANGS       ngôn ngữ OCRmyPDF (mặc định vie+eng)
  OCR_JOBS        số tiến trình OCRmyPDF song song (mặc định 2)
"""
import hmac, os, shutil, subprocess, tempfile, uuid
from pathlib import Path

import httpx
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

TOKEN = os.environ.get("DOC_TOKEN", "")
MINERU = os.environ.get("MINERU_URL", "http://file-parse:8003").rstrip("/")
LANGS = os.environ.get("OCR_LANGS", "vie+eng")
JOBS = os.environ.get("OCR_JOBS", "2")   # OCRmyPDF dùng hết CPU nếu không giới hạn
MAX_MB = int(os.environ.get("MAX_MB", "60"))
MIME = {"docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "html": "text/html", "zip": "application/zip"}

app = FastAPI(title="DocConverter server")
app.add_middleware(CORSMiddleware, allow_origins=[os.environ.get("ALLOW_ORIGIN", "https://l2practice.github.io")],
                   allow_methods=["GET", "POST"], allow_headers=["Authorization"], expose_headers=["Content-Disposition"])


def auth(authorization: str):
    if not TOKEN:
        raise HTTPException(500, "Máy chủ chưa đặt DOC_TOKEN")
    if not hmac.compare_digest(authorization.removeprefix("Bearer ").strip(), TOKEN):
        raise HTTPException(401, "Sai token")


async def save(up: UploadFile, d: Path) -> Path:
    p = d / ("in" + Path(up.filename or "x").suffix.lower()[:8])
    n = 0
    with p.open("wb") as f:
        while chunk := await up.read(1 << 20):
            n += len(chunk)
            if n > MAX_MB << 20:
                raise HTTPException(413, f"File quá {MAX_MB} MB")
            f.write(chunk)
    return p


def reply(path: Path, name: str, mime: str, d: Path):
    return FileResponse(path, media_type=mime, filename=name, background=BackgroundTask(shutil.rmtree, d, True))


@app.get("/health")
def health():
    return {"ok": True, "ocrmypdf": bool(shutil.which("ocrmypdf")), "mineru": MINERU}


@app.post("/convert")
async def convert(file: UploadFile = File(...), format: str = Form("docx"), ocr_mode: str = Form("auto"),
                  page_range: str = Form(""), authorization: str = Header("")):
    """MinerU: PDF/ảnh → docx | html | zip (Markdown + ảnh)."""
    auth(authorization)
    if format not in MIME:
        raise HTTPException(400, "format phải là docx, html hoặc zip")
    d = Path(tempfile.mkdtemp(prefix="dc-"))
    try:
        src = await save(file, d)
        fmt = "default" if format == "zip" else format
        fields = [("request_id", uuid.uuid4().hex), ("wait_timeout", "900"), ("ocr_mode", ocr_mode), ("page_range", page_range), ("output_formats", fmt)]
        out = d / f"out.{format}"
        async with httpx.AsyncClient(timeout=httpx.Timeout(1800, connect=10)) as c:
            with src.open("rb") as fh:
                r = await c.post(f"{MINERU}/v1/file_parse", files=[("file", (src.name, fh)), *[(k, (None, v)) for k, v in fields]])
        if r.status_code != 200:
            raise HTTPException(502 if r.status_code != 202 else 504, f"MinerU: HTTP {r.status_code} {r.text[:300]}")
        out.write_bytes(r.content)
        return reply(out, f"{Path(file.filename or 'tai-lieu').stem}.{format}", MIME[format], d)
    except Exception:
        shutil.rmtree(d, True)
        raise


@app.post("/scan-pdf")
async def scan_pdf(file: UploadFile = File(...), deskew: bool = Form(True), authorization: str = Header("")):
    """OCRmyPDF: PDF/ảnh → PDF có lớp chữ ẩn (tìm kiếm/sao chép được), giữ nguyên hình ảnh trang."""
    auth(authorization)
    d = Path(tempfile.mkdtemp(prefix="dc-"))
    try:
        src = await save(file, d)
        out = d / "out.pdf"
        is_img = src.suffix != ".pdf"
        cmd = ["ocrmypdf", "-l", LANGS, "--skip-text", "--rotate-pages", "--optimize", "1", "--output-type", "pdf", "--jobs", JOBS]
        cmd += (["--deskew"] if deskew else []) + (["--image-dpi", "300"] if is_img else []) + [str(src), str(out)]   # ảnh chụp thường không có DPI → OCRmyPDF báo DpiError nếu thiếu
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=1800)
        if p.returncode not in (0, 6) or not out.exists():   # 6 = đã có chữ (ExitCode.already_done_ocr)
            raise HTTPException(502, "OCRmyPDF: " + (p.stderr or p.stdout)[-300:])
        return reply(out, f"{Path(file.filename or 'tai-lieu').stem}-scan.pdf", "application/pdf", d)
    except Exception:
        shutil.rmtree(d, True)
        raise
