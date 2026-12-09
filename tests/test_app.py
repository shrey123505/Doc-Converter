import io
import shutil
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import fitz
import pytest
from docx import Document
from PIL import Image, ImageDraw
from pptx import Presentation

from app import app


HAS_TESSERACT = bool(shutil.which("tesseract"))
HAS_SOFFICE = bool(shutil.which("soffice") or shutil.which("libreoffice"))


@pytest.fixture
def client():
    app.config["TESTING"] = True
    with app.test_client() as c:
        yield c


def make_text_pdf(
    pages_text: list[str],
    *,
    width: float = 595,
    height: float = 842,
    bold: bool = False,
    color: tuple[float, float, float] = (0, 0, 0),
) -> bytes:
    """Create a real multi-page vector PDF in memory."""
    doc = fitz.open()
    fontname = "hebo" if bold else "helv"
    for text in pages_text:
        page = doc.new_page(width=width, height=height)
        page.insert_textbox(
            fitz.Rect(50, 72, width - 50, height - 72),
            text,
            fontsize=14,
            fontname=fontname,
            color=color,
        )
    data = doc.tobytes()
    doc.close()
    return data


def make_scanned_pdf(text: str = "HELLO OCR 2026") -> bytes:
    """Create a raster-only (non-text-layer) PDF from an image with clear text."""
    img = Image.new("RGB", (600, 180), color="white")
    draw = ImageDraw.Draw(img)
    draw.text((40, 70), text, fill="black")
    img_buf = io.BytesIO()
    img.save(img_buf, format="PNG")
    img_buf.seek(0)

    img_doc = fitz.open(stream=img_buf.read(), filetype="png")
    pdf_bytes = img_doc.convert_to_pdf()
    img_doc.close()
    return pdf_bytes


def make_image_bytes(
    size: tuple[int, int] = (400, 900),
    fmt: str = "PNG",
    mode: str = "RGB",
    text: str | None = None,
) -> bytes:
    bg = (255, 255, 255, 255) if mode == "RGBA" else (255, 255, 255)
    img = Image.new(mode, size, color=bg)
    if text:
        draw = ImageDraw.Draw(img)
        draw.text((20, 40), text, fill=(0, 0, 0))
    buf = io.BytesIO()
    img.save(buf, format=fmt)
    return buf.getvalue()


def make_docx_bytes(text: str = "Hello DocConvert Word Test") -> bytes:
    doc = Document()
    doc.add_paragraph(text)
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def make_pptx_bytes(text: str = "Hello DocConvert Slide Test") -> bytes:
    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[5])
    if slide.shapes.title:
        slide.shapes.title.text = text
    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue()


# ── Core Routes & Health ────────────────────────────────────────────────────

def test_index_and_health(client):
    res = client.get("/")
    assert res.status_code == 200
    html = res.data.decode("utf-8")
    for required_id in (
        "panel-convert",
        "panel-editor",
        "delete-pages-tool",
        "command-palette",
        "global-drop-overlay",
        "security-faq",
        "mobile-drawer",
    ):
        assert required_id in html
    assert "Content-Security-Policy" in res.headers

    health = client.get("/health")
    assert health.status_code == 200
    payload = health.get_json()
    assert payload["status"] == "ok"
    assert payload["fitz"] is True
    assert isinstance(payload["tesseract"], bool)
    assert isinstance(payload["soffice"], bool)
    # Never leak filesystem paths
    assert "/" not in str(payload)


# ── Security & Validation ───────────────────────────────────────────────────

def test_magic_byte_mismatch_rejected(client):
    fake_pdf = b"NOT A REAL PDF FILE CONTENT"
    res = client.post(
        "/api/convert/compress-pdf",
        data={"file": (io.BytesIO(fake_pdf), "spoofed.pdf")},
        content_type="multipart/form-data",
    )
    assert res.status_code == 400
    assert "error" in res.get_json()


@pytest.mark.parametrize("bad_sid", ["../etc/passwd", "../../app", "not-a-hex-id", "1234", "g" * 32])
def test_session_id_path_traversal_rejected(client, bad_sid):
    # Preview endpoint
    res = client.get(f"/api/preview/{bad_sid}/1")
    assert res.status_code in (400, 404)

    # JSON session endpoints
    for route, body in [
        ("/api/tools/delete-pages", {"session_id": bad_sid, "delete_pages": [1]}),
        ("/api/tools/organize-pdf", {"session_id": bad_sid, "page_order": [1]}),
        ("/api/editor/save", {"session_id": bad_sid, "edits": []}),
        ("/api/editor/replace-all", {"session_id": bad_sid, "find_text": "a", "replace_text": "b"}),
        ("/api/editor/close", {"session_id": bad_sid}),
    ]:
        resp = client.post(route, json=body)
        assert resp.status_code in (400, 404), f"Failed to reject {bad_sid} on {route}"
        assert "error" in resp.get_json()


def test_duplicate_filenames_not_overwritten_in_multi_upload(client):
    img1 = make_image_bytes((200, 200), "PNG")
    img2 = make_image_bytes((300, 200), "PNG")
    res = client.post(
        "/api/convert/image-to-pdf",
        data={
            "files": [
                (io.BytesIO(img1), "image.png"),
                (io.BytesIO(img2), "image.png"),
            ]
        },
        content_type="multipart/form-data",
    )
    assert res.status_code == 200
    doc = fitz.open(stream=res.data, filetype="pdf")
    assert len(doc) == 2
    doc.close()

    pdf1 = make_text_pdf(["First duplicate doc"])
    pdf2 = make_text_pdf(["Second duplicate doc"])
    res_merge = client.post(
        "/api/convert/merge-pdf",
        data={
            "files": [
                (io.BytesIO(pdf1), "same.pdf"),
                (io.BytesIO(pdf2), "same.pdf"),
            ]
        },
        content_type="multipart/form-data",
    )
    assert res_merge.status_code == 200
    merged = fitz.open(stream=res_merge.data, filetype="pdf")
    assert len(merged) == 2
    assert "First duplicate doc" in merged[0].get_text()
    assert "Second duplicate doc" in merged[1].get_text()
    merged.close()


def test_413_error_handler_returns_json(client):
    old_max = app.config["MAX_CONTENT_LENGTH"]
    app.config["MAX_CONTENT_LENGTH"] = 64
    try:
        res = client.post(
            "/api/convert/compress-pdf",
            data={"file": (io.BytesIO(b"%PDF-1.4 " + b"A" * 256), "big.pdf")},
            content_type="multipart/form-data",
        )
        assert res.status_code == 413
        assert res.is_json
        assert "100 MB" in res.get_json()["error"]
    finally:
        app.config["MAX_CONTENT_LENGTH"] = old_max


# ── Converters ──────────────────────────────────────────────────────────────

def test_pdf_to_docx_and_images(client):
    pdf_bytes = make_text_pdf(["Page One Content", "Page Two Content"])

    res_docx = client.post(
        "/api/convert/pdf-to-docx",
        data={"file": (io.BytesIO(pdf_bytes), "sample.pdf")},
        content_type="multipart/form-data",
    )
    assert res_docx.status_code == 200
    assert res_docx.data.startswith(b"PK\x03\x04")

    res_imgs = client.post(
        "/api/convert/pdf-to-images",
        data={"file": (io.BytesIO(pdf_bytes), "sample.pdf")},
        content_type="multipart/form-data",
    )
    assert res_imgs.status_code == 200
    with zipfile.ZipFile(io.BytesIO(res_imgs.data)) as zf:
        assert len(zf.namelist()) == 2


def test_split_pdf_default_zip_and_custom_range(client):
    pdf_bytes = make_text_pdf(["P1", "P2", "P3", "P4"])

    # Default: all pages as ZIP
    res_zip = client.post(
        "/api/convert/split-pdf",
        data={"file": (io.BytesIO(pdf_bytes), "four.pdf")},
        content_type="multipart/form-data",
    )
    assert res_zip.status_code == 200
    with zipfile.ZipFile(io.BytesIO(res_zip.data)) as zf:
        assert len(zf.namelist()) == 4

    # Custom range -> single PDF
    res_range = client.post(
        "/api/convert/split-pdf",
        data={"file": (io.BytesIO(pdf_bytes), "four.pdf"), "page_range": "1-2, 4", "output_mode": "pdf"},
        content_type="multipart/form-data",
    )
    assert res_range.status_code == 200
    extracted = fitz.open(stream=res_range.data, filetype="pdf")
    assert len(extracted) == 3
    assert "P4" in extracted[2].get_text()
    extracted.close()

    # Custom range -> split ZIP
    res_range_zip = client.post(
        "/api/convert/split-pdf",
        data={"file": (io.BytesIO(pdf_bytes), "four.pdf"), "page_range": "2-3", "output_mode": "zip"},
        content_type="multipart/form-data",
    )
    assert res_range_zip.status_code == 200
    with zipfile.ZipFile(io.BytesIO(res_range_zip.data)) as zf:
        assert len(zf.namelist()) == 2


def test_compress_pdf_presets_and_headers(client):
    pdf_bytes = make_text_pdf(["Compression test content " * 40])
    for preset in ("balanced", "maximum", "high_quality"):
        res = client.post(
            "/api/convert/compress-pdf",
            data={"file": (io.BytesIO(pdf_bytes), "sample.pdf"), "preset": preset},
            content_type="multipart/form-data",
        )
        assert res.status_code == 200
        assert res.data.startswith(b"%PDF-")
        assert int(res.headers["X-Original-Size"]) > 0
        assert int(res.headers["X-Compressed-Size"]) > 0


def test_pdf_to_ppt_and_image_to_ppt_fit_inside_slides(client):
    # Tall portrait PDF (would previously overflow 7.5 in slide height)
    portrait_pdf = make_text_pdf(["Portrait Page 1", "Portrait Page 2"], width=500, height=1000)
    res_pdf_ppt = client.post(
        "/api/convert/pdf-to-ppt",
        data={"file": (io.BytesIO(portrait_pdf), "portrait.pdf")},
        content_type="multipart/form-data",
    )
    assert res_pdf_ppt.status_code == 200
    prs = Presentation(io.BytesIO(res_pdf_ppt.data))
    assert len(prs.slides) == 2
    for slide in prs.slides:
        assert len(slide.shapes) == 1
        pic = slide.shapes[0]
        assert pic.left >= 0
        assert pic.top >= 0
        assert pic.left + pic.width <= prs.slide_width
        assert pic.top + pic.height <= prs.slide_height

    # Tall RGBA PNG + WEBP image
    tall_png = make_image_bytes((400, 1200), "PNG", mode="RGBA")
    wide_webp = make_image_bytes((1200, 400), "WEBP", mode="RGB")
    res_img_ppt = client.post(
        "/api/convert/image-to-ppt",
        data={
            "files": [
                (io.BytesIO(tall_png), "tall.png"),
                (io.BytesIO(wide_webp), "wide.webp"),
            ]
        },
        content_type="multipart/form-data",
    )
    assert res_img_ppt.status_code == 200
    prs2 = Presentation(io.BytesIO(res_img_ppt.data))
    assert len(prs2.slides) == 2
    for slide in prs2.slides:
        assert len(slide.shapes) == 1
        pic = slide.shapes[0]
        assert pic.left >= 0
        assert pic.top >= 0
        assert pic.left + pic.width <= prs2.slide_width
        assert pic.top + pic.height <= prs2.slide_height


@pytest.mark.skipif(not HAS_TESSERACT, reason="Tesseract OCR not installed")
def test_pdf_ocr_searchable_and_text_and_image_ocr(client):
    scanned_pdf = make_scanned_pdf("DOCCONVERT OCR TEST")

    # Searchable PDF mode (previously threw AttributeError 500!)
    res_pdf = client.post(
        "/api/convert/pdf-ocr",
        data={"file": (io.BytesIO(scanned_pdf), "scanned.pdf"), "mode": "pdf"},
        content_type="multipart/form-data",
    )
    assert res_pdf.status_code == 200
    assert res_pdf.data.startswith(b"%PDF-")
    ocr_doc = fitz.open(stream=res_pdf.data, filetype="pdf")
    assert len(ocr_doc) == 1
    ocr_doc.close()

    # Plain Text mode
    res_txt = client.post(
        "/api/convert/pdf-ocr",
        data={"file": (io.BytesIO(scanned_pdf), "scanned.pdf"), "mode": "text"},
        content_type="multipart/form-data",
    )
    assert res_txt.status_code == 200
    assert "--- Page 1 ---" in res_txt.data.decode("utf-8")

    # Image OCR
    img_bytes = make_image_bytes((500, 150), "PNG", text="IMAGE OCR 2026")
    res_img = client.post(
        "/api/convert/image-ocr",
        data={"file": (io.BytesIO(img_bytes), "scan.png")},
        content_type="multipart/form-data",
    )
    assert res_img.status_code == 200


@pytest.mark.skipif(not HAS_SOFFICE, reason="LibreOffice not installed")
def test_office_to_pdf_conversions(client):
    docx_bytes = make_docx_bytes()
    res_word = client.post(
        "/api/convert/word-to-pdf",
        data={"file": (io.BytesIO(docx_bytes), "sample.docx")},
        content_type="multipart/form-data",
    )
    assert res_word.status_code == 200
    assert res_word.data.startswith(b"%PDF-")

    pptx_bytes = make_pptx_bytes()
    res_ppt = client.post(
        "/api/convert/ppt-to-pdf",
        data={"file": (io.BytesIO(pptx_bytes), "sample.pptx")},
        content_type="multipart/form-data",
    )
    assert res_ppt.status_code == 200
    assert res_ppt.data.startswith(b"%PDF-")


# ── Live PDF Text Editor ────────────────────────────────────────────────────

def test_editor_true_redaction_session_keepalive_and_close(client):
    pdf_bytes = make_text_pdf(["SecretOriginalLine"], bold=True, color=(0.8, 0.1, 0.1))

    load_res = client.post(
        "/api/editor/load",
        data={"file": (io.BytesIO(pdf_bytes), "editme.pdf")},
        content_type="multipart/form-data",
    )
    assert load_res.status_code == 200
    loaded = load_res.get_json()
    sid = loaded["session_id"]
    spans = loaded["pages"][0]["spans"]
    assert len(spans) >= 1
    span = spans[0]
    assert "flags" in span
    assert "color" in span

    # First save: inline edit + new text overlay
    save1 = client.post(
        "/api/editor/save",
        json={
            "session_id": sid,
            "edits": [{
                "page": 1,
                "bbox": span["bbox"],
                "new_text": "CleanReplacedLine",
                "size": span["size"],
                "flags": span["flags"],
                "color": span["color"],
            }],
            "overlays": [{
                "page": 1,
                "x": 72,
                "y": 240,
                "text": "AddedOverlayNote",
                "size": 14,
                "color": "#0033cc",
            }],
        },
    )
    assert save1.status_code == 200
    doc1 = fitz.open(stream=save1.data, filetype="pdf")
    text1 = doc1[0].get_text()
    doc1.close()
    assert "SecretOriginalLine" not in text1
    assert "CleanReplacedLine" in text1
    assert "AddedOverlayNote" in text1

    # Session must still be alive for a second download / further edits!
    save2 = client.post(
        "/api/editor/save",
        json={
            "session_id": sid,
            "edits": [{
                "page": 1,
                "bbox": span["bbox"],
                "new_text": "SecondRevisionLine",
                "size": span["size"],
            }],
        },
    )
    assert save2.status_code == 200
    doc2 = fitz.open(stream=save2.data, filetype="pdf")
    text2 = doc2[0].get_text()
    doc2.close()
    assert "SecondRevisionLine" in text2
    assert "SecretOriginalLine" not in text2

    # Explicitly close session
    close_res = client.post("/api/editor/close", json={"session_id": sid})
    assert close_res.status_code == 200

    # After close, session must be gone (404)
    save3 = client.post("/api/editor/save", json={"session_id": sid, "edits": []})
    assert save3.status_code == 404


def test_editor_replace_all_current_page_vs_all_pages(client):
    pdf_bytes = make_text_pdf(["Alpha token on page one", "Alpha token on page two"])
    load_res = client.post(
        "/api/editor/load",
        data={"file": (io.BytesIO(pdf_bytes), "multi.pdf")},
        content_type="multipart/form-data",
    )
    sid = load_res.get_json()["session_id"]

    # Current page only (page 1)
    rep_cur = client.post(
        "/api/editor/replace-all",
        json={
            "session_id": sid,
            "find_text": "Alpha",
            "replace_text": "Beta",
            "scope": "current_page",
            "page_num": 1,
        },
    )
    assert rep_cur.status_code == 200
    cur_data = rep_cur.get_json()
    assert cur_data["matches_replaced"] == 1
    assert cur_data["changed_pages"] == [1]

    save_mid = client.post("/api/editor/save", json={"session_id": sid, "edits": []})
    doc_mid = fitz.open(stream=save_mid.data, filetype="pdf")
    assert "Beta" in doc_mid[0].get_text()
    assert "Alpha" not in doc_mid[0].get_text()
    assert "Alpha" in doc_mid[1].get_text()
    doc_mid.close()

    # All pages scope now replaces remaining "Alpha" on page 2
    rep_all = client.post(
        "/api/editor/replace-all",
        json={
            "session_id": sid,
            "find_text": "Alpha",
            "replace_text": "Gamma",
            "scope": "all_pages",
        },
    )
    assert rep_all.status_code == 200
    all_data = rep_all.get_json()
    assert all_data["matches_replaced"] == 1
    assert all_data["changed_pages"] == [2]

    client.post("/api/editor/close", json={"session_id": sid})


# ── Delete & Organize Studio ────────────────────────────────────────────────

def test_delete_pages_and_organize_pdf(client):
    pdf_bytes = make_text_pdf(["Page One", "Page Two", "Page Three"])

    # 1. Backward-compatible /api/tools/delete-pages
    load1 = client.post(
        "/api/tools/delete-pages/load",
        data={"file": (io.BytesIO(pdf_bytes), "three.pdf")},
        content_type="multipart/form-data",
    )
    assert load1.status_code == 200
    sid1 = load1.get_json()["session_id"]

    del_res = client.post("/api/tools/delete-pages", json={"session_id": sid1, "delete_pages": [2]})
    assert del_res.status_code == 200
    doc_del = fitz.open(stream=del_res.data, filetype="pdf")
    assert len(doc_del) == 2
    assert "Page One" in doc_del[0].get_text()
    assert "Page Three" in doc_del[1].get_text()
    doc_del.close()

    # 2. Full /api/tools/organize-pdf (delete page 2, reverse order [3, 1], rotate page 3 by 90 deg)
    load2 = client.post(
        "/api/tools/delete-pages/load",
        data={"file": (io.BytesIO(pdf_bytes), "three.pdf")},
        content_type="multipart/form-data",
    )
    sid2 = load2.get_json()["session_id"]

    org_res = client.post(
        "/api/tools/organize-pdf",
        json={
            "session_id": sid2,
            "page_order": [3, 1],
            "rotations": {"3": 90},
            "filename": "reordered.pdf",
        },
    )
    assert org_res.status_code == 200
    doc_org = fitz.open(stream=org_res.data, filetype="pdf")
    assert len(doc_org) == 2
    assert "Page Three" in doc_org[0].get_text()
    assert doc_org[0].rotation == 90
    assert "Page One" in doc_org[1].get_text()
    assert doc_org[1].rotation == 0
    doc_org.close()

    client.post("/api/editor/close", json={"session_id": sid2})


# ── Watermark, Smart Redact & Protect/Unlock ────────────────────────────────

def test_watermark_pdf(client):
    pdf_bytes = make_text_pdf(["Report Body Page 1", "Report Body Page 2"])
    res = client.post(
        "/api/tools/watermark-pdf",
        data={
            "file": (io.BytesIO(pdf_bytes), "report.pdf"),
            "text": "CONFIDENTIAL",
            "opacity": "0.3",
            "angle": "45",
            "font_size": "48",
            "color": "#ff0000",
        },
        content_type="multipart/form-data",
    )
    assert res.status_code == 200
    doc = fitz.open(stream=res.data, filetype="pdf")
    assert len(doc) == 2
    assert "CONFIDENTIAL" in doc[0].get_text()
    assert "CONFIDENTIAL" in doc[1].get_text()
    doc.close()


def test_smart_redact_pdf(client):
    pdf_bytes = make_text_pdf([
        "Contact alice@example.com or call 555-867-5309. Card: 4111-2222-3333-4444. Secret: ProjectOrion."
    ])
    res = client.post(
        "/api/tools/smart-redact",
        data={
            "file": (io.BytesIO(pdf_bytes), "pii.pdf"),
            "redact_emails": "true",
            "redact_phones": "true",
            "redact_cards": "true",
            "custom_terms": "ProjectOrion",
        },
        content_type="multipart/form-data",
    )
    assert res.status_code == 200
    assert int(res.headers["X-Redactions-Count"]) >= 4
    doc = fitz.open(stream=res.data, filetype="pdf")
    text = doc[0].get_text()
    doc.close()
    assert "alice@example.com" not in text
    assert "555-867-5309" not in text
    assert "4111-2222-3333-4444" not in text
    assert "ProjectOrion" not in text


def test_protect_and_unlock_pdf(client):
    pdf_bytes = make_text_pdf(["Top secret financial plan"])

    # Encrypt with AES-256
    res_prot = client.post(
        "/api/tools/protect-pdf",
        data={
            "file": (io.BytesIO(pdf_bytes), "secret.pdf"),
            "action": "protect",
            "password": "StrongPassword123!",
        },
        content_type="multipart/form-data",
    )
    assert res_prot.status_code == 200
    enc_doc = fitz.open(stream=res_prot.data, filetype="pdf")
    assert bool(enc_doc.needs_pass) is True
    enc_doc.close()

    # Wrong password rejected
    res_wrong = client.post(
        "/api/tools/protect-pdf",
        data={
            "file": (io.BytesIO(res_prot.data), "secret.pdf"),
            "action": "unlock",
            "password": "WrongPassword",
        },
        content_type="multipart/form-data",
    )
    assert res_wrong.status_code == 400
    assert "Incorrect password" in res_wrong.get_json()["error"]

    # Correct password unlocks cleanly
    res_unlock = client.post(
        "/api/tools/protect-pdf",
        data={
            "file": (io.BytesIO(res_prot.data), "secret.pdf"),
            "action": "unlock",
            "password": "StrongPassword123!",
        },
        content_type="multipart/form-data",
    )
    assert res_unlock.status_code == 200
    dec_doc = fitz.open(stream=res_unlock.data, filetype="pdf")
    assert bool(dec_doc.needs_pass) is False
    assert "Top secret financial plan" in dec_doc[0].get_text()
    dec_doc.close()


def test_libreoffice_profile_isolation_and_timeout(monkeypatch, tmp_path):
    """Verify Word/PPT LibreOffice runners pass isolated profile URIs and timeout=90."""
    from converters import docx_converter, ppt_converter

    calls = []

    def fake_run(cmd, **kwargs):
        calls.append((cmd, kwargs))
        out_dir = Path(cmd[cmd.index("--outdir") + 1])
        src = Path(cmd[-1])
        (out_dir / f"{src.stem}.pdf").write_bytes(make_text_pdf(["Mocked LO output"]))

    monkeypatch.setattr(docx_converter.shutil, "which", lambda name: "/usr/bin/soffice")
    monkeypatch.setattr(docx_converter.subprocess, "run", fake_run)
    monkeypatch.setattr(ppt_converter.shutil, "which", lambda name: "/usr/bin/soffice")
    monkeypatch.setattr(ppt_converter.subprocess, "run", fake_run)

    src_docx = tmp_path / "doc.docx"
    src_docx.write_bytes(make_docx_bytes())
    out_docx_pdf = tmp_path / "doc_out.pdf"
    docx_converter._word_to_pdf_libreoffice(src_docx, out_docx_pdf)
    assert out_docx_pdf.exists()

    src_pptx = tmp_path / "deck.pptx"
    src_pptx.write_bytes(make_pptx_bytes())
    out_pptx_pdf = tmp_path / "deck_out.pdf"
    ppt_converter._ppt_to_pdf_libreoffice(src_pptx, out_pptx_pdf)
    assert out_pptx_pdf.exists()

    assert len(calls) == 2
    profile_args = []
    for cmd, kwargs in calls:
        assert kwargs.get("timeout") == 90
        env_args = [arg for arg in cmd if arg.startswith("-env:UserInstallation=file://")]
        assert len(env_args) == 1
        profile_args.append(env_args[0])
    # Each invocation must receive its own distinct temporary profile URI
    assert profile_args[0] != profile_args[1]

