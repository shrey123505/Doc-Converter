import io
import shutil
from pathlib import Path

import fitz
from PIL import Image


def _require_tesseract():
    if not shutil.which("tesseract"):
        raise RuntimeError(
            "Tesseract OCR is not installed. "
            "Download from https://github.com/UB-Mannheim/tesseract/wiki "
            "and add it to your PATH."
        )
    try:
        import pytesseract
    except ImportError:
        raise RuntimeError("Install pytesseract: pip install pytesseract")
    return pytesseract


def ocr_image_to_text(image_path: str | Path) -> str:
    pytesseract = _require_tesseract()
    with Image.open(image_path) as img:
        return pytesseract.image_to_string(img)


def ocr_image_to_text_bytes(image_path: str | Path) -> io.BytesIO:
    text = ocr_image_to_text(image_path)
    buf = io.BytesIO(text.encode("utf-8"))
    buf.seek(0)
    return buf


def ocr_pdf_to_searchable(pdf_path: str | Path, output_path: str | Path, dpi: int = 200) -> Path:
    """Create a searchable PDF from a scanned/image PDF using OCR."""
    pytesseract = _require_tesseract()
    doc = fitz.open(pdf_path)
    new_doc = fitz.open()

    try:
        for page in doc:
            if page.get_text().strip():
                new_doc.insert_pdf(doc, from_page=page.number, to_page=page.number)
                continue

            pix = page.get_pixmap(dpi=dpi, alpha=False)
            img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            ocr_pdf_bytes = pytesseract.image_to_pdf_or_hocr(img, extension="pdf")
            ocr_pdf = fitz.open("pdf", ocr_pdf_bytes)
            try:
                new_doc.insert_pdf(ocr_pdf)
            finally:
                ocr_pdf.close()

        if len(new_doc) == 0:
            new_doc.insert_pdf(doc)

        new_doc.save(output_path)
    finally:
        new_doc.close()
        doc.close()

    return Path(output_path)


def ocr_pdf_to_text(pdf_path: str | Path) -> str:
    pytesseract = _require_tesseract()
    doc = fitz.open(pdf_path)
    parts = []

    try:
        for i, page in enumerate(doc):
            pix = page.get_pixmap(dpi=200, alpha=False)
            img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            text = pytesseract.image_to_string(img)
            parts.append(f"--- Page {i + 1} ---\n{text.strip()}\n")
    finally:
        doc.close()

    return "\n".join(parts)


def ocr_pdf_to_text_bytes(pdf_path: str | Path) -> io.BytesIO:
    buf = io.BytesIO(ocr_pdf_to_text(pdf_path).encode("utf-8"))
    buf.seek(0)
    return buf
