import re
from pathlib import Path

import fitz


EMAIL_PATTERN = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
PHONE_PATTERN = re.compile(r"(?<!\d)(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}(?!\d)")
CARD_PATTERN = re.compile(r"(?<!\d)(?:\d[ -]?){13,16}(?!\d)")


def _parse_hex_color(hex_color: str) -> tuple[float, float, float]:
    raw = str(hex_color or "#888888").strip().lstrip("#")
    if len(raw) != 6:
        return (0.53, 0.53, 0.53)
    try:
        return (
            int(raw[0:2], 16) / 255.0,
            int(raw[2:4], 16) / 255.0,
            int(raw[4:6], 16) / 255.0,
        )
    except ValueError:
        return (0.53, 0.53, 0.53)


def remove_regions(
    pdf_path: str | Path,
    output_path: str | Path,
    regions: list[dict],
) -> Path:
    """
    Permanently redact specified regions using PyMuPDF redaction annotations.

    Each region: {"page": 1, "x": 0, "y": 0, "w": 100, "h": 50}
    Coordinates are in PDF points from top-left.
    """
    doc = fitz.open(pdf_path)

    try:
        regions_by_page: dict[int, list[fitz.Rect]] = {}
        for item in regions or []:
            page_num = int(item.get("page", 1)) - 1
            if page_num < 0 or page_num >= len(doc):
                continue

            x = float(item.get("x", 0))
            y = float(item.get("y", 0))
            w = float(item.get("w", 0))
            h = float(item.get("h", 0))
            if w <= 0 or h <= 0:
                continue

            regions_by_page.setdefault(page_num, []).append(fitz.Rect(x, y, x + w, y + h))

        for page_num, rects in regions_by_page.items():
            page = doc[page_num]
            for rect in rects:
                page.add_redact_annot(rect, fill=(1, 1, 1))
            page.apply_redactions()

        doc.save(output_path, garbage=4, deflate=True)
    finally:
        doc.close()

    return Path(output_path)


def add_text_watermark(
    pdf_path: str | Path,
    output_path: str | Path,
    text: str,
    opacity: float = 0.25,
    angle: float = 45.0,
    font_size: float = 48.0,
    color: str = "#888888",
) -> Path:
    """Apply a centered, rotated, translucent text watermark across all PDF pages."""
    watermark_text = str(text or "").strip()
    if not watermark_text:
        raise ValueError("Watermark text is required.")

    clamped_opacity = max(0.05, min(1.0, float(opacity)))
    clamped_size = max(8.0, min(144.0, float(font_size)))
    rot_angle = float(angle) % 360.0
    rgb = _parse_hex_color(color)

    doc = fitz.open(pdf_path)
    try:
        for page in doc:
            rect = page.rect
            center = fitz.Point(rect.width / 2.0, rect.height / 2.0)

            # Scale font down gracefully if watermark exceeds page diagonal
            max_span = max(72.0, (rect.width**2 + rect.height**2) ** 0.5 * 0.8)
            size = clamped_size
            text_w = fitz.get_text_length(watermark_text, fontname="hebo", fontsize=size)
            while text_w > max_span and size > 10.0:
                size -= 2.0
                text_w = fitz.get_text_length(watermark_text, fontname="hebo", fontsize=size)

            origin = fitz.Point(center.x - text_w / 2.0, center.y + size * 0.35)
            matrix = fitz.Matrix(rot_angle)

            page.insert_text(
                origin,
                watermark_text,
                fontsize=size,
                fontname="hebo",
                color=rgb,
                fill_opacity=clamped_opacity,
                morph=(center, matrix),
                overlay=True,
            )

        doc.save(output_path, garbage=4, deflate=True)
    finally:
        doc.close()

    return Path(output_path)


def redact_patterns(
    pdf_path: str | Path,
    output_path: str | Path,
    *,
    redact_emails: bool = True,
    redact_phones: bool = True,
    redact_cards: bool = True,
    custom_terms: list[str] | None = None,
) -> dict:
    """Scan a PDF for PII patterns and custom terms and permanently redact them."""
    terms = [str(t).strip() for t in (custom_terms or []) if str(t).strip()]
    if not (redact_emails or redact_phones or redact_cards or terms):
        raise ValueError("Enable at least one PII pattern or provide custom terms to redact.")

    doc = fitz.open(pdf_path)
    redactions_applied = 0
    pages_redacted: set[int] = set()

    try:
        for page_index, page in enumerate(doc):
            page_text = page.get_text("text") or ""
            targets: set[str] = set()

            if redact_emails:
                targets.update(EMAIL_PATTERN.findall(page_text))
            if redact_phones:
                for match in PHONE_PATTERN.findall(page_text):
                    digits = re.sub(r"\D", "", match)
                    if 10 <= len(digits) <= 15:
                        targets.add(match.strip())
            if redact_cards:
                for match in CARD_PATTERN.findall(page_text):
                    digits = re.sub(r"\D", "", match)
                    if 13 <= len(digits) <= 16:
                        targets.add(match.strip())

            for term in terms:
                targets.add(term)

            page_rects: list[fitz.Rect] = []
            for target in targets:
                if not target:
                    continue
                found = page.search_for(target, flags=fitz.TEXT_DEHYPHENATE)
                for r in found:
                    page_rects.append(fitz.Rect(r))

            if not page_rects:
                continue

            for rect in page_rects:
                padded = fitz.Rect(
                    max(page.rect.x0, rect.x0 - 1.0),
                    max(page.rect.y0, rect.y0 - 1.0),
                    min(page.rect.x1, rect.x1 + 1.0),
                    min(page.rect.y1, rect.y1 + 1.0),
                )
                page.add_redact_annot(padded, fill=(0, 0, 0))
                redactions_applied += 1

            page.apply_redactions()
            pages_redacted.add(page_index + 1)

        doc.save(output_path, garbage=4, deflate=True)
    finally:
        doc.close()

    return {
        "redactions_applied": redactions_applied,
        "pages_redacted": len(pages_redacted),
        "changed_pages": sorted(pages_redacted),
    }
