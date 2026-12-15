#!/usr/bin/env python3
"""Generate the «Biillá» piece set — duodji-inspired carved-birch pins.

Geometry is ported from the procgen-studio render of the approved sheet
(~/.hermes/plugin-data/procgen-studio/renders/pg-ac7ae2ee/source.py, seed
692635), re-scaled into the shared 60x110 viewBox the other sets use
(BASE=104). The x-axis is stretched so the slender pins stay tappable on a
phone: soldier x2.0, queen x1.8, king x1.55.

One grammar for all pieces: a lathe-turned post with a carved chain-zigzag
band low on the shaft. Men: round disc head + collar band. Women: two-spike
coronet (laddjogahpir horns). King: stepped post, gold base band and cross
bar. Birch = men/light, walnut = dark side, ebony = king; pale-blue accents
on the dark side, gold on the king — the same flag-color pairing as the
classic set.

Run: python3 tools/make_biilla_svgs.py
Writes pieces/biilla/<file>.svg — sjå docs/PAKKAR.md for kva filnamna tyder.
"""
import math
import random
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "pieces" / "biilla"

W, H = 60, 110
BASE = 104
SEED = 692635

INK = "#2e2013"
GOLD, GOLD_DARK = "#f7cf6b", "#876d42"
HIGH = "#ffffff"

MATS = {
    "birch": {  # light wood, dark carved band, gold collar
        "lit": "#efead0", "dark": "#684b32",
        "band_fill": "grad", "band": GOLD,
        "chain": "#3f2d1b", "chain_hi": HIGH,
        "rim": "#f5f0dc", "grain": "#f7f3e5",
    },
    "walnut": {  # dark wood, pale-blue band and accents
        "lit": "#9c805e", "dark": "#412e1d",
        "band_fill": "pale", "band": "#b7aeff",
        "chain": "#b7aeff", "chain_hi": "#cbc4ff",
        "rim": "#d1c5ac", "grain": "#d1c5ac",
    },
    "ebony": {  # king: near-black wood, all gold
        "lit": "#2c2218", "dark": "#17140e",
        "band_fill": "grad", "band": GOLD,
        "chain": GOLD, "chain_hi": "#fbeaaf",
        "rim": "#d5bc7f", "grain": "#eee8dc",
    },
}

SOLDIER_KEYS = [(0.00, 0.088), (0.025, 0.084), (0.07, 0.071), (0.17, 0.056),
                (0.35, 0.051), (0.55, 0.047), (0.68, 0.043), (0.76, 0.041),
                (0.82, 0.021), (0.85, 0.000)]
QUEEN_KEYS = [(0.00, 0.092), (0.03, 0.088), (0.08, 0.073), (0.20, 0.060),
              (0.40, 0.053), (0.60, 0.048), (0.66, 0.045), (0.72, 0.015),
              (0.77, 0.000)]
KING_KEYS = [(0.00, 0.120), (0.04, 0.113), (0.10, 0.093), (0.22, 0.075),
             (0.45, 0.065), (0.60, 0.057), (0.65, 0.052), (0.68, 0.000)]

# kind: (keys, neck_t, height, x-stretch, chain_t, collar_t)
KINDS = {
    "soldier": (SOLDIER_KEYS, 0.85, 70, 2.0, 0.30, 0.79),
    "queen":   (QUEEN_KEYS, 0.77, 85, 1.8, 0.24, 0.68),
    "king":    (KING_KEYS, 0.68, 100, 1.55, 0.17, None),
}

PIECES = [
    ("men-p0", "birch", "soldier"),
    ("men-p1", "walnut", "soldier"),
    ("queen-p0", "birch", "queen"),
    ("queen-p1", "walnut", "queen"),
    ("king", "ebony", "king"),
]


def ease(t):
    return t * t * (3 - 2 * t)


def interp(keys, tt):
    if tt <= keys[0][0]:
        return keys[0][1]
    for i in range(len(keys) - 1):
        x0, y0 = keys[i]
        x1, y1 = keys[i + 1]
        if tt <= x1:
            k = (tt - x0) / (x1 - x0) if x1 > x0 else 0.0
            return y0 + (y1 - y0) * ease(k)
    return keys[-1][1]


def scaled(pts, sx):
    return [(x * sx, y) for x, y in pts]


def pts_path(points):
    return "M " + " L ".join(f"{x:.2f} {y:.2f}" for x, y in points) + " Z"


def right_profile(keys, neck_t, h):
    n = 72
    return [(interp(keys, (i / n) * neck_t) * h, -(i / n) * neck_t * h)
            for i in range(n + 1)]


def head_top(h, head_r=0.075, n=40):
    neck_t = 1.0 - 2.0 * head_r
    c = 1.0 - head_r
    pts = []
    for i in range(n + 1):
        tt = neck_t + (1.0 - neck_t) * i / n
        v = max(0.0, head_r * head_r - (tt - c) * (tt - c))
        pts.append((math.sqrt(v) * h, -tt * h))
    for i in range(n - 1, -1, -1):
        tt = neck_t + (1.0 - neck_t) * i / n
        v = max(0.0, head_r * head_r - (tt - c) * (tt - c))
        pts.append((-math.sqrt(v) * h, -tt * h))
    return pts


def queen_top(h, neck_t, base_r=0.058, spike_r=0.092, dip_t=0.915):
    y0, yup, ytop, ydip = -neck_t * h, -(neck_t + 0.04) * h, -h, -dip_t * h
    b, s = base_r * h, spike_r * h
    return [(0, y0), (b, y0), (b, yup), (s, ytop), (0, ydip),
            (-s, ytop), (-b, yup), (-b, y0), (0, y0)]


def king_top(h, neck_t, base_r=0.116, mid_r=0.082, top_r=0.048, t1=0.80, t2=0.905):
    y0, y1, y2, y3 = -neck_t * h, -t1 * h, -t2 * h, -h
    b, m, tp = base_r * h, mid_r * h, top_r * h
    return [(0, y0), (b, y0), (b, y1), (m, y1), (m, y2), (tp, y2), (tp, y3),
            (-tp, y3), (-tp, y2), (-m, y2), (-m, y1), (-b, y1), (-b, y0), (0, y0)]


def chain_band(w, bh, yc, m):
    """Carved chain-zigzag band: dark inset stroke, band-color stroke, links."""
    amp = bh * 0.32
    n = 9
    bw = max(0.55, bh * 0.17)
    pts, links = [], []
    for i in range(n + 1):
        x = -w / 2 + i * w / n
        y = yc - amp if i % 2 == 0 else yc + amp
        pts.append((x, y))
        if i % 2 == 0:
            links.append((x, yc - amp))
    poly = "M " + " L ".join(f"{x:.2f} {y:.2f}" for x, y in pts)
    parts = [
        f'<path d="{poly}" transform="translate(0 {bh * 0.16:.2f})" fill="none" '
        f'stroke="{INK}" stroke-opacity=".26" stroke-width="{bw:.2f}" '
        f'stroke-linejoin="round" stroke-linecap="round"/>',
        f'<path d="{poly}" fill="none" stroke="{m["chain"]}" '
        f'stroke-width="{bw:.2f}" stroke-linejoin="round" stroke-linecap="round"/>',
        f'<path d="{poly}" transform="translate(0 {-bh * 0.08:.2f})" fill="none" '
        f'stroke="{m["chain_hi"]}" stroke-opacity=".16" '
        f'stroke-width="{bw * 0.55:.2f}" stroke-linejoin="round" stroke-linecap="round"/>',
    ]
    r_link = bw * 0.62
    for x, y in links:
        parts.append(f'<circle cx="{x:.2f}" cy="{y:.2f}" r="{r_link:.2f}" '
                     f'fill="{m["chain"]}" fill-opacity=".82" stroke="{INK}" '
                     f'stroke-opacity=".34" stroke-width="0.4"/>')
    return "".join(parts)


def make(name, mat_name, kind, seed_i=0):
    keys, neck_t, h, sx, chain_t, collar_t = KINDS[kind]
    m = MATS[mat_name]
    rng = random.Random(SEED + seed_i)   # stable: same SVG on every run

    right = right_profile(keys, neck_t, h)
    if kind == "soldier":
        top = head_top(h)
    elif kind == "queen":
        top = queen_top(h, neck_t)
    else:
        top = king_top(h, neck_t)
    left = [(-x, y) for x, y in reversed(right)]
    outline = scaled(right + top[1:] + left[1:], sx)
    d = pts_path(outline)
    base_r = right[0][0] * sx

    defs = [
        f'<linearGradient id="wood" x1="0" y1="0" x2="0" y2="1">'
        f'<stop offset="0" stop-color="{m["lit"]}"/>'
        f'<stop offset="1" stop-color="{m["dark"]}"/></linearGradient>',
        f'<linearGradient id="gold" x1="0" y1="0" x2="0" y2="1">'
        f'<stop offset="0" stop-color="{GOLD}"/>'
        f'<stop offset="1" stop-color="{GOLD_DARK}"/></linearGradient>',
        f'<clipPath id="sil"><path d="{d}"/></clipPath>',
    ]

    body = [f'<path d="{d}" fill="url(#wood)"/>']

    # faint grain streaks
    streaks = []
    for _ in range(5):
        x0 = rng.uniform(-base_r * 0.66, base_r * 0.66)
        y0 = -rng.uniform(0.12, 0.86) * h
        ln = rng.uniform(0.16, 0.48) * h
        streaks.append(
            f'<path d="M {x0:.2f} {y0:.2f} C {x0 + rng.uniform(-1.5,1.5):.2f} '
            f'{y0 + ln * 0.34:.2f} {x0 + rng.uniform(-2,2):.2f} {y0 + ln * 0.67:.2f} '
            f'{x0 + rng.uniform(-1,1):.2f} {y0 + ln:.2f}" fill="none" '
            f'stroke="{m["grain"]}" stroke-opacity="{rng.uniform(0.05,0.11):.3f}" '
            f'stroke-width="{rng.uniform(0.45,0.75):.2f}" stroke-linecap="round"/>')
    body.append(f'<g clip-path="url(#sil)">{"".join(streaks)}</g>')

    # chain band
    chain_w = interp(keys, chain_t) * h * 2.08 * sx
    chain_h = 0.044 * h
    body.append('<g clip-path="url(#sil)">'
                + chain_band(chain_w, chain_h, -chain_t * h, m) + "</g>")

    def band(y, w, bh, fill, hi_op):
        return (
            f'<rect x="{(-w * 0.5):.2f}" y="{(y - bh * 0.5):.2f}" width="{w:.2f}" '
            f'height="{bh:.2f}" rx="{bh * 0.5:.2f}" fill="{fill}" stroke="{INK}" '
            f'stroke-opacity=".48" stroke-width="0.5"/>'
            f'<rect x="{(-w * 0.34):.2f}" y="{(y - bh * 0.36 + bh * 0.14):.2f}" '
            f'width="{w * 0.28:.2f}" height="{bh * 0.32:.2f}" rx="{bh * 0.16:.2f}" '
            f'fill="{HIGH}" fill-opacity="{hi_op}"/>')

    if collar_t is not None:
        w = interp(keys, collar_t) * h * 2.14 * sx
        fill = "url(#gold)" if m["band_fill"] == "grad" else m["band"]
        body.append(band(-collar_t * h - 0.010 * h, w, 0.020 * h, fill, ".20"))

    if kind == "king":
        w = interp(keys, 0.055) * h * 2.10 * sx
        body.append(band(-0.055 * h - 0.017 * h, w, 0.034 * h, "url(#gold)", ".16"))
        cw = 0.048 * h * sx * 2.1
        body.append(band(-0.965 * h, cw, 0.024 * h, "url(#gold)", ".18"))

    # outlines: rim highlight, warm glow, ink contour (classic-style ~1px strokes)
    body.append(f'<path d="{d}" fill="none" stroke="{m["rim"]}" stroke-opacity=".22" '
                f'stroke-width="0.9" stroke-linejoin="round" stroke-linecap="round" '
                f'transform="translate(-0.3,-0.3)"/>')
    body.append(f'<path d="{d}" fill="none" stroke="{GOLD}" stroke-opacity=".10" '
                f'stroke-width="0.7" stroke-linejoin="round" stroke-linecap="round" '
                f'transform="translate(0.3,0.3)"/>')
    body.append(f'<path d="{d}" fill="none" stroke="{INK}" stroke-opacity=".62" '
                f'stroke-width="1.0" stroke-linejoin="round" stroke-linecap="round"/>')

    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" '
           f'width="{W}" height="{H}">\n<defs>\n' + "\n".join(defs) +
           f'\n</defs>\n<g transform="translate(30 {BASE})">' + "".join(body) +
           "</g>\n</svg>\n")
    (OUT / f"{name}.svg").write_text(svg)
    return len(svg)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for i, (name, mat, kind) in enumerate(PIECES):
        n = make(name, mat, kind, seed_i=i)
        print(f"{name}.svg  {n // 1024} KB")


if __name__ == "__main__":
    main()
