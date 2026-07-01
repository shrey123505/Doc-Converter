import io
import zipfile
from pathlib import Path

import fitz
from PIL import Image


def images_to_pdf(image_paths: list[str | Path], output_path: str | Path) -> Path:
    """Combine one or more images into a single PDF."""
    output_path = Path(output_path)
    doc = fitz.open()

    for path in image_paths:
        img = Image.open(path)
        if img.mode in ("RGBA", "P"):
            img = img.convert("RGB")
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=95)
        buf.seek(0)

        img_doc = fitz.open(stream=buf.read(), filetype="jpeg")
        pdf_bytes = img_doc.convert_to_pdf()
        img_doc.close()

        page_doc = fitz.open("pdf", pdf_bytes)
        doc.insert_pdf(page_doc)
        page_doc.close()

    doc.save(output_path)
    doc.close()
    return output_path


def pdf_to_images(pdf_path: str | Path, output_dir: str | Path, dpi: int = 150) -> list[Path]:
    """Render each PDF page as a PNG image."""
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    doc = fitz.open(pdf_path)
    paths: list[Path] = []

    zoom = dpi / 72
    matrix = fitz.Matrix(zoom, zoom)

    for i, page in enumerate(doc):
        pix = page.get_pixmap(matrix=matrix, alpha=False)
        out = output_dir / f"page_{i + 1:03d}.png"
        pix.save(str(out))
        paths.append(out)

    doc.close()
    return paths


def pdf_to_images_zip(pdf_path: str | Path, dpi: int = 150) -> io.BytesIO:
    """Return a ZIP archive containing all PDF pages as PNG images."""
    images = pdf_to_images(pdf_path, Path(pdf_path).parent / "_tmp_imgs", dpi)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for img_path in images:
            zf.write(img_path, img_path.name)
            img_path.unlink(missing_ok=True)
    images[0].parent.rmdir()
    buf.seek(0)
    return buf


def merge_pdfs(pdf_paths: list[str | Path], output_path: str | Path) -> Path:
    """Merge multiple PDFs into one."""
    output_path = Path(output_path)
    result = fitz.open()
    for path in pdf_paths:
        src = fitz.open(path)
        result.insert_pdf(src)
        src.close()
    result.save(output_path)
    result.close()
    return output_path


def split_pdf(pdf_path: str | Path, output_dir: str | Path) -> list[Path]:
    """Split a PDF into individual single-page PDFs."""
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    doc = fitz.open(pdf_path)
    paths: list[Path] = []

    for i in range(len(doc)):
        single = fitz.open()
        single.insert_pdf(doc, from_page=i, to_page=i)
        out = output_dir / f"page_{i + 1:03d}.pdf"
        single.save(out)
        single.close()
        paths.append(out)

    doc.close()
    return paths


def split_pdf_zip(pdf_path: str | Path) -> io.BytesIO:
    """Return a ZIP of single-page PDFs."""
    tmp_dir = Path(pdf_path).parent / "_tmp_split"
    pages = split_pdf(pdf_path, tmp_dir)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in pages:
            zf.write(p, p.name)
            p.unlink(missing_ok=True)
    tmp_dir.rmdir()
    buf.seek(0)
    return buf


def pdf_to_docx(pdf_path: str | Path, output_path: str | Path) -> Path:
    """Convert PDF to Word document."""
    from pdf2docx import Converter

    output_path = Path(output_path)
    cv = Converter(str(pdf_path))
    cv.convert(str(output_path))
    cv.close()
    return output_path


def compress_pdf(pdf_path: str | Path, output_path: str | Path) -> Path:
    """Re-save PDF with compression."""
    doc = fitz.open(pdf_path)
    doc.save(output_path, garbage=4, deflate=True, clean=True)
    doc.close()
    return Path(output_path)


def delete_pdf_pages(
    pdf_path: str | Path,
    pages_to_delete: list[int],
    output_path: str | Path,
) -> Path:
    """Remove 1-based page numbers and save a new PDF."""
    output_path = Path(output_path)
    to_remove = {int(p) - 1 for p in pages_to_delete if int(p) > 0}
    doc = fitz.open(pdf_path)
    for page_idx in sorted(to_remove, reverse=True):
        if 0 <= page_idx < len(doc):
            doc.delete_page(page_idx)
    if len(doc) == 0:
        doc.close()
        raise ValueError("Cannot delete all pages. Keep at least one page.")
    doc.save(output_path)
    doc.close()
    return output_path
