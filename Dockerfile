# python:3.10-slim image se base image banayein
FROM python:3.10-slim

# System me LibreOffice (Word/PPT ke liye) and Tesseract (OCR) install 
RUN apt-get update && apt-get install -y \
    libreoffice \
    tesseract-ocr \
    libtesseract-dev \
    && rm -rf /var/lib/apt/lists/*

# Make folder for the app
WORKDIR /app

# copy requirements.txt aur dependencies install karein
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy the rest of the application code
COPY . .

# server ko 5000 port pe expose karein
EXPOSE 5000

# CMD command se Flask app ko run karein
CMD ["python", "app.py"]