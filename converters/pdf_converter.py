import io
import re
import shutil
import tempfile
import zipfile
from pathlib import Path

import fitz
from PIL import Image


def images_to_pdf(image_paths: list[str | Path], output_path: str | Path) -> Path:
    """Combine one or more images into a single PDF."""
    output_path = Path(output_path)
    doc = fitz.open()

    try:
        for path in image_paths:
            with Image.open(path) as img:
                if img.mode in ("RGBA", "LA", "P"):
                    img = img.convert("RGB")
                elif img.mode != "RGB":
                    img = img.convert("RGB")
                buf = io.BytesIO()
                img.save(buf, format="JPEG", quality=95)
                buf.seek(0)

            img_doc = fitz.open(stream=buf.read(), filetype="jpeg")
            try:
                pdf_bytes = img_doc.convert_to_pdf()
            finally:
                img_doc.close()

            page_doc = fitz.open("pdf", pdf_bytes)
            try:
                doc.insert_pdf(page_doc)
            finally:
                page_doc.close()

        doc.save(output_path)
    finally:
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

    try:
        for i, page in enumerate(doc):
            pix = page.get_pixmap(matrix=matrix, alpha=False)
            out = output_dir / f"page_{i + 1:03d}.png"
            pix.save(str(out))
            paths.append(out)
    finally:
        doc.close()
    return paths


def pdf_to_images_zip(pdf_path: str | Path, dpi: int = 150) -> io.BytesIO:
    """Return a ZIP archive containing all PDF pages as PNG images."""
    tmp_dir = Path(tempfile.mkdtemp(prefix="pdf_imgs_", dir=Path(pdf_path).parent))
    try:
        images = pdf_to_images(pdf_path, tmp_dir, dpi)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            for img_path in images:
                zf.write(img_path, img_path.name)
        buf.seek(0)
        return buf
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def merge_pdfs(pdf_paths: list[str | Path], output_path: str | Path) -> Path:
    """Merge multiple PDFs into one."""
    output_path = Path(output_path)
    result = fitz.open()
    try:
        for path in pdf_paths:
            src = fitz.open(path)
            try:
                result.insert_pdf(src)
            finally:
                src.close()
        result.save(output_path)
    finally:
        result.close()
    return output_path


def parse_page_ranges(range_str: str, total_pages: int) -> list[int]:
    """Parse a 1-based page range specification like '1-3, 5, 7-9' into ordered page numbers."""
    raw = str(range_str or "").strip()
    if not raw:
        raise ValueError("Page range cannot be empty.")
    if total_pages < 1:
        raise ValueError("PDF has no pages.")

    pages: list[int] = []
    seen: set[int] = set()

    for token in raw.split(","):
        part = token.strip()
        if not part:
            continue
        if "-" in part:
            match = re.fullmatch(r"(\d+)\s*-\s*(\d+)", part)
            if not match:
                raise ValueError(f"Invalid page range segment: '{part}'")
            start, end = int(match.group(1)), int(match.group(2))
            if start < 1 or end < 1 or start > total_pages or end > total_pages or start > end:
                raise ValueError(f"Page range '{part}' is out of bounds (1-{total_pages}).")
            for p in range(start, end + 1):
                if p not in seen:
                    seen.add(p)
                    pages.append(p)
        else:
            if not part.isdigit():
                raise ValueError(f"Invalid page number: '{part}'")
            p = int(part)
            if p < 1 or p > total_pages:
                raise ValueError(f"Page {p} is out of bounds (1-{total_pages}).")
            if p not in seen:
                seen.add(p)
                pages.append(p)

    if not pages:
        raise ValueError("No valid pages specified.")
    return pages


def split_pdf(pdf_path: str | Path, output_dir: str | Path, page_numbers: list[int] | None = None) -> list[Path]:
    """Split a PDF into individual single-page PDFs (optionally filtered to 1-based page_numbers)."""
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    doc = fitz.open(pdf_path)
    paths: list[Path] = []

    try:
        indices = [p - 1 for p in page_numbers] if page_numbers is not None else list(range(len(doc)))
        for idx in indices:
            if idx < 0 or idx >= len(doc):
                continue
            single = fitz.open()
            try:
                single.insert_pdf(doc, from_page=idx, to_page=idx)
                out = output_dir / f"page_{idx + 1:03d}.pdf"
                single.save(out)
                paths.append(out)
            finally:
                single.close()
    finally:
        doc.close()

    return paths


def split_pdf_zip(pdf_path: str | Path, page_range: str | None = None) -> io.BytesIO:
    """Return a ZIP of single-page PDFs (all pages or matching page_range)."""
    tmp_dir = Path(tempfile.mkdtemp(prefix="pdf_split_", dir=Path(pdf_path).parent))
    try:
        page_numbers = None
        if page_range and page_range.strip():
            doc = fitz.open(pdf_path)
            try:
                total = len(doc)
            finally:
                doc.close()
            page_numbers = parse_page_ranges(page_range, total)

        pages = split_pdf(pdf_path, tmp_dir, page_numbers=page_numbers)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            for p in pages:
                zf.write(p, p.name)
        buf.seek(0)
        return buf
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def extract_page_range_pdf(
    pdf_path: str | Path,
    page_range: str,
    output_path: str | Path,
) -> Path:
    """Extract specified 1-based page range into a single PDF."""
    output_path = Path(output_path)
    doc = fitz.open(pdf_path)
    result = fitz.open()
    try:
        pages = parse_page_ranges(page_range, len(doc))
        for p in pages:
            result.insert_pdf(doc, from_page=p - 1, to_page=p - 1)
        result.save(output_path, garbage=4, deflate=True)
    finally:
        result.close()
        doc.close()
    return output_path


def pdf_to_docx(pdf_path: str | Path, output_path: str | Path) -> Path:
    """Convert PDF to Word document."""
    from pdf2docx import Converter

    output_path = Path(output_path)
    cv = Converter(str(pdf_path))
    try:
        cv.convert(str(output_path))
    finally:
        cv.close()
    return output_path


def _recompress_embedded_images(doc, max_dim: int, jpeg_quality: int) -> None:
    """Downsample and recompress large embedded raster images to reduce PDF size."""
    processed_xrefs: set[int] = set()
    for page in doc:
        for img_info in page.get_images(full=True):
            xref = img_info[0]
            if xref in processed_xrefs:
                continue
            processed_xrefs.add(xref)
            try:
                base = doc.extract_image(xref)
                if not base or base.get("smask", 0):
                    continue
                raw_bytes = base.get("image")
                if not raw_bytes or len(raw_bytes) < 4096:
                    continue
                with Image.open(io.BytesIO(raw_bytes)) as pil_img:
                    if pil_img.mode in ("RGBA", "LA", "P"):
                        continue
                    rgb = pil_img.convert("RGB") if pil_img.mode != "RGB" else pil_img
                    if max(rgb.size) > max_dim:
                        rgb.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
                    out_buf = io.BytesIO()
                    rgb.save(out_buf, format="JPEG", quality=jpeg_quality, optimize=True)
                    new_bytes = out_buf.getvalue()
                    if len(new_bytes) < len(raw_bytes) * 0.92:
                        page.replace_image(xref, stream=new_bytes)
            except Exception:
                continue


def compress_pdf(
    pdf_path: str | Path,
    output_path: str | Path,
    preset: str = "balanced",
) -> Path:
    """Re-save PDF with compression according to preset ('high_quality', 'balanced', 'maximum')."""
    pdf_path = Path(pdf_path)
    output_path = Path(output_path)
    preset = (preset or "balanced").strip().lower()
    if preset not in ("high_quality", "balanced", "maximum"):
        preset = "balanced"

    # Candidate 1: lossless structural optimization
    lossless_path = output_path.with_name(f"{output_path.stem}_lossless.pdf")
    doc = fitz.open(pdf_path)
    try:
        doc.save(lossless_path, garbage=4, deflate=True, clean=True)
    finally:
        doc.close()

    if preset == "high_quality":
        lossless_path.replace(output_path)
        return output_path

    # Candidate 2: image recompression + structural optimization
    recomp_path = output_path.with_name(f"{output_path.stem}_recomp.pdf")
    doc2 = fitz.open(pdf_path)
    try:
        if preset == "maximum":
            _recompress_embedded_images(doc2, max_dim=1100, jpeg_quality=55)
        else:
            _recompress_embedded_images(doc2, max_dim=1600, jpeg_quality=75)
        doc2.save(recomp_path, garbage=4, deflate=True, clean=True)
    finally:
        doc2.close()

    # Keep whichever candidate is smaller so we never inflate the PDF
    if recomp_path.stat().st_size <= lossless_path.stat().st_size:
        lossless_path.unlink(missing_ok=True)
        recomp_path.replace(output_path)
    else:
        recomp_path.unlink(missing_ok=True)
        lossless_path.replace(output_path)

    return output_path


def delete_pdf_pages(
    pdf_path: str | Path,
    pages_to_delete: list[int],
    output_path: str | Path,
) -> Path:
    """Remove 1-based page numbers and save a new PDF."""
    output_path = Path(output_path)
    to_remove = {int(p) - 1 for p in pages_to_delete if int(p) > 0}
    doc = fitz.open(pdf_path)
    try:
        for page_idx in sorted(to_remove, reverse=True):
            if 0 <= page_idx < len(doc):
                doc.delete_page(page_idx)
        if len(doc) == 0:
            raise ValueError("Cannot delete all pages. Keep at least one page.")
        doc.save(output_path, garbage=4, deflate=True)
    finally:
        doc.close()
    return output_path


def organize_pdf(
    pdf_path: str | Path,
    output_path: str | Path,
    page_order: list[int],
    rotations: dict | None = None,
) -> Path:
    """Build a new PDF with pages in the specified 1-based order and per-page clockwise rotations."""
    output_path = Path(output_path)
    if not page_order:
        raise ValueError("Keep at least one page.")

    rot_map: dict[int, int] = {}
    for k, v in (rotations or {}).items():
        try:
            page_num = int(k)
            deg = int(v) % 360
            if deg in (0, 90, 180, 270):
                rot_map[page_num] = deg
        except (TypeError, ValueError):
            continue

    src = fitz.open(pdf_path)
    out = fitz.open()
    try:
        total = len(src)
        for p in page_order:
            page_num = int(p)
            if page_num < 1 or page_num > total:
                raise ValueError(f"Page {page_num} is out of bounds.")
            out.insert_pdf(src, from_page=page_num - 1, to_page=page_num - 1)
            extra_rot = rot_map.get(page_num, 0)
            if extra_rot:
                new_page = out[-1]
                new_page.set_rotation((new_page.rotation + extra_rot) % 360)

        if len(out) == 0:
            raise ValueError("Keep at least one page.")
        out.save(output_path, garbage=4, deflate=True)
    finally:
        out.close()
        src.close()

    return output_path


def protect_pdf(
    pdf_path: str | Path,
    output_path: str | Path,
    user_password: str,
    owner_password: str | None = None,
) -> Path:
    """Encrypt a PDF with AES-256 using the given password."""
    password = str(user_password or "")
    if not password:
        raise ValueError("Password is required to protect a PDF.")

    output_path = Path(output_path)
    doc = fitz.open(pdf_path)
    try:
        if doc.needs_pass:
            raise ValueError("This PDF is already password-protected. Unlock it first.")
        perms = (
            fitz.PDF_PERM_ACCESSIBILITY
            | fitz.PDF_PERM_PRINT
            | fitz.PDF_PERM_COPY
            | fitz.PDF_PERM_ANNOTATE
        )
        doc.save(
            output_path,
            encryption=fitz.PDF_ENCRYPT_AES_256,
            user_pw=password,
            owner_pw=owner_password or password,
            permissions=perms,
            garbage=4,
            deflate=True,
        )
    finally:
        doc.close()
    return output_path


def unlock_pdf(
    pdf_path: str | Path,
    output_path: str | Path,
    password: str,
) -> Path:
    """Decrypt a password-protected PDF using the provided password."""
    pw = str(password or "")
    output_path = Path(output_path)
    doc = fitz.open(pdf_path)
    try:
        if doc.needs_pass:
            if not pw or not doc.authenticate(pw):
                raise ValueError("Incorrect password for this PDF.")
        doc.save(
            output_path,
            encryption=fitz.PDF_ENCRYPT_NONE,
            garbage=4,
            deflate=True,
        )
    finally:
        doc.close()
    return output_path
