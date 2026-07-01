# 📄 DocConvert — Document Converter & PDF Editor

A cloud-ready web app for converting documents (PDF, Images, PowerPoint, Word) and editing PDFs. Fully containerized with Docker for easy deployment on any cloud platform.

🚀 **Live Demo:** [https://doc-converter-y7yo.onrender.com](https://doc-converter-y7yo.onrender.com)

---

## ✨ Features

### 🔄 Converters

- **Word → PDF:** Convert editable DOCX to PDF (Powered by LibreOffice).
- **PowerPoint → PDF:** Convert PPT/PPTX to PDF.
- **Image → PDF:** Combine multiple images into one PDF document.
- **PDF → Images:** Export PDF pages as high-quality PNGs (ZIP).
- **PDF → PowerPoint:** Convert PDF pages into presentation slides.
- **Image → PowerPoint:** Create a slideshow from multiple images.
- **PDF → Word:** Convert PDF back to an editable DOCX format.
- **Merge PDFs:** Combine multiple PDFs into a single file.
- **Split PDF:** Split a PDF into single-page PDFs (ZIP).
- **Compress PDF:** Reduce PDF file size.
- **OCR (Optical Character Recognition):** Extract text from images or scanned PDFs (Powered by Tesseract).

### ✏️ PDF Editor

- Upload and preview PDF pages in the browser.
- Extract text from each page.
- Add text overlays at custom positions.
- Download the edited PDF instantly.

---

## ☁️ Cloud Deployment (Recommended)

This app is pre-configured for cloud deployment using **Docker**. It automatically handles heavy OS-level dependencies like `LibreOffice` and `Tesseract OCR`.

1. Fork or clone this repository.
2. Create a new Web Service on platforms like **Render**, **Railway**, or **Heroku**.
3. Connect your repository. The platform will automatically detect the `Dockerfile`, build the image, and deploy the app.

### 📂 Project Structure

document-converter-app/
├── app.py # Flask server & API routes
├── Dockerfile # Docker config for cloud deployment
├── requirements.txt # Python dependencies
├── converters/
│ ├── docx_converter.py # Word conversions
│ ├── ocr_converter.py # Text extraction via Tesseract
│ ├── pdf_converter.py # PDF/image/merge/split/compress
│ ├── ppt_converter.py # PPT conversions
│ └── pdf_editor.py # Text extract & overlay
├── templates/
│ └── index.html # Frontend HTML
└── static/
├── css/style.css
└── js/app.js # Frontend logic

### ⚠️ Limits & Notes

Max upload size: 100 MB per request.

PDF → PPT: Creates image-based slides (text is not editable in PowerPoint).

Privacy: Files are processed dynamically, stored temporarily during conversion, and deleted immediately afterward. No user data is retained.
