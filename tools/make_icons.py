"""Generate app icons: a white stopwatch on an orange field. Run: python3 tools/make_icons.py"""
from PIL import Image, ImageDraw
import math
import os

SS = 8
BG = (255, 106, 61, 255)
W = (255, 255, 255, 255)
OUT = os.path.join(os.path.dirname(__file__), "..", "icons")


def icon(size):
    px = size * SS
    img = Image.new("RGBA", (px, px), BG)
    d = ImageDraw.Draw(img)
    cx, cy, r = px * 0.5, px * 0.55, px * 0.29
    stroke = px * 0.07
    d.ellipse((cx - r, cy - r, cx + r, cy + r), outline=W, width=int(stroke))
    # crown button
    bw, bh = px * 0.12, px * 0.07
    d.rounded_rectangle((cx - bw / 2, cy - r - stroke * 0.4 - bh, cx + bw / 2, cy - r - stroke * 0.2), radius=bh * 0.3, fill=W)
    # hand pointing to about 2 o'clock
    a = math.radians(-60)
    hx, hy = cx + math.cos(a) * r * 0.62, cy + math.sin(a) * r * 0.62
    d.line((cx, cy, hx, hy), fill=W, width=int(stroke * 0.8))
    dot = stroke * 0.7
    d.ellipse((cx - dot, cy - dot, cx + dot, cy + dot), fill=W)
    return img.resize((size, size), Image.LANCZOS)


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    for s in (180, 192, 512):
        p = os.path.join(OUT, f"icon-{s}.png")
        icon(s).save(p, "PNG", optimize=True)
        print("wrote", os.path.basename(p))
