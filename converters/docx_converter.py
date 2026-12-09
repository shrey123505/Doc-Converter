import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def word_to_pdf(docx_path: str | Path, output_path: str | Path) -> Path:
    """Convert Word DOC/DOCX to PDF."""
    docx_path = Path(docx_path).resolve()
    output_path = Path(output_path).resolve()

    if sys.platform == "win32":
        try:
            return _word_to_pdf_windows(docx_path, output_path)
        except Exception:
            pass

    return _word_to_pdf_libreoffice(docx_path, output_path)


def _word_to_pdf_libreoffice(docx_path: Path, output_path: Path) -> Path:
    soffice = shutil.which("soffice") or shutil.which("libreoffice")
    if not soffice:
        raise RuntimeError(
            "LibreOffice is required for Word to PDF. "
            "Install from https://www.libreoffice.org/ "
            "or use Windows with Microsoft Word installed."
        )

    out_dir = output_path.parent
    out_dir.mkdir(parents=True, exist_ok=True)
    profile_dir = Path(tempfile.mkdtemp(prefix="lo_word_profile_"))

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
                str(docx_path),
            ],
            check=True,
            capture_output=True,
            timeout=90,
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError("Word to PDF conversion timed out.") from exc
    finally:
        shutil.rmtree(profile_dir, ignore_errors=True)

    generated = out_dir / (docx_path.stem + ".pdf")
    if generated != output_path and generated.exists():
        generated.rename(output_path)

    if not output_path.exists():
        raise RuntimeError("Word to PDF conversion failed.")

    return output_path


def _word_to_pdf_windows(docx_path: Path, output_path: Path) -> Path:
    import comtypes.client

    word = comtypes.client.CreateObject("Word.Application")
    word.Visible = False
    try:
        doc = word.Documents.Open(str(docx_path))
        doc.SaveAs(str(output_path), FileFormat=17)  # wdFormatPDF = 17
        doc.Close()
    finally:
        word.Quit()

    return output_path
