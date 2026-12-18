#!/usr/bin/env python3
"""P2Jora Bold Poster favicon/icon — navy tile, lime + coral node.
একই mark: web favicon, apple-touch, .ico, exe icon, APK launcher.
16px-এও বোঝা যায় বলে node বড়, arc-এর dot মোটা, detail কম।
"""
from PIL import Image, ImageDraw
import math, os

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
NAVY = (7, 20, 43, 255)      # #07142b — Bold Poster background
LIME = (200, 245, 66, 255)   # #c8f542
CORAL = (255, 106, 61, 255)  # #ff6a3d
S = 2048  # supersample canvas, design units = 512

def draw(size, rounded=True):
    k = S / 512
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if rounded:
        d.rounded_rectangle([0, 0, S - 1, S - 1], radius=112 * k, fill=NAVY)
    else:
        d.rectangle([0, 0, S, S], fill=NAVY)
    # dashed arc — quadratic bezier dots, lime
    p0, pc, p1 = (150, 336), (256, 128), (362, 336)
    for i in range(9):
        t = i / 8
        x = (1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * pc[0] + t ** 2 * p1[0]
        y = (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * pc[1] + t ** 2 * p1[1]
        r = 15 * k
        d.ellipse([x * k - r, y * k - r, x * k + r, y * k + r], fill=LIME)
    # two nodes
    for cx, col in [(150, LIME), (362, CORAL)]:
        r = 88 * k
        d.ellipse([cx * k - r, 352 * k - r, cx * k + r, 352 * k + r], fill=col)
        r2 = 29 * k
        d.ellipse([cx * k - r2, 352 * k - r2, cx * k + r2, 352 * k + r2], fill=NAVY)
    return img.resize((size, size), Image.LANCZOS)

SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="P2Jora">
<title>P2Jora</title>
<rect width="512" height="512" rx="112" fill="#07142b"/>
<path d="M150 336 Q256 128 362 336" fill="none" stroke="#c8f542" stroke-width="30" stroke-dasharray="0.1 52" stroke-linecap="round"/>
<circle cx="150" cy="352" r="88" fill="#c8f542"/>
<circle cx="362" cy="352" r="88" fill="#ff6a3d"/>
<circle cx="150" cy="352" r="29" fill="#07142b"/>
<circle cx="362" cy="352" r="29" fill="#07142b"/>
</svg>
"""

web = os.path.join(ROOT, "web")
branding = os.path.join(ROOT, "branding")
os.makedirs(os.path.join(branding, "png"), exist_ok=True)

open(os.path.join(web, "favicon.svg"), "w").write(SVG)
open(os.path.join(branding, "p2jora-icon-bold.svg"), "w").write(SVG)
draw(512).save(os.path.join(web, "favicon.png"))
draw(180, rounded=False).save(os.path.join(web, "apple-touch-icon.png"))
# .ico multi-size (web + exe একই file)
ico = draw(256)
ico.save(os.path.join(web, "favicon.ico"),
         sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
ico.save(os.path.join(branding, "p2jora-bold.ico"),
         sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
draw(256).save(os.path.join(branding, "png", "p2jora-icon-bold-256.png"))
draw(512).save(os.path.join(branding, "png", "p2jora-icon-bold-512.png"))
# APK launcher — full-bleed, Android নিজে mask করে
draw(512, rounded=False).save(
    os.path.join(ROOT, "mobile/android/res/drawable-nodpi/ic_launcher.png"))

# যাচাই sheet: আসল size + বড় করে (nearest, pixel দেখা যাবে)
sheet = Image.new("RGBA", (820, 430), (246, 241, 231, 255))
d = ImageDraw.Draw(sheet)
for i, size in enumerate((16, 32, 180)):
    x = 30 + i * 270
    icon = draw(size)
    sheet.alpha_composite(icon.resize((48, 48), Image.NEAREST) if size < 180 else icon.resize((64, 64), Image.LANCZOS), (x, 20))
    d.text((x + 75, 35), f"{size}px actual", fill=(23, 23, 26, 255))
    sheet.alpha_composite(icon.resize((240, 240), Image.NEAREST), (x, 100))
    d.text((x, 355), f"{size}px enlarged", fill=(23, 23, 26, 255))
sheet.convert("RGB").save(os.path.join(ROOT, "app/screenshots/favicon-bold-sizes.png"))
print("favicon/icon তৈরি: web favicon.svg/png/ico, apple-touch 180, branding bold ico/png, APK launcher")
