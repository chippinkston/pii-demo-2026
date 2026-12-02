#!/usr/bin/env python3
"""Generates samples/id_scan.png: a fake ID-card-style image with a name and
SSN rendered as plain text, so OCR (and presidio-image-redactor) can find
them. All data on the card is fictional. Run with no arguments:

    python3 samples/generate_id_scan.py
"""
import os

from PIL import Image, ImageDraw, ImageFont

OUT_PATH = os.path.join(os.path.dirname(__file__), "id_scan.png")

WIDTH, HEIGHT = 640, 400
BG = (235, 240, 247)
CARD_BG = (255, 255, 255)
ACCENT = (30, 64, 150)
TEXT = (20, 20, 20)
LABEL = (110, 110, 110)


def _font(size: int) -> ImageFont.ImageFont:
    for candidate in (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ):
        if os.path.exists(candidate):
            return ImageFont.truetype(candidate, size)
    return ImageFont.load_default()


def main() -> None:
    img = Image.new("RGB", (WIDTH, HEIGHT), BG)
    draw = ImageDraw.Draw(img)

    # Card body
    draw.rounded_rectangle((20, 20, WIDTH - 20, HEIGHT - 20), radius=16, fill=CARD_BG, outline=ACCENT, width=3)

    # Header bar
    draw.rounded_rectangle((20, 20, WIDTH - 20, 80), radius=16, fill=ACCENT)
    draw.text((40, 38), "SAMPLE STATE IDENTIFICATION CARD", font=_font(20), fill=(255, 255, 255))

    # Photo placeholder
    draw.rectangle((40, 100, 180, 280), fill=(210, 215, 222), outline=(160, 165, 175), width=2)
    draw.text((60, 180), "PHOTO", font=_font(18), fill=(130, 130, 130))

    fields = [
        ("NAME", "Jane Doe"),
        ("DATE OF BIRTH", "04/12/1981"),
        ("SSN", "123-45-6789"),
        ("ID NUMBER", "SAMP-00000001"),
    ]
    y = 105
    for label, value in fields:
        draw.text((210, y), label, font=_font(14), fill=LABEL)
        draw.text((210, y + 20), value, font=_font(22), fill=TEXT)
        y += 55

    draw.text((40, HEIGHT - 45), "THIS IS A FABRICATED SAMPLE - ALL DATA IS FAKE", font=_font(14), fill=(190, 40, 40))

    img.save(OUT_PATH)
    print(f"wrote {OUT_PATH}")


if __name__ == "__main__":
    main()
