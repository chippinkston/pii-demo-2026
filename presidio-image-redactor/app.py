"""Thin wrapper around the official `presidio-image-redactor` pip package.

The published mcr.microsoft.com/presidio-image-redactor image only exposes a
/redact route, which returns a redacted image but not *which* entity types
it found - not enough for this demo's "warn with X-PII-Warning: <types>"
flow. There is no other official image that exposes that. So this service
builds the official pip package from source and adds a small /analyze route
on top of its ImageAnalyzerEngine, which does the same OCR + analysis work
/redact does internally. See the "Honest limits" section in README.md.
"""
import io
import logging

from flask import Flask, jsonify, request
from PIL import Image
from presidio_image_redactor import ImageAnalyzerEngine, ImageRedactorEngine

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("presidio-image-redactor-wrapper")

app = Flask(__name__)
analyzer_engine = ImageAnalyzerEngine()
redactor_engine = ImageRedactorEngine()


@app.route("/health")
def health():
    return "presidio-image-redactor wrapper is up"


@app.route("/analyze", methods=["POST"])
def analyze():
    if "image" not in request.files:
        return jsonify(error="missing 'image' file field"), 422
    image = Image.open(request.files["image"])
    results = analyzer_engine.analyze(image)
    entities = [
        {
            "entity_type": r.entity_type,
            "score": r.score,
            "left": r.left,
            "top": r.top,
            "width": r.width,
            "height": r.height,
        }
        for r in results
    ]
    log.info("analyze: %d entities found", len(entities))
    return jsonify(entities)


@app.route("/redact", methods=["POST"])
def redact():
    if "image" not in request.files:
        return jsonify(error="missing 'image' file field"), 422
    image = Image.open(request.files["image"])
    redacted = redactor_engine.redact(image, (0, 0, 0))
    buf = io.BytesIO()
    redacted.save(buf, format=image.format or "PNG")
    buf.seek(0)
    return buf.read(), 200, {"Content-Type": "application/octet-stream"}


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=3000)
