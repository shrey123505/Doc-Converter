import io
import logging
import os
import secrets
import shutil
import tempfile
import time
import uuid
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
    images_to_pdf,
    merge_pdfs,
    pdf_to_docx,
    pdf_to_images_zip,
    split_pdf_zip,
)
from converters.pdf_editor import (
    apply_text_edits,
    extract_text_spans,
    get_page_count,
    get_page_preview,
    replace_all_text,
)
from converters.ppt_converter import images_to_ppt, pdf_to_ppt, ppt_to_pdf

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 100 * 1024 * 1024
app.logger.setLevel(logging.INFO)

UPLOAD_DIR = Path(tempfile.gettempdir()) / "doc_converter_uploads"
UPLOAD_DIR.mkdir(exist_ok=True)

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
    for f in files:
        if f and f.filename and allowed_file(f.filename):
            name = secure_filename(f.filename)
            if not name:
                name = f"upload_{secrets.token_hex(4)}"
            path = session_dir / name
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
    session_dir = UPLOAD_DIR / session_id
    if not session_dir.exists():
        return None, None
    pdfs = list(session_dir.glob("*.pdf"))
    if not pdfs:
        return None, None
    return session_dir, pdfs[0]


def error_response(message: str, status_code: int = 400):
    return jsonify({"error": message}), status_code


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


def validate_pdf(path: Path):
    try:
        doc = fitz.open(path)
        page_count = len(doc)
        doc.close()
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


@app.after_request
def add_security_headers(response):
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
    response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    csp = (
        "default-src 'self'; "
        "script-src 'self' 'unsafe-inline'; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com data:; "
        "media-src 'self' https://d8j0ntlcm91z4.cloudfront.net blob: data:; "
        "img-src 'self' data: blob: https://d8j0ntlcm91z4.cloudfront.net; "
        "connect-src 'self'; "
        "frame-ancestors 'none'; "
        "object-src 'none';"
    )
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
    """Lightweight readiness endpoint for hosting platforms and smoke tests."""
    return jsonify({"status": "ok"})


@app.route("/service-worker.js")
def service_worker():
    response = send_from_directory(app.static_folder, "service-worker.js")
    response.headers["Cache-Control"] = "no-cache"
    response.headers["Service-Worker-Allowed"] = "/"
    return response


@app.route("/api/preview/<session_id>/<int:page_num>")
def api_preview(session_id: str, page_num: int):
    _, pdf_path = get_session_pdf(session_id)
    if not pdf_path:
        return error_response("Session expired or not found", 404)
    try:
        buf = get_page_preview(pdf_path, page_num - 1)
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
        return send_file(out, as_attachment=True, download_name="converted.pdf")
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
        return send_file(out, as_attachment=True, download_name="converted.pptx")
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
        return send_file(out, as_attachment=True, download_name="converted.pdf")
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
        return send_file(out, as_attachment=True, download_name="converted.pdf")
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
        return send_file(out, as_attachment=True, download_name="converted.pptx")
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
        return send_file(out, as_attachment=True, download_name="converted.docx")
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
        return send_file(out, as_attachment=True, download_name="merged.pdf")
    except Exception as e:
        return safe_processing_error(e, "Unable to merge these PDFs")
    finally:
        cleanup(session_dir)


@app.route("/api/convert/split-pdf", methods=["POST"])
def api_split_pdf():
    f = request.files.get("file")
    if not f:
        return error_response("No file uploaded", 400)
    session_dir, paths = save_uploads([f])
    try:
        require_saved_paths(session_dir, paths, "No valid PDF file uploaded")
        validate_pdf(paths[0])
        buf = split_pdf_zip(paths[0])
        return send_file(buf, mimetype="application/zip", as_attachment=True, download_name="split_pages.zip")
    except Exception as e:
        return safe_processing_error(e, "Unable to split this PDF")
    finally:
        cleanup(session_dir)


@app.route("/api/convert/compress-pdf", methods=["POST"])
def api_compress_pdf():
    f = request.files.get("file")
    if not f:
        return error_response("No file uploaded", 400)
    session_dir, paths = save_uploads([f])
    try:
        require_saved_paths(session_dir, paths, "No valid PDF file uploaded")
        validate_pdf(paths[0])
        out = session_dir / "compressed.pdf"
        compress_pdf(paths[0], out)
        return send_file(out, as_attachment=True, download_name="compressed.pdf")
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
        return send_file(out, as_attachment=True, download_name="searchable.pdf")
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


# ── Delete PDF Pages ────────────────────────────────────────────────────────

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
    if not delete_pages:
        return error_response("Select at least one page to delete", 400)

    session_dir, pdf_path = get_session_pdf(session_id)
    if not pdf_path:
        return error_response("Session expired or not found", 404)

    try:
        out = session_dir / "deleted_pages.pdf"
        delete_pdf_pages(pdf_path, delete_pages, out)
        return send_file(out, as_attachment=True, download_name="edited.pdf")
    except ValueError:
        return error_response("Cannot delete all pages. Keep at least one page.", 400)
    except Exception as e:
        return safe_processing_error(e, "Unable to delete pages from this PDF")
    finally:
        cleanup(session_dir)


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
    if not session_id:
        return error_response("Missing session_id", 400)

    session_dir, pdf_path = get_session_pdf(session_id)
    if not pdf_path:
        return error_response("Session expired or not found", 404)

    try:
        out = session_dir / "edited.pdf"
        apply_text_edits(pdf_path, out, edits)
        return send_file(out, as_attachment=True, download_name="edited.pdf")
    except Exception as e:
        return safe_processing_error(e, "Unable to save this PDF")
    finally:
        cleanup(session_dir)


@app.route("/api/editor/replace-all", methods=["POST"])
def api_editor_replace_all():
    data = request.get_json(silent=True) or {}
    session_id = data.get("session_id")
    find_text = data.get("find_text", "")
    replace_text = data.get("replace_text", "")
    case_sensitive = bool(data.get("case_sensitive", False))
    whole_word = bool(data.get("whole_word", False))
    scope = data.get("scope", "all_pages")

    if not session_id:
        return error_response("Missing session_id", 400)
    if scope != "all_pages":
        return error_response("Only all_pages scope is supported", 400)
    if not str(find_text).strip():
        return error_response("Find text is required", 400)

    _, pdf_path = get_session_pdf(session_id)
    if not pdf_path:
        return error_response("Session expired or not found", 404)

    try:
        result = replace_all_text(
            pdf_path,
            find_text,
            replace_text,
            case_sensitive=case_sensitive,
            whole_word=whole_word,
        )
        pages = extract_text_spans(pdf_path)
        return jsonify({
            **result,
            "pages": pages,
            "page_count": len(pages),
        })
    except Exception as e:
        return safe_processing_error(e, "Unable to replace text in this PDF")

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    app.run(debug=os.environ.get("FLASK_DEBUG") == "1", host="0.0.0.0", port=port)
