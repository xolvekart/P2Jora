#!/usr/bin/env python3
"""P2Jora branding generator — logo system from one geometry.

Concept: radar rings + sweep, two nodes joined ("jora" = pair).
Colours follow the Radar Field design: deep green #1b4332, lime
#65a30d / #84cc16, paper #e6efdb. XolveKart stays a byline only.

Outputs (this folder): SVG sources, PNG icon sizes, Windows .ico,
primary logo PNGs (light/dark), icon size sheet.
Re-run: python3 make-branding.py
"""
import math, os
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
PNG = os.path.join(HERE, "png")
os.makedirs(PNG, exist_ok=True)

DEEP = (27, 67, 50)        # #1b4332
DEEP2 = (36, 87, 63)       # #24573f
LIME = (101, 163, 13)      # #65a30d
LIME_B = (132, 204, 22)    # #84cc16
LIME_SOFT = (236, 252, 203)  # #ecfccb
PAPER = (230, 239, 219)    # #e6efdb
CARD = (251, 253, 246)     # #fbfdf6
INK = (20, 48, 28)         # #14301c
MUTED = (74, 107, 82)      # #4a6b52

# Geometry on a 512 grid (shared by SVG + PNG so they match).
C = (205, 307)             # centre node ("you")
N = (360, 152)             # joined node
RINGS = (72, 128, 184)
SWEEP_R = 200
SWEEP = (-100, -18)        # degrees, up-right wedge


def draw_icon(size, variant="tile"):
    """variant: tile (deep-green rounded square), light (transparent,
    for light backgrounds), dark (transparent, for dark backgrounds)."""
    S = 4  # supersample
    W = size * S
    k = W / 512.0
    img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(img, "RGBA")

    def p(x, y):
        return (x * k, y * k)

    if variant == "tile":
        # subtle vertical gradient deep -> deep2
        grad = Image.new("RGBA", (W, W))
        gd = ImageDraw.Draw(grad)
        for y in range(W):
            t = y / W
            gd.line([(0, y), (W, y)],
                    fill=tuple(int(DEEP[i] + (DEEP2[i] - DEEP[i]) * t)
                               for i in range(3)) + (255,))
        mask = Image.new("L", (W, W), 0)
        ImageDraw.Draw(mask).rounded_rectangle(
            [0, 0, W - 1, W - 1], radius=112 * k, fill=255)
        img.paste(grad, (0, 0), mask)
        d = ImageDraw.Draw(img, "RGBA")
        ring_col = PAPER + (90,)
        sweep_col = LIME_B + (66,)
        link_col = LIME_B + (255,)
        c_out, c_in = LIME_SOFT + (255,), DEEP + (255,)
        n_out, n_in = CARD + (255,), LIME + (255,)
        blip = LIME_B + (200,)
    elif variant == "light":
        ring_col = DEEP + (70,)
        sweep_col = LIME + (52,)
        link_col = LIME + (255,)
        c_out, c_in = DEEP + (255,), LIME_SOFT + (255,)
        n_out, n_in = LIME + (255,), CARD + (255,)
        blip = LIME + (200,)
    else:  # dark
        ring_col = PAPER + (90,)
        sweep_col = LIME_B + (66,)
        link_col = LIME_B + (255,)
        c_out, c_in = LIME_SOFT + (255,), DEEP + (255,)
        n_out, n_in = CARD + (255,), LIME + (255,)
        blip = LIME_B + (200,)

    clip = None
    if variant == "tile":
        clip = Image.new("L", (W, W), 0)
        ImageDraw.Draw(clip).rounded_rectangle(
            [0, 0, W - 1, W - 1], radius=112 * k, fill=255)

    layer = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer, "RGBA")
    # sweep wedge
    ld.pieslice([p(C[0] - SWEEP_R, C[1] - SWEEP_R),
                 p(C[0] + SWEEP_R, C[1] + SWEEP_R)],
                start=SWEEP[0], end=SWEEP[1], fill=sweep_col)
    # radar rings
    for r in RINGS:
        ld.ellipse([p(C[0] - r, C[1] - r), p(C[0] + r, C[1] + r)],
                   outline=ring_col, width=max(2, int(11 * k)))
    # small blip on outer ring (lower right)
    bx, by = C[0] + RINGS[2] * math.cos(math.radians(38)), \
        C[1] + RINGS[2] * math.sin(math.radians(38))
    ld.ellipse([p(bx - 15, by - 15), p(bx + 15, by + 15)], fill=blip)
    if clip:
        layer.putalpha(Image.composite(layer.getchannel("A"),
                                       Image.new("L", (W, W), 0), clip))
    img.alpha_composite(layer)
    d = ImageDraw.Draw(img, "RGBA")

    # link between the two nodes ("jora")
    d.line([p(*C), p(*N)], fill=link_col, width=int(24 * k))
    for (x, y) in (C, N):
        r = 12 * k
        d.ellipse([x * k - r, y * k - r, x * k + r, y * k + r], fill=link_col)
    # joined node
    d.ellipse([p(N[0] - 54, N[1] - 54), p(N[0] + 54, N[1] + 54)], fill=n_out)
    d.ellipse([p(N[0] - 25, N[1] - 25), p(N[0] + 25, N[1] + 25)], fill=n_in)
    # centre node
    d.ellipse([p(C[0] - 58, C[1] - 58), p(C[0] + 58, C[1] + 58)], fill=c_out)
    d.ellipse([p(C[0] - 27, C[1] - 27), p(C[0] + 27, C[1] + 27)], fill=c_in)

    return img.resize((size, size), Image.LANCZOS)


FONT_BOLD = "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf"
FONT_XBOLD = "/usr/share/fonts/truetype/noto/NotoSans-ExtraBold.ttf"
FONT_MED = "/usr/share/fonts/truetype/noto/NotoSans-SemiBold.ttf"


def draw_logo(width, dark=False):
    """Primary logo: icon tile + P2Jora wordmark + by XolveKart byline."""
    icon_px = int(width * 0.30)
    icon = draw_icon(icon_px, "tile")
    f_word = ImageFont.truetype(FONT_XBOLD, int(icon_px * 0.52))
    f_by = ImageFont.truetype(FONT_MED, int(icon_px * 0.155))
    tmp = ImageDraw.Draw(Image.new("RGBA", (10, 10)))
    w_p2 = tmp.textlength("P2", font=f_word)
    w_jora = tmp.textlength("Jora", font=f_word)
    by_text = "B Y   X O L V E K A R T"
    w_by = tmp.textlength(by_text, font=f_by)
    gap = int(icon_px * 0.16)
    W = icon_px + gap + int(max(w_p2 + w_jora, w_by)) + 8
    H = icon_px
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    img.alpha_composite(icon, (0, 0))
    d = ImageDraw.Draw(img)
    x = icon_px + gap
    word_y = int(icon_px * 0.10)
    col_p2 = PAPER if dark else DEEP
    col_jora = LIME_B if dark else LIME
    col_by = (167, 196, 160) if dark else MUTED
    d.text((x, word_y), "P2", font=f_word, fill=col_p2 + (255,))
    d.text((x + w_p2, word_y), "Jora", font=f_word, fill=col_jora + (255,))
    d.text((x + 4, int(icon_px * 0.72)), by_text, font=f_by,
           fill=col_by + (255,))
    return img


# ---- SVG sources (same geometry) -------------------------------------------
def svg_icon(variant="tile"):
    if variant == "tile":
        bg = ('<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">'
              '<stop offset="0" stop-color="#1b4332"/>'
              '<stop offset="1" stop-color="#24573f"/></linearGradient>'
              '<clipPath id="tile"><rect width="512" height="512" rx="112"/>'
              '</clipPath></defs>'
              '<rect width="512" height="512" rx="112" fill="url(#g)"/>')
        ring, sweep, link = "#e6efdb", "#84cc16", "#84cc16"
        ring_op, sweep_op = ".35", ".26"
        c_out, c_in, n_out, n_in = "#ecfccb", "#1b4332", "#fbfdf6", "#65a30d"
        clip = ' clip-path="url(#tile)"'
    elif variant == "light":
        bg, clip = "", ""
        ring, sweep, link = "#1b4332", "#65a30d", "#65a30d"
        ring_op, sweep_op = ".28", ".20"
        c_out, c_in, n_out, n_in = "#1b4332", "#ecfccb", "#65a30d", "#fbfdf6"
    else:
        bg, clip = "", ""
        ring, sweep, link = "#e6efdb", "#84cc16", "#84cc16"
        ring_op, sweep_op = ".35", ".26"
        c_out, c_in, n_out, n_in = "#ecfccb", "#1b4332", "#fbfdf6", "#65a30d"
    # sweep wedge path
    a1, a2 = (math.radians(SWEEP[0]), math.radians(SWEEP[1]))
    x1, y1 = C[0] + SWEEP_R * math.cos(a1), C[1] + SWEEP_R * math.sin(a1)
    x2, y2 = C[0] + SWEEP_R * math.cos(a2), C[1] + SWEEP_R * math.sin(a2)
    bx = C[0] + RINGS[2] * math.cos(math.radians(38))
    by = C[1] + RINGS[2] * math.sin(math.radians(38))
    rings = "".join(
        f'<circle cx="{C[0]}" cy="{C[1]}" r="{r}" fill="none" '
        f'stroke="{ring}" stroke-opacity="{ring_op}" stroke-width="11"/>'
        for r in RINGS)
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="P2Jora">
<title>P2Jora</title>
{bg}
<g{clip}>
<path d="M{C[0]} {C[1]} L{x1:.1f} {y1:.1f} A{SWEEP_R} {SWEEP_R} 0 0 1 {x2:.1f} {y2:.1f} Z" fill="{sweep}" fill-opacity="{sweep_op}"/>
{rings}
<circle cx="{bx:.1f}" cy="{by:.1f}" r="15" fill="{link}" fill-opacity=".8"/>
</g>
<line x1="{C[0]}" y1="{C[1]}" x2="{N[0]}" y2="{N[1]}" stroke="{link}" stroke-width="24" stroke-linecap="round"/>
<circle cx="{N[0]}" cy="{N[1]}" r="54" fill="{n_out}"/>
<circle cx="{N[0]}" cy="{N[1]}" r="25" fill="{n_in}"/>
<circle cx="{C[0]}" cy="{C[1]}" r="58" fill="{c_out}"/>
<circle cx="{C[0]}" cy="{C[1]}" r="27" fill="{c_in}"/>
</svg>
'''


def svg_logo(dark=False):
    icon = svg_icon("tile")
    inner = icon[icon.index(">") + 1:icon.rindex("</svg>")]
    col_p2 = "#e6efdb" if dark else "#1b4332"
    col_jora = "#84cc16" if dark else "#65a30d"
    col_by = "#a7c4a0" if dark else "#4a6b52"
    font = ("'Baloo Da 2','Hind Siliguri',system-ui,-apple-system,"
            "'Segoe UI',Roboto,'Noto Sans',sans-serif")
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1240 512" role="img" aria-label="P2Jora by XolveKart">
<title>P2Jora by XolveKart</title>
<g>{inner}</g>
<text x="592" y="262" font-family="{font}" font-size="252" font-weight="800" letter-spacing="-4"><tspan fill="{col_p2}">P2</tspan><tspan fill="{col_jora}">Jora</tspan></text>
<text x="600" y="392" font-family="{font}" font-size="66" font-weight="600" letter-spacing="26" fill="{col_by}">BY XOLVEKART</text>
</svg>
'''


def main():
    for name, variant in [("p2jora-icon.svg", "tile"),
                          ("p2jora-icon-light.svg", "light"),
                          ("p2jora-icon-dark.svg", "dark")]:
        open(os.path.join(HERE, name), "w").write(svg_icon(variant))
    open(os.path.join(HERE, "p2jora-logo.svg"), "w").write(svg_logo(False))
    open(os.path.join(HERE, "p2jora-logo-dark.svg"), "w").write(svg_logo(True))

    for s in (16, 32, 48, 64, 128, 256, 512, 1024):
        draw_icon(s, "tile").save(os.path.join(PNG, f"p2jora-icon-{s}.png"))
    draw_icon(512, "light").save(os.path.join(PNG, "p2jora-icon-light-512.png"))
    draw_icon(512, "dark").save(os.path.join(PNG, "p2jora-icon-dark-512.png"))
    draw_logo(1600, dark=False).save(os.path.join(PNG, "p2jora-logo.png"))
    draw_logo(1600, dark=True).save(os.path.join(PNG, "p2jora-logo-dark.png"))

    # Windows .ico (multi-size, PNG-compressed entries)
    ico_src = draw_icon(256, "tile")
    ico_src.save(os.path.join(HERE, "p2jora.ico"),
                 sizes=[(16, 16), (24, 24), (32, 32), (48, 48),
                        (64, 64), (128, 128), (256, 256)])

    # Icon size sheet: actual pixel sizes on light + dark, labelled.
    sizes = [16, 32, 48, 64, 128, 256]
    pad, label_h = 36, 34
    W = pad * 2 + sum(sizes) + pad * (len(sizes) - 1)
    H = pad * 2 + 256 + label_h
    sheet = Image.new("RGBA", (W, H * 2), (0, 0, 0, 0))
    for row, bg in enumerate([PAPER, DEEP]):
        y0 = row * H
        ImageDraw.Draw(sheet).rectangle([0, y0, W, y0 + H], fill=bg + (255,))
        d = ImageDraw.Draw(sheet)
        f = ImageFont.truetype(FONT_MED, 22)
        x = pad
        for s in sizes:
            ic = draw_icon(s, "tile")
            sheet.alpha_composite(ic, (x, y0 + pad + (256 - s)))
            lab = f"{s}px"
            d.text((x + s / 2 - d.textlength(lab, font=f) / 2,
                    y0 + pad + 256 + 6), lab, font=f,
                   fill=(INK if row == 0 else PAPER) + (255,))
            x += s + pad
    sheet.save(os.path.join(HERE, "icon-size-sheet.png"))
    print("branding written to", HERE)


if __name__ == "__main__":
    main()
