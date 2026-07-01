import io
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from pptx import Presentation
from pptx.util import Inches

from converters.pdf_converter import pdf_to_images


def pdf_to_ppt(pdf_path: str | Path, output_path: str | Path, dpi: int = 150) -> Path:
    """Convert PDF to PowerPoint (each page becomes a slide with page image)."""
    output_path = Path(output_path)
    tmp_dir = Path(tempfile.mkdtemp())
    try:
        images = pdf_to_images(pdf_path, tmp_dir, dpi=dpi)
        prs = Presentation()
        prs.slide_width = Inches(13.333)
        prs.slide_height = Inches(7.5)
        blank_layout = prs.slide_layouts[6]

        for img_path in images:
            slide = prs.slides.add_slide(blank_layout)
            slide.shapes.add_picture(str(img_path), 0, 0, width=prs.slide_width)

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

    subprocess.run(
        [soffice, "--headless", "--convert-to", "pdf", "--outdir", str(out_dir), str(ppt_path)],
        check=True,
        capture_output=True,
    )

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
    """Create a PowerPoint from images."""
    output_path = Path(output_path)
    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)
    blank_layout = prs.slide_layouts[6]

    for img_path in image_paths:
        slide = prs.slides.add_slide(blank_layout)
        slide.shapes.add_picture(str(img_path), 0, 0, width=prs.slide_width)

    prs.save(output_path)
    return output_path
