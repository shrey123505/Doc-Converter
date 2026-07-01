import io
from pathlib import Path

import fitz


def extract_text_spans(pdf_path: str | Path) -> list[dict]:
    """Extract text spans with bounding boxes for click-to-edit."""
    doc = fitz.open(pdf_path)
    pages = []

    for i, page in enumerate(doc):
        page_info = {
            "page": i + 1,
            "width": page.rect.width,
            "height": page.rect.height,
            "spans": [],
        }
        blocks = page.get_text("dict")["blocks"]
        for block in blocks:
            if block.get("type") != 0:
                continue
            for line in block.get("lines", []):
                for span in line.get("spans", []):
                    text = span.get("text", "").strip()
                    if not text:
                        continue
                    page_info["spans"].append({
                        "text": span["text"],
                        "bbox": list(span["bbox"]),
                        "size": round(span.get("size", 12), 1),
                    })
        pages.append(page_info)

    doc.close()
    return pages


def extract_text(pdf_path: str | Path) -> list[dict]:
    """Plain text per page (legacy helper)."""
    spans_data = extract_text_spans(pdf_path)
    return [
        {"page": p["page"], "text": " ".join(s["text"] for s in p["spans"]).strip()}
        for p in spans_data
    ]


def apply_text_edits(
    pdf_path: str | Path,
    output_path: str | Path,
    edits: list[dict],
) -> Path:
    """
    Replace selected text by covering the old bbox and writing new text.

    Each edit: {"page": 1, "bbox": [x0,y0,x1,y1], "new_text": "...", "size": 12}
    """
    doc = fitz.open(pdf_path)

    for edit in edits:
        page_num = int(edit.get("page", 1)) - 1
        if page_num < 0 or page_num >= len(doc):
            continue

        new_text = edit.get("new_text", "")
        if new_text is None:
            continue

        page = doc[page_num]
        bbox = edit.get("bbox")
        if not bbox or len(bbox) < 4:
            continue

        rect = fitz.Rect(bbox)
        pad = 2
        cover = fitz.Rect(rect.x0 - pad, rect.y0 - pad, rect.x1 + pad, rect.y1 + pad)
        page.draw_rect(cover, color=(1, 1, 1), fill=(1, 1, 1), overlay=True)

        if str(new_text).strip():
            size = float(edit.get("size", 12))
            page.insert_text((rect.x0, rect.y1 - 2), str(new_text), fontsize=size, color=(0, 0, 0))

    doc.save(output_path)
    doc.close()
    return Path(output_path)


def add_text_overlay(
    pdf_path: str | Path,
    output_path: str | Path,
    overlays: list[dict],
) -> Path:
    doc = fitz.open(pdf_path)

    for item in overlays:
        page_num = int(item.get("page", 1)) - 1
        if page_num < 0 or page_num >= len(doc):
            continue

        page = doc[page_num]
        text = item.get("text", "")
        if not text:
            continue

        x = float(item.get("x", 72))
        y = float(item.get("y", 72))
        size = float(item.get("size", 12))
        color = _parse_color(item.get("color", "#000000"))
        page.insert_text((x, y), text, fontsize=size, color=color)

    doc.save(output_path)
    doc.close()
    return Path(output_path)


def get_page_preview(pdf_path: str | Path, page_num: int = 0, dpi: int = 120) -> io.BytesIO:
    doc = fitz.open(pdf_path)
    page = doc[min(page_num, len(doc) - 1)]
    zoom = dpi / 72
    pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
    buf = io.BytesIO(pix.tobytes("png"))
    doc.close()
    buf.seek(0)
    return buf


def get_page_count(pdf_path: str | Path) -> int:
    doc = fitz.open(pdf_path)
    count = len(doc)
    doc.close()
    return count


def get_page_dimensions(pdf_path: str | Path, page_num: int = 0) -> dict:
    doc = fitz.open(pdf_path)
    page = doc[min(page_num, len(doc) - 1)]
    dims = {"width": page.rect.width, "height": page.rect.height}
    doc.close()
    return dims


def _parse_color(hex_color: str) -> tuple[float, float, float]:
    hex_color = hex_color.lstrip("#")
    if len(hex_color) != 6:
        return (0, 0, 0)
    r = int(hex_color[0:2], 16) / 255
    g = int(hex_color[2:4], 16) / 255
    b = int(hex_color[4:6], 16) / 255
    return (r, g, b)
