# python:3.10-slim image to base image 
FROM python:3.10-slim

# System me LibreOffice (Word/PPT) and Tesseract (OCR) install 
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

# select port 5000 for the Flask app
EXPOSE 5000

# run the Flask app
CMD ["python", "app.py"]