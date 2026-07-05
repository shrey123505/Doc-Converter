import io
import re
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


def replace_all_text(
    pdf_path: str | Path,
    find_text: str,
    replace_text: str,
    *,
    case_sensitive: bool = False,
    whole_word: bool = False,
) -> dict:
    """Replace every matching occurrence in a PDF, saving back to the same path."""
    pdf_path = Path(pdf_path)
    find_text = str(find_text or "")
    replace_text = str(replace_text or "")
    if not find_text.strip():
        raise ValueError("Find text is required")

    doc = fitz.open(pdf_path)
    matches_replaced = 0
    changed_pages: set[int] = set()

    for page_index, page in enumerate(doc):
        matches = _filtered_search_matches(
            page,
            find_text,
            case_sensitive=case_sensitive,
            whole_word=whole_word,
        )
        if not matches:
            continue

        insertions = []
        for rect in matches:
            padded = _pad_rect(rect, page.rect)
            font_size = _fit_font_size(page, rect, replace_text)
            insertions.append((padded, font_size))
            page.add_redact_annot(padded, fill=(1, 1, 1))

        page.apply_redactions()

        for rect, font_size in insertions:
            target = fitz.Rect(rect.x0, rect.y0, min(page.rect.x1, rect.x1 + 6), rect.y1 + 2)
            page.insert_textbox(
                target,
                replace_text,
                fontsize=font_size,
                fontname="helv",
                color=(0, 0, 0),
                align=fitz.TEXT_ALIGN_LEFT,
            )
            matches_replaced += 1
            changed_pages.add(page_index + 1)

    temp_path = pdf_path.with_name(f"{pdf_path.stem}_replace_all_tmp.pdf")
    doc.save(temp_path, garbage=4, deflate=True)
    doc.close()
    temp_path.replace(pdf_path)

    return {
        "matches_replaced": matches_replaced,
        "pages_changed": len(changed_pages),
        "changed_pages": sorted(changed_pages),
    }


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


def _filtered_search_matches(
    page,
    find_text: str,
    *,
    case_sensitive: bool,
    whole_word: bool,
) -> list[fitz.Rect]:
    if whole_word and not re.search(r"\s", find_text):
        needle = find_text if case_sensitive else find_text.lower()
        rects = []
        for word in page.get_text("words"):
            word_text = word[4]
            candidate = word_text if case_sensitive else word_text.lower()
            if candidate == needle:
                rects.append(fitz.Rect(word[:4]))
        return rects

    flags = fitz.TEXT_DEHYPHENATE | fitz.TEXT_PRESERVE_WHITESPACE
    rects = page.search_for(find_text, flags=flags)
    if not rects:
        return []

    if not case_sensitive and not whole_word:
        return [fitz.Rect(rect) for rect in rects]

    re_flags = 0 if case_sensitive else re.IGNORECASE
    escaped = re.escape(find_text)
    pattern = rf"(?<!\w){escaped}(?!\w)" if whole_word else escaped
    regex = re.compile(pattern, re_flags)

    filtered = []
    for rect in rects:
        clipped = page.get_text("text", clip=fitz.Rect(rect)).strip()
        if regex.search(clipped):
            filtered.append(fitz.Rect(rect))
    return filtered


def _pad_rect(rect: fitz.Rect, page_rect: fitz.Rect, pad: float = 1.5) -> fitz.Rect:
    return fitz.Rect(
        max(page_rect.x0, rect.x0 - pad),
        max(page_rect.y0, rect.y0 - pad),
        min(page_rect.x1, rect.x1 + pad),
        min(page_rect.y1, rect.y1 + pad),
    )


def _fit_font_size(page, rect: fitz.Rect, text: str) -> float:
    if not text.strip():
        return 1

    size = _font_size_near_rect(page, rect) or max(6, min(12, rect.height * 0.72))
    max_width = max(8, rect.width + 6)
    while size > 4:
        if fitz.get_text_length(text, fontname="helv", fontsize=size) <= max_width:
            return round(size, 1)
        size -= 0.5
    return 4


def _font_size_near_rect(page, rect: fitz.Rect) -> float | None:
    text_dict = page.get_text("dict", clip=_pad_rect(rect, page.rect, 3))
    sizes = []
    for block in text_dict.get("blocks", []):
        if block.get("type") != 0:
            continue
        for line in block.get("lines", []):
            for span in line.get("spans", []):
                if span.get("text", "").strip():
                    sizes.append(float(span.get("size", 0)))
    return max(sizes) if sizes else None


def _parse_color(hex_color: str) -> tuple[float, float, float]:
    hex_color = hex_color.lstrip("#")
    if len(hex_color) != 6:
        return (0, 0, 0)
    r = int(hex_color[0:2], 16) / 255
    g = int(hex_color[2:4], 16) / 255
    b = int(hex_color[4:6], 16) / 255
    return (r, g, b)
