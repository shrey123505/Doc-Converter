# DocConvert — Document Converter & PDF Editor

A local web app for converting documents (PDF, images, PowerPoint, Word) and editing PDFs with text overlays.

## Features

### Converters
- **Image → PDF** — Combine multiple images into one PDF
- **PDF → Images** — Export pages as PNG (ZIP)
- **PDF → PowerPoint** — One slide per page
- **PowerPoint → PDF** — Requires PowerPoint (Windows) or LibreOffice
- **Image → PowerPoint** — Slideshow from images
- **PDF → Word** — Convert to editable DOCX
- **Merge PDFs** — Combine multiple PDFs
- **Split PDF** — Split into single-page PDFs (ZIP)
- **Compress PDF** — Reduce file size

### PDF Editor
- Upload and preview PDF pages
- Extract text from each page
- Add text overlays at custom positions
- Download edited PDF

## Setup

```bash
cd document-converter-app

# Activate virtual environment (if using venv)
venv\Scripts\activate        # Windows
# source venv/bin/activate   # macOS/Linux

# Install dependencies
pip install -r requirements.txt

# Run the app
python app.py
```

Open **http://localhost:5000** in your browser.

## PPT → PDF notes

- **Windows:** Uses Microsoft PowerPoint if installed (via COM). Falls back to LibreOffice.
- **Other OS:** Install [LibreOffice](https://www.libreoffice.org/) and ensure `soffice` is on your PATH.

## Optional: PPT on Windows with COM

For PowerPoint → PDF on Windows without LibreOffice:

```bash
pip install comtypes
```

## Project structure

```
document-converter-app/
├── app.py                  # Flask server & API routes
├── requirements.txt
├── converters/
│   ├── pdf_converter.py    # PDF/image/merge/split/compress
│   ├── ppt_converter.py    # PPT conversions
│   └── pdf_editor.py       # Text extract & overlay
├── templates/
│   └── index.html
└── static/
    ├── css/style.css
    └── js/app.js
```

## Limits

- Max upload size: 100 MB per request
- PDF → PPT creates image-based slides (text is not editable in PowerPoint)
- Files are stored temporarily during processing and deleted afterward
