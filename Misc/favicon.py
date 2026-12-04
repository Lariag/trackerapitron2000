#!/usr/bin/env python3
"""Generates the web GUI's favicon: a ring (a pizza with a hole in the centre) cut into slices, each in one of the
theme's colours and as large as its weight (by default the items of each kind in a real project). A slice's closed
share (its done and dropped items) is drawn in a darker tone of its colour, right after the rest of it. The colours are
named by their CSS variables in Web/style.css (`--feature`, `--bug`...), so the icon follows the theme. Writes
Web/favicon.svg and PNGs at the sizes browsers and phones ask for (only the SVG with --svg-only). Without the CSS, or
without one of its variables, the colours are the theme's as they were written here. The tracker server runs it too,
for each project's own icon. Python's standard library only.

    python Misc/favicon.py [--colors spec,feature,bug,debt,problem] [--weights 94,416,242,111,62]
                           [--closed 0,234,153,68,19] [--dark 0.88] [--inner 0.45] [--gap 0] [--start -90] [--out Web]

--colors: the theme variables of the slices, clockwise from --start; --weights: each slice's share, in the same order
(any numbers: counts, percentages); --closed: how much of each weight is closed, drawn darker (0: none); --dark: how
much of its colour the darker tone keeps (0 black, 1 the same); --inner: the hole's radius as a share of the ring's;
--gap: the space between slices, in degrees (0: one continuous ring); --start: where the first slice begins, in degrees
(-90: at the top); --style: the CSS file the colours are read from; --svg-only: no PNGs."""
import argparse
import math
import os
import re
import struct
import sys
import zlib

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STYLE = os.path.join(REPO, "Web", "style.css")
# The slices by default, clockwise from --start: the item types, as theme variables, each weighed by its items in a
# real project, with its closed ones (done and dropped) apart (the PruebaPhysicsworld1 tracker on
# 2026-12-04: its report's totals by type and status).
COLORS = "spec,feature,bug,debt,problem"
WEIGHTS = "94,416,242,111,62"
CLOSED = "0,234,153,68,19"
DARK = 0.88
# The theme's colours as they were written here, for a CSS file that cannot be read or lacks a variable.
FALLBACK_COLORS = {"spec": "#3ecf8e", "feature": "#4f8cff", "bug": "#ff5f6d", "debt": "#c58fff", "problem": "#ffb44f",
                   "draft": "#8a919e", "open": "#e6e8ec", "doing": "#4fd1a1", "postponed": "#c9a26b",
                   "done": "#5f6b7a", "dropped": "#5f6b7a"}
# The PNG sizes: the browser tab (16, 32), and a phone's home screen (180, Apple's size).
PNG_SIZES = (16, 32, 180)
# The ring fills the icon but for this margin, a share of the icon's size.
MARGIN = 0.03
# Each PNG pixel is the average of SAMPLES x SAMPLES points: smooth edges.
SAMPLES = 4


# The theme's colour of each name, from the CSS variables of the style sheet's first `:root` block (the default theme:
# another theme's overrides come later), a variable naming another followed; a colour the CSS does not give, or a CSS
# that cannot be read, falls back to FALLBACK_COLORS, saying so on stderr.
def theme_colors(names, style):
    try:
        css = open(style, encoding="utf-8").read()
        block = re.search(r":root\s*\{([^}]*)\}", css)
        variables = dict(re.findall(r"--([\w-]+):\s*([^;]+);", block.group(1) if block else ""))
    except OSError as error:
        print(f"favicon: cannot read {style} ({error}): the built-in colours are used", file=sys.stderr)
        variables = {}

    def resolve(name, seen=()):
        value = variables.get(name, "").strip()
        named = re.fullmatch(r"var\(--([\w-]+)\)", value)
        if named and named.group(1) not in seen:
            return resolve(named.group(1), seen + (name,))
        if re.fullmatch(r"#[0-9a-fA-F]{6}", value):
            return value
        if variables:
            print(f"favicon: no colour --{name} in {style}: the built-in one is used", file=sys.stderr)
        return FALLBACK_COLORS[name]
    return [resolve(name) for name in names]


# A colour in a darker tone: each channel kept at `keep` (0 black, 1 the same).
def darker(color, keep):
    return "#" + "".join(f"{round(channel * keep):02x}" for channel in rgb(color))


def rgb(color):
    color = color.lstrip("#")
    return tuple(int(color[i:i + 2], 16) for i in (0, 2, 4))


# The slices as (start, end) angles in degrees, each as wide as its share of the weights, the gap taken out of both
# ends of each.
def slices(weights, gap, start):
    total, at, out = sum(weights), start, []
    for weight in weights:
        width = 360 * weight / total
        out.append((at + gap / 2, at + width - gap / 2))
        at += width
    return out


# The SVG: one path per slice, an annular sector between the hole and the outer edge, on a 100 x 100 canvas.
def svg(colors, weights, inner, gap, start):
    outer_r = 50 * (1 - 2 * MARGIN)
    inner_r = outer_r * inner
    point = lambda r, a: f"{50 + r * math.cos(math.radians(a)):.3f} {50 + r * math.sin(math.radians(a)):.3f}"
    paths = []
    for (a0, a1), color in zip(slices(weights, gap, start), colors):
        if a1 - a0 >= 360 - 1e-6:
            # The whole ring (one slice): an arc ending where it starts draws nothing, so two half arcs each way, the
            # hole cut out by the even-odd rule.
            mid = a0 + 180
            paths.append(f'  <path fill="{color}" fill-rule="evenodd" d="M {point(outer_r, a0)} '
                         f'A {outer_r:.3f} {outer_r:.3f} 0 1 1 {point(outer_r, mid)} '
                         f'A {outer_r:.3f} {outer_r:.3f} 0 1 1 {point(outer_r, a0)} Z M {point(inner_r, a0)} '
                         f'A {inner_r:.3f} {inner_r:.3f} 0 1 0 {point(inner_r, mid)} '
                         f'A {inner_r:.3f} {inner_r:.3f} 0 1 0 {point(inner_r, a0)} Z"/>')
            continue
        large = 1 if a1 - a0 > 180 else 0
        paths.append(f'  <path fill="{color}" d="M {point(outer_r, a0)} A {outer_r:.3f} {outer_r:.3f} 0 {large} 1 '
                     f'{point(outer_r, a1)} L {point(inner_r, a1)} A {inner_r:.3f} {inner_r:.3f} 0 {large} 0 '
                     f'{point(inner_r, a0)} Z"/>')
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">\n' + "\n".join(paths) + "\n</svg>\n")


# The colour at a point of the 100 x 100 canvas: a slice's, or None outside the ring and in the gaps.
def color_at(x, y, ring, inner_r, outer_r):
    dx, dy = x - 50, y - 50
    r = math.hypot(dx, dy)
    if r < inner_r or r > outer_r:
        return None
    angle = math.degrees(math.atan2(dy, dx))
    for a0, a1, color in ring:
        # The angle brought into the slice's turn, so a slice crossing -180/180 is found too.
        if a0 <= (angle - a0) % 360 + a0 <= a1:
            return color
    return None


# A PNG of `size` pixels: each pixel the average of its samples (transparent outside the ring), RGBA.
def png(colors, weights, inner, gap, start, size):
    outer_r = 50 * (1 - 2 * MARGIN)
    inner_r = outer_r * inner
    ring = [(a0, a1, rgb(c)) for (a0, a1), c in zip(slices(weights, gap, start), colors)]
    rows = []
    for py in range(size):
        row = bytearray([0])  # each row starts with its filter type: none
        for px in range(size):
            r = g = b = a = 0
            for sy in range(SAMPLES):
                for sx in range(SAMPLES):
                    x = (px + (sx + 0.5) / SAMPLES) * 100 / size
                    y = (py + (sy + 0.5) / SAMPLES) * 100 / size
                    color = color_at(x, y, ring, inner_r, outer_r)
                    if color:
                        r, g, b, a = r + color[0], g + color[1], b + color[2], a + 1
            n = SAMPLES * SAMPLES
            # The colour of the covered samples, its opacity their share: edges blend into what is behind.
            row += bytes((r // a, g // a, b // a, 255 * a // n) if a else (0, 0, 0, 0))
        rows.append(bytes(row))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)  # 8 bits per channel, RGBA
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(b"".join(rows), 9))
            + chunk(b"IEND", b""))


def main():
    parser = argparse.ArgumentParser(description="Generate the web GUI's favicon from the theme's status colours.")
    parser.add_argument("--inner", type=float, default=0.45, help="the hole's radius as a share of the ring's")
    parser.add_argument("--colors", default=COLORS, help="the slices' theme variables, comma-separated, clockwise")
    parser.add_argument("--weights", default=WEIGHTS, help="each slice's share, comma-separated, as --colors")
    parser.add_argument("--closed", default=CLOSED, help="how much of each weight is closed (drawn darker)")
    parser.add_argument("--dark", type=float, default=DARK, help="how much of its colour the darker tone keeps")
    parser.add_argument("--gap", type=float, default=0, help="the space between slices, in degrees (0: none)")
    parser.add_argument("--start", type=float, default=-90, help="where the first slice begins, in degrees (-90: top)")
    parser.add_argument("--out", default=os.path.join(REPO, "Web"), help="the folder the files are written to")
    parser.add_argument("--style", default=STYLE, help="the CSS file the colours are read from")
    parser.add_argument("--svg-only", action="store_true", help="write only favicon.svg, no PNGs")
    args = parser.parse_args()
    names = [name.strip() for name in args.colors.split(",") if name.strip()]
    unknown = [name for name in names if name not in FALLBACK_COLORS]
    if unknown:
        parser.error(f"unknown colours: {', '.join(unknown)} (one of {', '.join(FALLBACK_COLORS)})")
    colors = theme_colors(names, args.style)
    weights = [float(w) for w in args.weights.split(",") if w.strip()]
    if len(weights) != len(names) or min(weights) < 0 or sum(weights) <= 0:
        parser.error("--weights needs one number per colour, none negative, not all 0 (a 0 draws no slice)")
    closed = [float(c) for c in args.closed.split(",") if c.strip()]
    if len(closed) != len(names) or any(c < 0 or c > w for c, w in zip(closed, weights)):
        parser.error("--closed needs one number per colour, from 0 to its weight")
    # Each slice as its open part, then its closed part darker; a part of no size is left out.
    parts = []
    for color, weight, done in zip(colors, weights, closed):
        parts += [(c, w) for c, w in ((color, weight - done), (darker(color, args.dark), done)) if w > 0]
    colors, weights = [c for c, _ in parts], [w for _, w in parts]
    with open(os.path.join(args.out, "favicon.svg"), "w", encoding="utf-8", newline="\n") as f:
        f.write(svg(colors, weights, args.inner, args.gap, args.start))
    for size in () if args.svg_only else PNG_SIZES:
        with open(os.path.join(args.out, f"favicon-{size}.png"), "wb") as f:
            f.write(png(colors, weights, args.inner, args.gap, args.start, size))
    pngs = "" if args.svg_only else ", " + ", ".join(f"favicon-{s}.png" for s in PNG_SIZES)
    print(f"favicon written to {args.out}: favicon.svg{pngs}")
    print("slices: " + ", ".join(f"{c} {w:g}" for c, w in parts))


if __name__ == "__main__":
    main()
