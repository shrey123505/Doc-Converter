import io
import logging
import os
import re
import secrets
import shutil
import tempfile
import time
from pathlib import Path

import fitz
from flask import Flask, jsonify, render_template, request, send_file, send_from_directory
from werkzeug.utils import secure_filename

from converters.docx_converter import word_to_pdf
from converters.ocr_converter import (
    ocr_image_to_text_bytes,
    ocr_pdf_to_searchable,
    ocr_pdf_to_text_bytes,
)
from converters.pdf_converter import (
    compress_pdf,
    delete_pdf_pages,
    extract_page_range_pdf,
    images_to_pdf,
    merge_pdfs,
    organize_pdf,
    pdf_to_docx,
    pdf_to_images_zip,
    protect_pdf,
    split_pdf_zip,
    unlock_pdf,
)
from converters.pdf_editor import (
    add_text_overlay,
    apply_text_edits,
    extract_text_spans,
    get_page_count,
    get_page_preview,
    replace_all_text,
)
from converters.ppt_converter import images_to_ppt, pdf_to_ppt, ppt_to_pdf
from converters.watermark import add_text_watermark, redact_patterns

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 100 * 1024 * 1024
app.logger.setLevel(logging.INFO)

UPLOAD_DIR = Path(tempfile.gettempdir()) / "doc_converter_uploads"
UPLOAD_DIR.mkdir(exist_ok=True)

SESSION_ID_RE = re.compile(r"^[0-9a-f]{32}$")

ALLOWED_EXTENSIONS = {
    "pdf", "png", "jpg", "jpeg", "gif", "webp", "bmp", "tiff",
    "ppt", "pptx", "doc", "docx",
}


class PublicError(Exception):
    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def allowed_file(filename: str) -> bool:
    return "." in filename and filename.rsplit(".", 1)[1].lower() in ALLOWED_EXTENSIONS


def is_valid_session_id(session_id: object) -> bool:
    return bool(re.fullmatch(r"[0-9a-f]{32}", str(session_id or "")))


def validate_magic_bytes(path: Path) -> bool:
    """Validate file content matches its extension using magic byte signatures."""
    ext = path.suffix.lower().lstrip(".")
    try:
        with open(path, "rb") as f:
            header = f.read(16)
    except Exception:
        return False

    if not header:
        return False

    if ext == "pdf":
        return header.startswith(b"%PDF-")
    elif ext == "png":
        return header.startswith(b"\x89PNG\r\n\x1a\n")
    elif ext in ("jpg", "jpeg"):
        return header.startswith(b"\xff\xd8\xff")
    elif ext == "gif":
        return header.startswith(b"GIF87a") or header.startswith(b"GIF89a")
    elif ext == "webp":
        return header.startswith(b"RIFF") and len(header) >= 12 and header[8:12] == b"WEBP"
    elif ext == "bmp":
        return header.startswith(b"BM")
    elif ext == "tiff":
        return header.startswith(b"II*\x00") or header.startswith(b"MM\x00*")
    elif ext in ("docx", "pptx"):
        return header.startswith(b"PK\x03\x04")
    elif ext in ("doc", "ppt"):
        return header.startswith(b"\xd0\xcf\x11\xe0") or header.startswith(b"PK\x03\x04")
    return True


def clean_stale_sessions(max_age_seconds: int = 3600):
    """Automatically remove temporary session directories older than max_age_seconds."""
    now = time.time()
    try:
        for item in UPLOAD_DIR.iterdir():
            if item.is_dir():
                try:
                    if now - item.stat().st_mtime > max_age_seconds:
                        shutil.rmtree(item, ignore_errors=True)
                except OSError:
                    pass
    except Exception:
        pass


def save_uploads(files) -> tuple[Path, list[Path]]:
    clean_stale_sessions()
    session_id = secrets.token_hex(16)
    session_dir = UPLOAD_DIR / session_id
    session_dir.mkdir(parents=True, exist_ok=True)
    saved = []
    for idx, f in enumerate(files):
        if f and f.filename and allowed_file(f.filename):
            name = secure_filename(f.filename)
            if not name:
                name = f"upload_{secrets.token_hex(4)}"
            path = session_dir / f"{idx:03d}_{name}"
            f.save(path)
            if validate_magic_bytes(path):
                saved.append(path)
            else:
                try:
                    path.unlink(missing_ok=True)
                except OSError:
                    pass
    return session_dir, saved


def cleanup(session_dir: Path):
    shutil.rmtree(session_dir, ignore_errors=True)


def persist_session(session_dir: Path) -> str:
    session_key = session_dir.name
    dest = UPLOAD_DIR / session_key
    if session_dir != dest:
        if dest.exists():
            shutil.rmtree(dest, ignore_errors=True)
        shutil.move(str(session_dir), str(dest))
    return session_key


def get_session_pdf(session_id: str) -> tuple[Path | None, Path | None]:
    if not is_valid_session_id(session_id):
        return None, None
    base_dir = UPLOAD_DIR.resolve()
    session_dir = (base_dir / session_id).resolve()
    if base_dir not in session_dir.parents or not session_dir.is_dir():
        return None, None
    pdfs = sorted(session_dir.glob("*.pdf"))
    if not pdfs:
        return None, None
    return session_dir, pdfs[0]


def error_response(message: str, status_code: int = 400):
    return jsonify({"error": message}), status_code


def _send_file_bytes(
    file_path: Path,
    download_name: str,
    mimetype: str | None = None,
    extra_headers: dict[str, str] | None = None,
):
    buf = io.BytesIO(file_path.read_bytes())
    buf.seek(0)
    resp = send_file(buf, mimetype=mimetype, as_attachment=True, download_name=download_name)
    if extra_headers:
        for key, value in extra_headers.items():
            resp.headers[key] = str(value)
    return resp


def _parse_bool(value, default: bool = False) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in ("1", "true", "yes", "on")


def safe_processing_error(error: Exception, fallback: str = "Unable to process this file"):
    if isinstance(error, PublicError):
        app.logger.info("Rejected request: %s", error.message)
        return error_response(error.message, error.status_code)
    if is_invalid_pdf_error(error):
        app.logger.info("Rejected invalid PDF upload")
        return error_response("Invalid PDF file", 400)
    app.logger.error("Processing failed: %s", error.__class__.__name__)
    return error_response(fallback, 500)


def is_invalid_pdf_error(error: Exception) -> bool:
    if isinstance(error, (fitz.FileDataError, fitz.EmptyFileError)):
        return True
    message = str(error).lower()
    invalid_markers = (
        "cannot open broken document",
        "cannot open empty document",
        "failed to open file",
        "no objects found",
        "not a pdf",
        "xref",
        "trailer",
        "syntax error",
    )
    return any(marker in message for marker in invalid_markers)


def validate_pdf(path: Path, *, allow_encrypted: bool = False):
    try:
        doc = fitz.open(path)
        try:
            if doc.needs_pass:
                if allow_encrypted:
                    return
                raise PublicError("This PDF is password-protected. Unlock it first using Protect / Unlock PDF.", 400)
            page_count = len(doc)
        finally:
            doc.close()
    except PublicError:
        raise
    except Exception as e:
        raise PublicError("Invalid PDF file", 400) from e
    if page_count < 1:
        raise PublicError("Invalid PDF file", 400)


def validate_pdfs(paths: list[Path]):
    for path in paths:
        validate_pdf(path)


def require_saved_paths(session_dir: Path, paths: list[Path], message: str):
    if not paths:
        cleanup(session_dir)
        raise PublicError(message, 400)


@app.errorhandler(413)
def handle_file_too_large(_error):
    return jsonify({"error": "File exceeds the 100 MB limit."}), 413


@app.after_request
def add_security_headers(response):
    in_aistudio_preview = bool(os.environ.get("APPLET_ID"))
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    if not in_aistudio_preview:
        response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
    response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    csp_directives = [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "media-src 'self' https://d8j0ntlcm91z4.cloudfront.net blob: data:",
        "img-src 'self' data: blob: https://d8j0ntlcm91z4.cloudfront.net",
        "connect-src 'self'",
        "object-src 'none'",
    ]
    if not in_aistudio_preview:
        csp_directives.append("frame-ancestors 'none'")
    csp = "; ".join(csp_directives) + ";"
    response.headers.setdefault("Content-Security-Policy", csp)
    if request.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
        response.headers["Pragma"] = "no-cache"
    return response


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/health")
def health():
    """Readiness endpoint reporting engine availability without exposing system paths."""
    return jsonify({
        "status": "ok",
        "fitz": True,
        "tesseract": bool(shutil.which("tesseract")),
        "soffice": bool(shutil.which("soffice") or shutil.which("libreoffice")),
    })


@app.route("/service-worker.js")
def service_worker():
    response = send_from_directory(app.static_folder, "service-worker.js")
    response.headers["Cache-Control"] = "no-cache"
    response.headers["Service-Worker-Allowed"] = "/"
    return response


@app.route("/api/preview/<session_id>/<int:page_num>")
def api_preview(session_id: str, page_num: int):
    if not is_valid_session_id(session_id):
        return error_response("Invalid session_id", 400)
    _, pdf_path = get_session_pdf(session_id)
    if not pdf_path:
        return error_response("Session expired or not found", 404)
    try:
        buf = get_page_preview(pdf_path, max(0, page_num - 1))
        return send_file(buf, mimetype="image/png")
    except Exception as e:
        return safe_processing_error(e, "Unable to preview this PDF")


# ── Converters ──────────────────────────────────────────────────────────────

@app.route("/api/convert/image-to-pdf", methods=["POST"])
def api_image_to_pdf():
    files = request.files.getlist("files")
    if not files:
        return error_response("No files uploaded", 400)
    session_dir, paths = save_uploads(files)
    if not paths:
        cleanup(session_dir)
        return error_response("No valid image files", 400)
    try:
        out = session_dir / "converted.pdf"
        images_to_pdf(paths, out)
        return _send_file_bytes(out, "converted.pdf", mimetype="application/pdf")
    except Exception as e:
        return safe_processing_error(e, "Unable to convert these images")
    finally:
        cleanup(session_dir)


@app.route("/api/convert/pdf-to-images", methods=["POST"])
def api_pdf_to_images():
    f = request.files.get("file")
    if not f:
        return error_response("No file uploaded", 400)
    session_dir, paths = save_uploads([f])
    try:
        require_saved_paths(session_dir, paths, "No valid PDF file uploaded")
        validate_pdf(paths[0])
        buf = pdf_to_images_zip(paths[0])
        return send_file(buf, mimetype="application/zip", as_attachment=True, download_name="pages.zip")
    except Exception as e:
        return safe_processing_error(e, "Unable to convert this PDF")
    finally:
        cleanup(session_dir)


@app.route("/api/convert/pdf-to-ppt", methods=["POST"])
def api_pdf_to_ppt():
    f = request.files.get("file")
    if not f:
        return error_response("No file uploaded", 400)
    session_dir, paths = save_uploads([f])
    try:
        require_saved_paths(session_dir, paths, "No valid PDF file uploaded")
        validate_pdf(paths[0])
        out = session_dir / "converted.pptx"
        pdf_to_ppt(paths[0], out)
        return _send_file_bytes(
            out,
            "converted.pptx",
            mimetype="application/vnd.openxmlformats-officedocument.presentationml.presentation",
        )
    except Exception as e:
        return safe_processing_error(e, "Unable to convert this PDF")
    finally:
        cleanup(session_dir)


@app.route("/api/convert/ppt-to-pdf", methods=["POST"])
def api_ppt_to_pdf():
    f = request.files.get("file")
    if not f:
        return error_response("No file uploaded", 400)
    session_dir, paths = save_uploads([f])
    try:
        require_saved_paths(session_dir, paths, "No valid PowerPoint file uploaded")
        out = session_dir / "converted.pdf"
        ppt_to_pdf(paths[0], out)
        return _send_file_bytes(out, "converted.pdf", mimetype="application/pdf")
    except Exception as e:
        return safe_processing_error(e, "Unable to convert this PowerPoint file")
    finally:
        cleanup(session_dir)


@app.route("/api/convert/word-to-pdf", methods=["POST"])
def api_word_to_pdf():
    f = request.files.get("file")
    if not f:
        return error_response("No file uploaded", 400)
    session_dir, paths = save_uploads([f])
    try:
        require_saved_paths(session_dir, paths, "No valid Word file uploaded")
        out = session_dir / "converted.pdf"
        word_to_pdf(paths[0], out)
        return _send_file_bytes(out, "converted.pdf", mimetype="application/pdf")
    except Exception as e:
        return safe_processing_error(e, "Unable to convert this Word file")
    finally:
        cleanup(session_dir)


@app.route("/api/convert/image-to-ppt", methods=["POST"])
def api_image_to_ppt():
    files = request.files.getlist("files")
    if not files:
        return error_response("No files uploaded", 400)
    session_dir, paths = save_uploads(files)
    try:
        require_saved_paths(session_dir, paths, "No valid image files uploaded")
        out = session_dir / "converted.pptx"
        images_to_ppt(paths, out)
        return _send_file_bytes(
            out,
            "converted.pptx",
            mimetype="application/vnd.openxmlformats-officedocument.presentationml.presentation",
        )
    except Exception as e:
        return safe_processing_error(e, "Unable to convert these images")
    finally:
        cleanup(session_dir)


@app.route("/api/convert/pdf-to-docx", methods=["POST"])
def api_pdf_to_docx():
    f = request.files.get("file")
    if not f:
        return error_response("No file uploaded", 400)
    session_dir, paths = save_uploads([f])
    try:
        require_saved_paths(session_dir, paths, "No valid PDF file uploaded")
        validate_pdf(paths[0])
        out = session_dir / "converted.docx"
        pdf_to_docx(paths[0], out)
        return _send_file_bytes(
            out,
            "converted.docx",
            mimetype="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        )
    except Exception as e:
        return safe_processing_error(e, "Unable to convert this PDF")
    finally:
        cleanup(session_dir)


@app.route("/api/convert/merge-pdf", methods=["POST"])
def api_merge_pdf():
    files = request.files.getlist("files")
    if len(files) < 2:
        return error_response("Upload at least 2 PDF files", 400)
    session_dir, paths = save_uploads(files)
    try:
        require_saved_paths(session_dir, paths, "No valid PDF files uploaded")
        if len(paths) < 2:
            raise PublicError("Upload at least 2 PDF files", 400)
        validate_pdfs(paths)
        out = session_dir / "merged.pdf"
        merge_pdfs(paths, out)
        return _send_file_bytes(out, "merged.pdf", mimetype="application/pdf")
    except Exception as e:
        return safe_processing_error(e, "Unable to merge these PDFs")
    finally:
        cleanup(session_dir)


@app.route("/api/convert/split-pdf", methods=["POST"])
def api_split_pdf():
    f = request.files.get("file")
    if not f:
        return error_response("No file uploaded", 400)
    page_range = (request.form.get("page_range") or "").strip()
    output_mode = (request.form.get("output_mode") or "pdf").strip().lower()
    session_dir, paths = save_uploads([f])
    try:
        require_saved_paths(session_dir, paths, "No valid PDF file uploaded")
        validate_pdf(paths[0])
        if page_range:
            if output_mode == "zip":
                buf = split_pdf_zip(paths[0], page_range=page_range)
                return send_file(buf, mimetype="application/zip", as_attachment=True, download_name="split_pages.zip")
            out = session_dir / "extracted_pages.pdf"
            extract_page_range_pdf(paths[0], page_range, out)
            return _send_file_bytes(out, "extracted_pages.pdf", mimetype="application/pdf")
        buf = split_pdf_zip(paths[0])
        return send_file(buf, mimetype="application/zip", as_attachment=True, download_name="split_pages.zip")
    except ValueError as e:
        return error_response(str(e), 400)
    except Exception as e:
        return safe_processing_error(e, "Unable to split this PDF")
    finally:
        cleanup(session_dir)


@app.route("/api/convert/compress-pdf", methods=["POST"])
def api_compress_pdf():
    f = request.files.get("file")
    if not f:
        return error_response("No file uploaded", 400)
    preset = (request.form.get("preset") or "balanced").strip().lower()
    if preset not in ("balanced", "maximum", "high_quality"):
        preset = "balanced"
    session_dir, paths = save_uploads([f])
    try:
        require_saved_paths(session_dir, paths, "No valid PDF file uploaded")
        validate_pdf(paths[0])
        original_size = paths[0].stat().st_size
        out = session_dir / "compressed.pdf"
        compress_pdf(paths[0], out, preset=preset)
        compressed_size = out.stat().st_size
        return _send_file_bytes(
            out,
            "compressed.pdf",
            mimetype="application/pdf",
            extra_headers={
                "X-Original-Size": str(original_size),
                "X-Compressed-Size": str(compressed_size),
                "X-Compression-Preset": preset,
            },
        )
    except Exception as e:
        return safe_processing_error(e, "Unable to compress this PDF")
    finally:
        cleanup(session_dir)


@app.route("/api/convert/pdf-ocr", methods=["POST"])
def api_pdf_ocr():
    f = request.files.get("file")
    mode = request.form.get("mode", "pdf")
    if not f:
        return error_response("No file uploaded", 400)
    session_dir, paths = save_uploads([f])
    try:
        require_saved_paths(session_dir, paths, "No valid PDF file uploaded")
        validate_pdf(paths[0])
        if mode == "text":
            buf = ocr_pdf_to_text_bytes(paths[0])
            return send_file(buf, mimetype="text/plain", as_attachment=True, download_name="ocr_text.txt")
        out = session_dir / "searchable.pdf"
        ocr_pdf_to_searchable(paths[0], out)
        return _send_file_bytes(out, "searchable.pdf", mimetype="application/pdf")
    except Exception as e:
        return safe_processing_error(e, "Unable to run OCR on this PDF")
    finally:
        cleanup(session_dir)


@app.route("/api/convert/image-ocr", methods=["POST"])
def api_image_ocr():
    f = request.files.get("file")
    if not f:
        return error_response("No file uploaded", 400)
    session_dir, paths = save_uploads([f])
    try:
        require_saved_paths(session_dir, paths, "No valid image file uploaded")
        buf = ocr_image_to_text_bytes(paths[0])
        return send_file(buf, mimetype="text/plain", as_attachment=True, download_name="ocr_text.txt")
    except Exception as e:
        return safe_processing_error(e, "Unable to run OCR on this image")
    finally:
        cleanup(session_dir)


# ── Watermark, Smart Redact & PDF Security ──────────────────────────────────

@app.route("/api/tools/watermark-pdf", methods=["POST"])
def api_watermark_pdf():
    f = request.files.get("file")
    if not f:
        return error_response("No file uploaded", 400)
    text = (request.form.get("text") or "").strip()
    if not text:
        return error_response("Watermark text is required", 400)

    try:
        opacity = float(request.form.get("opacity", 0.25))
        angle = float(request.form.get("angle", 45))
        font_size = float(request.form.get("font_size", 48))
    except ValueError:
        return error_response("Invalid watermark numeric parameters", 400)

    color = (request.form.get("color") or "#888888").strip()
    session_dir, paths = save_uploads([f])
    try:
        require_saved_paths(session_dir, paths, "No valid PDF file uploaded")
        validate_pdf(paths[0])
        out = session_dir / "watermarked.pdf"
        add_text_watermark(
            paths[0],
            out,
            text=text,
            opacity=opacity,
            angle=angle,
            font_size=font_size,
            color=color,
        )
        return _send_file_bytes(out, "watermarked.pdf", mimetype="application/pdf")
    except ValueError as e:
        return error_response(str(e), 400)
    except Exception as e:
        return safe_processing_error(e, "Unable to watermark this PDF")
    finally:
        cleanup(session_dir)


@app.route("/api/tools/smart-redact", methods=["POST"])
def api_smart_redact():
    f = request.files.get("file")
    if not f:
        return error_response("No file uploaded", 400)

    redact_emails = _parse_bool(request.form.get("redact_emails"), True)
    redact_phones = _parse_bool(request.form.get("redact_phones"), True)
    redact_cards = _parse_bool(request.form.get("redact_cards"), True)
    raw_terms = request.form.get("custom_terms") or ""
    custom_terms = [t.strip() for t in re.split(r"[,\n;]+", raw_terms) if t.strip()]

    if not (redact_emails or redact_phones or redact_cards or custom_terms):
        return error_response("Enable at least one PII detector or enter custom terms to redact.", 400)

    session_dir, paths = save_uploads([f])
    try:
        require_saved_paths(session_dir, paths, "No valid PDF file uploaded")
        validate_pdf(paths[0])
        out = session_dir / "redacted.pdf"
        result = redact_patterns(
            paths[0],
            out,
            redact_emails=redact_emails,
            redact_phones=redact_phones,
            redact_cards=redact_cards,
            custom_terms=custom_terms,
        )
        return _send_file_bytes(
            out,
            "redacted.pdf",
            mimetype="application/pdf",
            extra_headers={
                "X-Redactions-Count": str(result["redactions_applied"]),
                "X-Pages-Redacted": str(result["pages_redacted"]),
            },
        )
    except ValueError as e:
        return error_response(str(e), 400)
    except Exception as e:
        return safe_processing_error(e, "Unable to redact this PDF")
    finally:
        cleanup(session_dir)


@app.route("/api/tools/protect-pdf", methods=["POST"])
def api_protect_pdf():
    f = request.files.get("file")
    if not f:
        return error_response("No file uploaded", 400)

    action = (request.form.get("action") or "protect").strip().lower()
    password = request.form.get("password") or ""
    if action not in ("protect", "unlock"):
        return error_response("Invalid action. Use 'protect' or 'unlock'.", 400)
    if not password:
        return error_response("Password is required.", 400)

    session_dir, paths = save_uploads([f])
    try:
        require_saved_paths(session_dir, paths, "No valid PDF file uploaded")
        validate_pdf(paths[0], allow_encrypted=(action == "unlock"))
        if action == "unlock":
            out = session_dir / "unlocked.pdf"
            unlock_pdf(paths[0], out, password)
            return _send_file_bytes(out, "unlocked.pdf", mimetype="application/pdf")
        out = session_dir / "protected.pdf"
        protect_pdf(paths[0], out, user_password=password)
        return _send_file_bytes(out, "protected.pdf", mimetype="application/pdf")
    except ValueError as e:
        return error_response(str(e), 400)
    except Exception as e:
        return safe_processing_error(e, "Unable to process PDF security request")
    finally:
        cleanup(session_dir)


# ── Delete & Organize PDF Pages ─────────────────────────────────────────────

@app.route("/api/tools/delete-pages/load", methods=["POST"])
def api_delete_pages_load():
    f = request.files.get("file")
    if not f:
        return error_response("No file uploaded", 400)
    session_dir, paths = save_uploads([f])
    try:
        require_saved_paths(session_dir, paths, "No valid PDF file uploaded")
        validate_pdf(paths[0])
        count = get_page_count(paths[0])
        session_id = persist_session(session_dir)
        return jsonify({"session_id": session_id, "page_count": count})
    except Exception as e:
        cleanup(session_dir)
        return safe_processing_error(e, "Unable to load this PDF")


@app.route("/api/tools/delete-pages", methods=["POST"])
def api_delete_pages():
    data = request.get_json(silent=True) or {}
    session_id = data.get("session_id")
    delete_pages = data.get("delete_pages", [])
    if not session_id:
        return error_response("Missing session_id", 400)
    if not is_valid_session_id(session_id):
        return error_response("Invalid session_id", 400)
    if not delete_pages:
        return error_response("Select at least one page to delete", 400)

    session_dir, pdf_path = get_session_pdf(session_id)
    if not pdf_path:
        return error_response("Session expired or not found", 404)

    try:
        out = session_dir / "_deleted_pages_tmp.pdf"
        delete_pdf_pages(pdf_path, delete_pages, out)
        return _send_file_bytes(out, "edited.pdf", mimetype="application/pdf")
    except ValueError:
        return error_response("Cannot delete all pages. Keep at least one page.", 400)
    except Exception as e:
        return safe_processing_error(e, "Unable to delete pages from this PDF")
    finally:
        cleanup(session_dir)


@app.route("/api/tools/organize-pdf", methods=["POST"])
def api_organize_pdf():
    data = request.get_json(silent=True) or {}
    session_id = data.get("session_id")
    if not session_id:
        return error_response("Missing session_id", 400)
    if not is_valid_session_id(session_id):
        return error_response("Invalid session_id", 400)

    session_dir, pdf_path = get_session_pdf(session_id)
    if not pdf_path:
        return error_response("Session expired or not found", 404)

    page_order = data.get("page_order")
    delete_pages = data.get("delete_pages", [])
    rotations = data.get("rotations") or {}
    download_name = secure_filename(str(data.get("filename") or "organized.pdf")) or "organized.pdf"
    if not download_name.lower().endswith(".pdf"):
        download_name += ".pdf"

    tmp_out = session_dir / f"_org_{secrets.token_hex(6)}.pdf"
    try:
        total = get_page_count(pdf_path)
        if page_order is None:
            removed = {int(p) for p in delete_pages if int(p) > 0}
            page_order = [p for p in range(1, total + 1) if p not in removed]

        organize_pdf(pdf_path, tmp_out, page_order=page_order, rotations=rotations)
        try:
            os.utime(session_dir, None)
        except OSError:
            pass
        return _send_file_bytes(tmp_out, download_name, mimetype="application/pdf")
    except ValueError as e:
        return error_response(str(e), 400)
    except Exception as e:
        return safe_processing_error(e, "Unable to organize this PDF")
    finally:
        tmp_out.unlink(missing_ok=True)


# ── PDF Editor ──────────────────────────────────────────────────────────────

@app.route("/api/editor/load", methods=["POST"])
def api_editor_load():
    f = request.files.get("file")
    if not f:
        return error_response("No file uploaded", 400)
    session_dir, paths = save_uploads([f])
    try:
        require_saved_paths(session_dir, paths, "No valid PDF file uploaded")
        validate_pdf(paths[0])
        pages = extract_text_spans(paths[0])
        count = get_page_count(paths[0])
        session_id = persist_session(session_dir)
        return jsonify({"session_id": session_id, "pages": pages, "page_count": count})
    except Exception as e:
        cleanup(session_dir)
        return safe_processing_error(e, "Unable to load this PDF")


@app.route("/api/editor/save", methods=["POST"])
def api_editor_save():
    data = request.get_json(silent=True) or {}
    session_id = data.get("session_id")
    edits = data.get("edits", [])
    overlays = data.get("overlays", [])
    if not session_id:
        return error_response("Missing session_id", 400)
    if not is_valid_session_id(session_id):
        return error_response("Invalid session_id", 400)

    session_dir, pdf_path = get_session_pdf(session_id)
    if not pdf_path:
        return error_response("Session expired or not found", 404)

    tmp_out = session_dir / f"_edited_{secrets.token_hex(6)}.pdf"
    try:
        if edits:
            apply_text_edits(pdf_path, tmp_out, edits, overlays=overlays)
        elif overlays:
            add_text_overlay(pdf_path, tmp_out, overlays)
        else:
            apply_text_edits(pdf_path, tmp_out, [], overlays=[])

        try:
            os.utime(session_dir, None)
        except OSError:
            pass
        return _send_file_bytes(tmp_out, "edited.pdf", mimetype="application/pdf")
    except Exception as e:
        return safe_processing_error(e, "Unable to save this PDF")
    finally:
        tmp_out.unlink(missing_ok=True)


@app.route("/api/editor/close", methods=["POST"])
def api_editor_close():
    data = request.get_json(force=True, silent=True) or {}
    session_id = data.get("session_id")
    if not session_id:
        return error_response("Missing session_id", 400)
    if not is_valid_session_id(session_id):
        return error_response("Invalid session_id", 400)

    base_dir = UPLOAD_DIR.resolve()
    session_dir = (base_dir / session_id).resolve()
    if base_dir in session_dir.parents and session_dir.exists():
        cleanup(session_dir)
    return jsonify({"status": "closed"})


@app.route("/api/editor/replace-all", methods=["POST"])
def api_editor_replace_all():
    data = request.get_json(silent=True) or {}
    session_id = data.get("session_id")
    find_text = data.get("find_text", "")
    replace_text = data.get("replace_text", "")
    case_sensitive = bool(data.get("case_sensitive", False))
    whole_word = bool(data.get("whole_word", False))
    scope = data.get("scope", "all_pages")
    page_num = data.get("page_num")

    if not session_id:
        return error_response("Missing session_id", 400)
    if not is_valid_session_id(session_id):
        return error_response("Invalid session_id", 400)
    if scope not in ("all_pages", "current_page"):
        return error_response("Scope must be 'all_pages' or 'current_page'", 400)
    if scope == "current_page":
        try:
            page_num = int(page_num)
            if page_num < 1:
                raise ValueError()
        except (TypeError, ValueError):
            return error_response("A valid page_num is required for current_page scope", 400)
    if not str(find_text).strip():
        return error_response("Find text is required", 400)

    session_dir, pdf_path = get_session_pdf(session_id)
    if not pdf_path:
        return error_response("Session expired or not found", 404)

    try:
        result = replace_all_text(
            pdf_path,
            find_text,
            replace_text,
            case_sensitive=case_sensitive,
            whole_word=whole_word,
            scope=scope,
            page_num=page_num,
        )
        try:
            os.utime(session_dir, None)
        except OSError:
            pass
        pages = extract_text_spans(pdf_path)
        return jsonify({
            **result,
            "pages": pages,
            "page_count": len(pages),
        })
    except ValueError as e:
        return error_response(str(e), 400)
    except Exception as e:
        return safe_processing_error(e, "Unable to replace text in this PDF")


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 3000))
    app.run(
        debug=os.environ.get("FLASK_DEBUG") == "1",
        host="0.0.0.0",
        port=port,
        threaded=True,
    )
