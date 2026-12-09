import io
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageOps
from pptx import Presentation
from pptx.util import Inches

from converters.pdf_converter import pdf_to_images


def _add_fitted_picture(slide, img_path: str | Path, slide_w: int, slide_h: int) -> None:
    """Insert an image into a slide centered and aspect-fit within slide bounds."""
    with Image.open(img_path) as raw_img:
        img = ImageOps.exif_transpose(raw_img)
        img_w, img_h = img.size
        if img_w <= 0 or img_h <= 0:
            raise ValueError("Invalid image dimensions")

        scale = min(slide_w / img_w, slide_h / img_h)
        pic_w = min(slide_w, max(1, int(img_w * scale)))
        pic_h = min(slide_h, max(1, int(img_h * scale)))
        left = max(0, (slide_w - pic_w) // 2)
        top = max(0, (slide_h - pic_h) // 2)

        # Normalize to PNG/JPEG in memory so WEBP, RGBA, or palette modes never fail in python-pptx
        buf = io.BytesIO()
        src_format = (raw_img.format or "").upper()
        has_alpha = img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info)

        if has_alpha:
            converted = img.convert("RGBA") if img.mode != "RGBA" else img
            converted.save(buf, format="PNG")
        elif src_format == "JPEG" and img.mode == "RGB":
            img.save(buf, format="JPEG", quality=92)
        else:
            converted = img.convert("RGB") if img.mode != "RGB" else img
            converted.save(buf, format="PNG")

        buf.seek(0)
        slide.shapes.add_picture(buf, left, top, width=pic_w, height=pic_h)


def pdf_to_ppt(pdf_path: str | Path, output_path: str | Path, dpi: int = 150) -> Path:
    """Convert PDF to PowerPoint (each page becomes an aspect-fitted slide)."""
    output_path = Path(output_path)
    tmp_dir = Path(tempfile.mkdtemp(prefix="pdf_to_ppt_"))
    try:
        images = pdf_to_images(pdf_path, tmp_dir, dpi=dpi)
        prs = Presentation()
        prs.slide_width = Inches(13.333)
        prs.slide_height = Inches(7.5)
        blank_layout = prs.slide_layouts[6]

        for img_path in images:
            slide = prs.slides.add_slide(blank_layout)
            _add_fitted_picture(slide, img_path, int(prs.slide_width), int(prs.slide_height))

        prs.save(output_path)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)

    return output_path


def ppt_to_pdf(ppt_path: str | Path, output_path: str | Path) -> Path:
    """Convert PowerPoint to PDF using LibreOffice or Windows COM."""
    ppt_path = Path(ppt_path).resolve()
    output_path = Path(output_path).resolve()

    if sys.platform == "win32":
        return _ppt_to_pdf_windows(ppt_path, output_path)
    return _ppt_to_pdf_libreoffice(ppt_path, output_path)


def _ppt_to_pdf_libreoffice(ppt_path: Path, output_path: Path) -> Path:
    soffice = shutil.which("soffice") or shutil.which("libreoffice")
    if not soffice:
        raise RuntimeError(
            "LibreOffice is required for PPT to PDF. "
            "Install from https://www.libreoffice.org/ or use Windows with PowerPoint."
        )

    out_dir = output_path.parent
    out_dir.mkdir(parents=True, exist_ok=True)
    profile_dir = Path(tempfile.mkdtemp(prefix="lo_ppt_profile_"))

    try:
        subprocess.run(
            [
                soffice,
                f"-env:UserInstallation={profile_dir.as_uri()}",
                "--headless",
                "--convert-to",
                "pdf",
                "--outdir",
                str(out_dir),
                str(ppt_path),
            ],
            check=True,
            capture_output=True,
            timeout=90,
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError("PowerPoint to PDF conversion timed out.") from exc
    finally:
        shutil.rmtree(profile_dir, ignore_errors=True)

    generated = out_dir / (ppt_path.stem + ".pdf")
    if generated != output_path and generated.exists():
        generated.rename(output_path)

    if not output_path.exists():
        raise RuntimeError("PDF conversion failed. Check that LibreOffice is installed correctly.")

    return output_path


def _ppt_to_pdf_windows(ppt_path: Path, output_path: Path) -> Path:
    try:
        import comtypes.client
    except ImportError:
        return _ppt_to_pdf_libreoffice(ppt_path, output_path)

    powerpoint = comtypes.client.CreateObject("Powerpoint.Application")
    powerpoint.Visible = 1
    try:
        deck = powerpoint.Presentations.Open(str(ppt_path), WithWindow=False)
        deck.SaveAs(str(output_path), 32)  # ppSaveAsPDF = 32
        deck.Close()
    finally:
        powerpoint.Quit()

    return output_path


def images_to_ppt(image_paths: list[str | Path], output_path: str | Path) -> Path:
    """Create a PowerPoint from images with aspect-preserving centered fit."""
    output_path = Path(output_path)
    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)
    blank_layout = prs.slide_layouts[6]

    for img_path in image_paths:
        slide = prs.slides.add_slide(blank_layout)
        _add_fitted_picture(slide, img_path, int(prs.slide_width), int(prs.slide_height))

    prs.save(output_path)
    return output_path
