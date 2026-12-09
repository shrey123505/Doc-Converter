import io
import re
from pathlib import Path

import fitz


def _int_to_hex_color(color_value) -> str:
    if isinstance(color_value, str) and color_value.startswith("#"):
        return color_value
    try:
        val = int(color_value) & 0xFFFFFF
    except (TypeError, ValueError):
        return "#000000"
    r = (val >> 16) & 0xFF
    g = (val >> 8) & 0xFF
    b = val & 0xFF
    return f"#{r:02x}{g:02x}{b:02x}"


def _resolve_fontname(flags: int = 0, font_hint: str = "") -> str:
    hint = str(font_hint or "").lower()
    is_bold = bool(flags & 16) or ("bold" in hint) or ("black" in hint) or ("heavy" in hint)
    is_italic = bool(flags & 2) or ("italic" in hint) or ("oblique" in hint)
    if is_bold and is_italic:
        return "hebi"
    if is_bold:
        return "hebo"
    if is_italic:
        return "heit"
    return "helv"


def extract_text_spans(pdf_path: str | Path) -> list[dict]:
    """Extract text spans with bounding boxes, font flags, and RGB hex colors."""
    doc = fitz.open(pdf_path)
    pages = []

    try:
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
                            "size": round(float(span.get("size", 12)), 1),
                            "flags": int(span.get("flags", 0)),
                            "font": str(span.get("font", "")),
                            "color": _int_to_hex_color(span.get("color", 0)),
                        })
            pages.append(page_info)
    finally:
        doc.close()

    return pages


def extract_text(pdf_path: str | Path) -> list[dict]:
    """Plain text per page (legacy helper)."""
    spans_data = extract_text_spans(pdf_path)
    return [
        {"page": p["page"], "text": " ".join(s["text"] for s in p["spans"]).strip()}
        for p in spans_data
    ]


def _style_near_rect(page, rect: fitz.Rect) -> dict:
    """Inspect existing span style/color inside or near a rect before redacting."""
    text_dict = page.get_text("dict", clip=_pad_rect(rect, page.rect, 2.5))
    best_span = None
    best_size = 0.0
    for block in text_dict.get("blocks", []):
        if block.get("type") != 0:
            continue
        for line in block.get("lines", []):
            for span in line.get("spans", []):
                if span.get("text", "").strip():
                    sz = float(span.get("size", 0))
                    if sz >= best_size:
                        best_size = sz
                        best_span = span

    if not best_span:
        return {"size": max(6.0, min(14.0, rect.height * 0.75)), "flags": 0, "font": "", "color": "#000000"}

    return {
        "size": float(best_span.get("size", 12.0)),
        "flags": int(best_span.get("flags", 0)),
        "font": str(best_span.get("font", "")),
        "color": _int_to_hex_color(best_span.get("color", 0)),
    }


def _insert_fitted_textbox(
    page,
    rect: fitz.Rect,
    text: str,
    *,
    preferred_size: float,
    fontname: str,
    color: tuple[float, float, float],
) -> None:
    """Insert replacement text inside a padded bounding box without clipping."""
    clean_text = str(text)
    if not clean_text.strip():
        return

    page_rect = page.rect
    size = max(4.0, float(preferred_size))
    lines = clean_text.splitlines() or [clean_text]
    longest_line = max(lines, key=len)

    # Allow horizontal breathing room up to the right margin when replacement is slightly longer
    available_right = max(rect.width + 8.0, min(page_rect.x1 - rect.x0 - 4.0, max(rect.width * 1.45, rect.width + 24.0)))
    target_w = max(12.0, available_right)

    while size > 4.0:
        if fitz.get_text_length(longest_line, fontname=fontname, fontsize=size) <= target_w:
            break
        size -= 0.5
    size = round(max(4.0, size), 1)

    line_height = size * 1.28
    needed_h = max(rect.height + 4.0, line_height * len(lines) + 3.0)
    target = fitz.Rect(
        max(page_rect.x0, rect.x0),
        max(page_rect.y0, rect.y0 - 1.5),
        min(page_rect.x1, rect.x0 + target_w),
        min(page_rect.y1, rect.y0 - 1.5 + needed_h),
    )

    rc = page.insert_textbox(
        target,
        clean_text,
        fontsize=size,
        fontname=fontname,
        color=color,
        align=fitz.TEXT_ALIGN_LEFT,
    )
    if rc < 0:
        # Retry with slightly expanded box and smaller font if tight
        fallback_size = max(4.0, round(size * 0.85, 1))
        expanded = fitz.Rect(
            target.x0,
            target.y0,
            min(page_rect.x1, target.x1 + 16.0),
            min(page_rect.y1, target.y1 + fallback_size * 1.5),
        )
        rc2 = page.insert_textbox(
            expanded,
            clean_text,
            fontsize=fallback_size,
            fontname=fontname,
            color=color,
            align=fitz.TEXT_ALIGN_LEFT,
        )
        if rc2 < 0:
            baseline_y = min(page_rect.y1 - 2.0, rect.y0 + fallback_size)
            page.insert_text(
                (target.x0, baseline_y),
                clean_text.replace("\n", " "),
                fontsize=fallback_size,
                fontname=fontname,
                color=color,
            )


def apply_text_edits(
    pdf_path: str | Path,
    output_path: str | Path,
    edits: list[dict],
    overlays: list[dict] | None = None,
) -> Path:
    """
    Replace selected text using true PDF redactions and write formatted replacement text.
    Optionally appends free-placed text box overlays as well.

    Each edit: {"page": 1, "bbox": [x0,y0,x1,y1], "new_text": "...", "size": 12, "flags": 0, "color": "#000000"}
    """
    doc = fitz.open(pdf_path)

    try:
        edits_by_page: dict[int, list[dict]] = {}
        for edit in edits or []:
            page_num = int(edit.get("page", 1)) - 1
            if page_num < 0 or page_num >= len(doc):
                continue
            if edit.get("new_text") is None:
                continue
            bbox = edit.get("bbox")
            if not bbox or len(bbox) < 4:
                continue
            edits_by_page.setdefault(page_num, []).append(edit)

        for page_num, page_edits in edits_by_page.items():
            page = doc[page_num]
            insertions = []

            for edit in page_edits:
                rect = fitz.Rect(edit["bbox"])
                detected = _style_near_rect(page, rect)
                padded = _pad_rect(rect, page.rect, pad=1.8)

                flags = int(edit["flags"]) if edit.get("flags") is not None else detected["flags"]
                font_hint = str(edit.get("font") or detected["font"])
                color_hex = edit.get("color") or detected["color"]
                preferred_size = float(edit["size"]) if edit.get("size") is not None else detected["size"]

                page.add_redact_annot(padded, fill=(1, 1, 1))
                insertions.append({
                    "rect": rect,
                    "new_text": str(edit.get("new_text", "")),
                    "size": preferred_size,
                    "fontname": _resolve_fontname(flags, font_hint),
                    "color": _parse_color(color_hex),
                })

            page.apply_redactions()

            for ins in insertions:
                if ins["new_text"].strip():
                    _insert_fitted_textbox(
                        page,
                        ins["rect"],
                        ins["new_text"],
                        preferred_size=ins["size"],
                        fontname=ins["fontname"],
                        color=ins["color"],
                    )

        for item in overlays or []:
            _apply_single_overlay(doc, item)

        doc.save(output_path, garbage=4, deflate=True)
    finally:
        doc.close()

    return Path(output_path)


def replace_all_text(
    pdf_path: str | Path,
    find_text: str,
    replace_text: str,
    *,
    case_sensitive: bool = False,
    whole_word: bool = False,
    scope: str = "all_pages",
    page_num: int | None = None,
) -> dict:
    """Replace matching occurrences in a PDF (all pages or current page), saving in place."""
    pdf_path = Path(pdf_path)
    find_text = str(find_text or "")
    replace_text = str(replace_text or "")
    if not find_text.strip():
        raise ValueError("Find text is required")
    if scope not in ("all_pages", "current_page"):
        raise ValueError("Invalid scope. Must be 'all_pages' or 'current_page'.")

    doc = fitz.open(pdf_path)
    matches_replaced = 0
    changed_pages: set[int] = set()

    try:
        if scope == "current_page":
            if page_num is None:
                raise ValueError("page_num is required for current_page scope")
            idx = int(page_num) - 1
            if idx < 0 or idx >= len(doc):
                raise ValueError("Invalid page number")
            target_indices = [idx]
        else:
            target_indices = list(range(len(doc)))

        for page_index in target_indices:
            page = doc[page_index]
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
                style = _style_near_rect(page, rect)
                padded = _pad_rect(rect, page.rect, pad=1.5)
                fontname = _resolve_fontname(style["flags"], style["font"])
                color = _parse_color(style["color"])
                font_size = _fit_font_size(page, rect, replace_text, fontname=fontname)
                insertions.append((rect, font_size, fontname, color))
                page.add_redact_annot(padded, fill=(1, 1, 1))

            page.apply_redactions()

            for rect, font_size, fontname, color in insertions:
                if replace_text.strip():
                    _insert_fitted_textbox(
                        page,
                        rect,
                        replace_text,
                        preferred_size=font_size,
                        fontname=fontname,
                        color=color,
                    )
                matches_replaced += 1
                changed_pages.add(page_index + 1)

        temp_path = pdf_path.with_name(f"{pdf_path.stem}_replace_all_tmp.pdf")
        doc.save(temp_path, garbage=4, deflate=True)
    finally:
        doc.close()

    temp_path.replace(pdf_path)

    return {
        "matches_replaced": matches_replaced,
        "pages_changed": len(changed_pages),
        "changed_pages": sorted(changed_pages),
    }


def _apply_single_overlay(doc, item: dict) -> None:
    page_num = int(item.get("page", 1)) - 1
    if page_num < 0 or page_num >= len(doc):
        return

    page = doc[page_num]
    text = str(item.get("text", ""))
    if not text.strip():
        return

    x = float(item.get("x", 72))
    y = float(item.get("y", 72))
    size = max(6.0, min(96.0, float(item.get("size", 14))))
    color = _parse_color(item.get("color", "#000000"))
    flags = int(item.get("flags", 0))
    fontname = _resolve_fontname(flags, str(item.get("font", "")))
    page.insert_text((x, y), text, fontsize=size, fontname=fontname, color=color)


def add_text_overlay(
    pdf_path: str | Path,
    output_path: str | Path,
    overlays: list[dict],
) -> Path:
    doc = fitz.open(pdf_path)
    try:
        for item in overlays:
            _apply_single_overlay(doc, item)
        doc.save(output_path, garbage=4, deflate=True)
    finally:
        doc.close()
    return Path(output_path)


def get_page_preview(pdf_path: str | Path, page_num: int = 0, dpi: int = 120) -> io.BytesIO:
    doc = fitz.open(pdf_path)
    try:
        idx = max(0, min(page_num, len(doc) - 1))
        page = doc[idx]
        zoom = dpi / 72
        pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
        buf = io.BytesIO(pix.tobytes("png"))
    finally:
        doc.close()
    buf.seek(0)
    return buf


def get_page_count(pdf_path: str | Path) -> int:
    doc = fitz.open(pdf_path)
    try:
        return len(doc)
    finally:
        doc.close()


def get_page_dimensions(pdf_path: str | Path, page_num: int = 0) -> dict:
    doc = fitz.open(pdf_path)
    try:
        idx = max(0, min(page_num, len(doc) - 1))
        page = doc[idx]
        return {"width": page.rect.width, "height": page.rect.height}
    finally:
        doc.close()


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


def _fit_font_size(page, rect: fitz.Rect, text: str, fontname: str = "helv") -> float:
    if not text.strip():
        return 1.0

    size = _font_size_near_rect(page, rect) or max(6.0, min(12.0, rect.height * 0.72))
    max_width = max(8.0, rect.width + 6.0)
    while size > 4.0:
        if fitz.get_text_length(text, fontname=fontname, fontsize=size) <= max_width:
            return round(size, 1)
        size -= 0.5
    return 4.0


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
    hex_color = str(hex_color or "#000000").strip().lstrip("#")
    if len(hex_color) != 6:
        return (0.0, 0.0, 0.0)
    try:
        r = int(hex_color[0:2], 16) / 255.0
        g = int(hex_color[2:4], 16) / 255.0
        b = int(hex_color[4:6], 16) / 255.0
        return (r, g, b)
    except ValueError:
        return (0.0, 0.0, 0.0)
