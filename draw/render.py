"""把画板笔画渲染成 PNG，给识图模型看。
用法：python3 render.py <strokes.json> <out.png>
strokes.json: [{"x1":..,"y1":..,"x2":..,"y2":..,"c":"#000","w":3}, ...]
"""
import json
import sys

from PIL import Image, ImageDraw

W, H = 800, 600
OUT_W, OUT_H = 640, 480

with open(sys.argv[1], "r", encoding="utf-8") as f:
    strokes = json.load(f)

img = Image.new("RGB", (W, H), "white")
d = ImageDraw.Draw(img)
for s in strokes:
    try:
        x1, y1, x2, y2 = float(s["x1"]), float(s["y1"]), float(s["x2"]), float(s["y2"])
        w = max(1, int(float(s.get("w") or 3)))
        c = s.get("c") or "#000000"
        d.line([(x1, y1), (x2, y2)], fill=c, width=w)
    except Exception:
        continue

img = img.resize((OUT_W, OUT_H), Image.LANCZOS)
img.save(sys.argv[2], "PNG")
print("ok")
