#!/usr/bin/env python3
# P2Jora OG share image 1200x630 — Bold Poster design (18 Dec 2026):
# navy background, বড় lime/coral node icon, শুধু বড় "P2Jora" —
# কোনো tagline/small text নয় (Pranto: "just P2Jora")।
# Font app/index.html-এর embedded woff2 থেকে (Anton),
# আলাদা font file লাগে না।
# সব মাঝখানে — WhatsApp square crop-এও icon + নাম থাকে।
# 4x supersampling: 4800x2520-তে এঁকে LANCZOS-এ নামানো।
from PIL import Image, ImageDraw, ImageFont
import base64
import io
import math
import os
import re

here = os.path.dirname(os.path.abspath(__file__))
W, H = 1200, 630
SS = 4
NAVY = (7, 20, 43)        # #07142b
LIME = (200, 245, 66)     # #c8f542
CORAL = (255, 106, 61)    # #ff6a3d
WHITE = (255, 255, 255)
PAPER = (246, 241, 231)

html = open(os.path.join(here, "..", "app", "index.html")).read()

def embedded_font(family, weight):
    for block in re.findall(r"@font-face\{[^}]*\}", html):
        if f"font-family:'{family}'" in block and f"font-weight:{weight}" in block:
            m = re.search(r"base64,([A-Za-z0-9+/=]+)", block)
            if m:
                from fontTools.ttLib import TTFont
                tt = TTFont(io.BytesIO(base64.b64decode(m.group(1))))
                tt.flavor = None
                buf = io.BytesIO()
                tt.save(buf)
                return buf.getvalue()
    raise SystemExit(f"{family} {weight} embedded font app/index.html-এ পাওয়া যায়নি")

ANTON = embedded_font("Anton", 400)

def font(data, px):
    return ImageFont.truetype(io.BytesIO(data), round(px * SS))

im = Image.new("RGB", (W * SS, H * SS), NAVY)
d = ImageDraw.Draw(im)

# হালকা dot grid — poster blueprint ভাব, লেখার পেছনে মৃদু
for gx in range(60, W, 60):
    for gy in range(45, H, 60):
        r = 3 * SS
        d.ellipse([gx * SS - r, gy * SS - r, gx * SS + r, gy * SS + r],
                  fill=(24, 42, 74))

# --- Node mark: lime + coral circle, মাঝে dashed arc (favicon-এরই আকার) ---
cx, mark_y = W / 2, 208
node_dx, node_r = 142, 76
p0 = (cx - node_dx, mark_y)
pc = (cx, mark_y - 180)
p1 = (cx + node_dx, mark_y)
pts = []
for i in range(1001):
    t = i / 1000
    pts.append(((1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * pc[0] + t ** 2 * p1[0],
                (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * pc[1] + t ** 2 * p1[1]))
lengths = [0.0]
for i in range(1, len(pts)):
    lengths.append(lengths[-1] + math.dist(pts[i], pts[i - 1]))
total = lengths[-1]
step = 34.0
n = int(total // step)
offset = (total - n * step) / 2
for k in range(n + 1):
    target = offset + k * step
    i = min(range(len(lengths)), key=lambda j: abs(lengths[j] - target))
    x, y = pts[i]
    r = 8 * SS
    d.ellipse([x * SS - r, y * SS - r, x * SS + r, y * SS + r], fill=LIME)
for dx, color in ((-node_dx, LIME), (node_dx, CORAL)):
    r = node_r * SS
    d.ellipse([(cx + dx) * SS - r, mark_y * SS - r,
               (cx + dx) * SS + r, mark_y * SS + r], fill=color)
    r2 = 26 * SS
    d.ellipse([(cx + dx) * SS - r2, mark_y * SS - r2,
               (cx + dx) * SS + r2, mark_y * SS + r2], fill=NAVY)

# --- P2Jora wordmark: P2 সাদা + Jora coral, Anton ---
word_px = 218
wf = font(ANTON, word_px)
wb = d.textbbox((0, 0), "P2Jora", font=wf)
word_y = 330 * SS - wb[1]
w_p2 = d.textlength("P2", font=wf)
w_jora = d.textlength("Jora", font=wf)
x0 = (W * SS - (w_p2 + w_jora)) / 2
d.text((x0, word_y), "P2", font=wf, fill=WHITE)
d.text((x0 + w_p2, word_y), "Jora", font=wf, fill=CORAL)


im = im.resize((W, H), Image.LANCZOS)
out = os.path.join(here, "og-image.png")
im.save(out, optimize=True)
print("og-image.png", im.size, os.path.getsize(out),
      "bytes (Bold Poster, 4x supersampled)")
