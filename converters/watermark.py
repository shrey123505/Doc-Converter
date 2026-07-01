from pathlib import Path

import fitz


def remove_regions(
    pdf_path: str | Path,
    output_path: str | Path,
    regions: list[dict],
) -> Path:
    """
    Cover watermark areas with white rectangles.

    Each region: {"page": 1, "x": 0, "y": 0, "w": 100, "h": 50}
    Coordinates are in PDF points from top-left.
    """
    doc = fitz.open(pdf_path)

    for item in regions:
        page_num = int(item.get("page", 1)) - 1
        if page_num < 0 or page_num >= len(doc):
            continue

        page = doc[page_num]
        x = float(item.get("x", 0))
        y = float(item.get("y", 0))
        w = float(item.get("w", 0))
        h = float(item.get("h", 0))
        if w <= 0 or h <= 0:
            continue

        rect = fitz.Rect(x, y, x + w, y + h)
        page.draw_rect(rect, color=(1, 1, 1), fill=(1, 1, 1), overlay=True)

    doc.save(output_path)
    doc.close()
    return Path(output_path)
