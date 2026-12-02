FROM python:3.12-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends tesseract-ocr libgl1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

RUN pip install --no-cache-dir flask presidio-image-redactor pillow \
    && python -m spacy download en_core_web_lg

COPY app.py ./app.py

EXPOSE 3000
CMD ["python", "app.py"]
