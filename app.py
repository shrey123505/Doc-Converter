import io
import os
import shutil
import tempfile
import uuid
from pathlib import Path

from flask import Flask, jsonify, render_template, request, send_file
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

UPLOAD_DIR = Path(tempfile.gettempdir()) / "doc_converter_uploads"
UPLOAD_DIR.mkdir(exist_ok=True)

ALLOWED_EXTENSIONS = {
    "pdf", "png", "jpg", "jpeg", "gif", "webp", "bmp", "tiff",
    "ppt", "pptx", "doc", "docx",
}


def allowed_file(filename: str) -> bool:
    return "." in filename and filename.rsplit(".", 1)[1].lower() in ALLOWED_EXTENSIONS


def save_uploads(files) -> tuple[Path, list[Path]]:
    session_id = uuid.uuid4().hex[:12]
    session_dir = UPLOAD_DIR / session_id
    session_dir.mkdir(parents=True, exist_ok=True)
    saved = []
    for f in files:
        if f and f.filename and allowed_file(f.filename):
            name = secure_filename(f.filename)
            path = session_dir / name
            f.save(path)
            saved.append(path)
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


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/preview/<session_id>/<int:page_num>")
def api_preview(session_id: str, page_num: int):
    _, pdf_path = get_session_pdf(session_id)
    if not pdf_path:
        return jsonify({"error": "Session expired or not found"}), 404
    try:
        buf = get_page_preview(pdf_path, page_num - 1)
        return send_file(buf, mimetype="image/png")
    except Exception as e:
        return jsonify({"error": str(e)}), 500


# ── Converters ──────────────────────────────────────────────────────────────

@app.route("/api/convert/image-to-pdf", methods=["POST"])
def api_image_to_pdf():
    files = request.files.getlist("files")
    if not files:
        return jsonify({"error": "No files uploaded"}), 400
    session_dir, paths = save_uploads(files)
    if not paths:
        cleanup(session_dir)
        return jsonify({"error": "No valid image files"}), 400
    try:
        out = session_dir / "converted.pdf"
        images_to_pdf(paths, out)
        return send_file(out, as_attachment=True, download_name="converted.pdf")
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cleanup(session_dir)


@app.route("/api/convert/pdf-to-images", methods=["POST"])
def api_pdf_to_images():
    f = request.files.get("file")
    if not f:
        return jsonify({"error": "No file uploaded"}), 400
    session_dir, paths = save_uploads([f])
    try:
        buf = pdf_to_images_zip(paths[0])
        return send_file(buf, mimetype="application/zip", as_attachment=True, download_name="pages.zip")
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cleanup(session_dir)


@app.route("/api/convert/pdf-to-ppt", methods=["POST"])
def api_pdf_to_ppt():
    f = request.files.get("file")
    if not f:
        return jsonify({"error": "No file uploaded"}), 400
    session_dir, paths = save_uploads([f])
    try:
        out = session_dir / "converted.pptx"
        pdf_to_ppt(paths[0], out)
        return send_file(out, as_attachment=True, download_name="converted.pptx")
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cleanup(session_dir)


@app.route("/api/convert/ppt-to-pdf", methods=["POST"])
def api_ppt_to_pdf():
    f = request.files.get("file")
    if not f:
        return jsonify({"error": "No file uploaded"}), 400
    session_dir, paths = save_uploads([f])
    try:
        out = session_dir / "converted.pdf"
        ppt_to_pdf(paths[0], out)
        return send_file(out, as_attachment=True, download_name="converted.pdf")
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cleanup(session_dir)


@app.route("/api/convert/word-to-pdf", methods=["POST"])
def api_word_to_pdf():
    f = request.files.get("file")
    if not f:
        return jsonify({"error": "No file uploaded"}), 400
    session_dir, paths = save_uploads([f])
    try:
        out = session_dir / "converted.pdf"
        word_to_pdf(paths[0], out)
        return send_file(out, as_attachment=True, download_name="converted.pdf")
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cleanup(session_dir)


@app.route("/api/convert/image-to-ppt", methods=["POST"])
def api_image_to_ppt():
    files = request.files.getlist("files")
    if not files:
        return jsonify({"error": "No files uploaded"}), 400
    session_dir, paths = save_uploads(files)
    try:
        out = session_dir / "converted.pptx"
        images_to_ppt(paths, out)
        return send_file(out, as_attachment=True, download_name="converted.pptx")
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cleanup(session_dir)


@app.route("/api/convert/pdf-to-docx", methods=["POST"])
def api_pdf_to_docx():
    f = request.files.get("file")
    if not f:
        return jsonify({"error": "No file uploaded"}), 400
    session_dir, paths = save_uploads([f])
    try:
        out = session_dir / "converted.docx"
        pdf_to_docx(paths[0], out)
        return send_file(out, as_attachment=True, download_name="converted.docx")
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cleanup(session_dir)


@app.route("/api/convert/merge-pdf", methods=["POST"])
def api_merge_pdf():
    files = request.files.getlist("files")
    if len(files) < 2:
        return jsonify({"error": "Upload at least 2 PDF files"}), 400
    session_dir, paths = save_uploads(files)
    try:
        out = session_dir / "merged.pdf"
        merge_pdfs(paths, out)
        return send_file(out, as_attachment=True, download_name="merged.pdf")
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cleanup(session_dir)


@app.route("/api/convert/split-pdf", methods=["POST"])
def api_split_pdf():
    f = request.files.get("file")
    if not f:
        return jsonify({"error": "No file uploaded"}), 400
    session_dir, paths = save_uploads([f])
    try:
        buf = split_pdf_zip(paths[0])
        return send_file(buf, mimetype="application/zip", as_attachment=True, download_name="split_pages.zip")
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cleanup(session_dir)


@app.route("/api/convert/compress-pdf", methods=["POST"])
def api_compress_pdf():
    f = request.files.get("file")
    if not f:
        return jsonify({"error": "No file uploaded"}), 400
    session_dir, paths = save_uploads([f])
    try:
        out = session_dir / "compressed.pdf"
        compress_pdf(paths[0], out)
        return send_file(out, as_attachment=True, download_name="compressed.pdf")
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cleanup(session_dir)


@app.route("/api/convert/pdf-ocr", methods=["POST"])
def api_pdf_ocr():
    f = request.files.get("file")
    mode = request.form.get("mode", "pdf")
    if not f:
        return jsonify({"error": "No file uploaded"}), 400
    session_dir, paths = save_uploads([f])
    try:
        if mode == "text":
            buf = ocr_pdf_to_text_bytes(paths[0])
            return send_file(buf, mimetype="text/plain", as_attachment=True, download_name="ocr_text.txt")
        out = session_dir / "searchable.pdf"
        ocr_pdf_to_searchable(paths[0], out)
        return send_file(out, as_attachment=True, download_name="searchable.pdf")
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cleanup(session_dir)


@app.route("/api/convert/image-ocr", methods=["POST"])
def api_image_ocr():
    f = request.files.get("file")
    if not f:
        return jsonify({"error": "No file uploaded"}), 400
    session_dir, paths = save_uploads([f])
    try:
        buf = ocr_image_to_text_bytes(paths[0])
        return send_file(buf, mimetype="text/plain", as_attachment=True, download_name="ocr_text.txt")
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cleanup(session_dir)


# ── Delete PDF Pages ────────────────────────────────────────────────────────

@app.route("/api/tools/delete-pages/load", methods=["POST"])
def api_delete_pages_load():
    f = request.files.get("file")
    if not f:
        return jsonify({"error": "No file uploaded"}), 400
    session_dir, paths = save_uploads([f])
    try:
        count = get_page_count(paths[0])
        session_id = persist_session(session_dir)
        return jsonify({"session_id": session_id, "page_count": count})
    except Exception as e:
        cleanup(session_dir)
        return jsonify({"error": str(e)}), 500


@app.route("/api/tools/delete-pages", methods=["POST"])
def api_delete_pages():
    data = request.get_json(silent=True) or {}
    session_id = data.get("session_id")
    delete_pages = data.get("delete_pages", [])
    if not session_id:
        return jsonify({"error": "Missing session_id"}), 400
    if not delete_pages:
        return jsonify({"error": "Select at least one page to delete"}), 400

    session_dir, pdf_path = get_session_pdf(session_id)
    if not pdf_path:
        return jsonify({"error": "Session expired or not found"}), 404

    try:
        out = session_dir / "deleted_pages.pdf"
        delete_pdf_pages(pdf_path, delete_pages, out)
        return send_file(out, as_attachment=True, download_name="edited.pdf")
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        cleanup(session_dir)


# ── PDF Editor ──────────────────────────────────────────────────────────────

@app.route("/api/editor/load", methods=["POST"])
def api_editor_load():
    f = request.files.get("file")
    if not f:
        return jsonify({"error": "No file uploaded"}), 400
    session_dir, paths = save_uploads([f])
    try:
        pages = extract_text_spans(paths[0])
        count = get_page_count(paths[0])
        session_id = persist_session(session_dir)
        return jsonify({"session_id": session_id, "pages": pages, "page_count": count})
    except Exception as e:
        cleanup(session_dir)
        return jsonify({"error": str(e)}), 500


@app.route("/api/editor/save", methods=["POST"])
def api_editor_save():
    data = request.get_json(silent=True) or {}
    session_id = data.get("session_id")
    edits = data.get("edits", [])
    if not session_id:
        return jsonify({"error": "Missing session_id"}), 400

    session_dir, pdf_path = get_session_pdf(session_id)
    if not pdf_path:
        return jsonify({"error": "Session expired or not found"}), 404

    try:
        out = session_dir / "edited.pdf"
        apply_text_edits(pdf_path, out, edits)
        return send_file(out, as_attachment=True, download_name="edited.pdf")
    except Exception as e:
        return jsonify({"error": str(e)}), 500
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
        return jsonify({"error": "Missing session_id"}), 400
    if scope != "all_pages":
        return jsonify({"error": "Only all_pages scope is supported"}), 400
    if not str(find_text).strip():
        return jsonify({"error": "Find text is required"}), 400

    _, pdf_path = get_session_pdf(session_id)
    if not pdf_path:
        return jsonify({"error": "Session expired or not found"}), 404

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
        return jsonify({"error": str(e)}), 500

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    app.run(debug=True, host="0.0.0.0", port=port)
