#!/usr/bin/env python3
"""Compares the native and Chrome pictures of the SVG cases (iOS and Android: both runners use it). Both composited over
white; a native pixel differs when no Chrome pixel within ±1 device pixel of it is within 48 of 255 on every channel
(edges, glyphs and gradient stops rasterized one pixel apart by another rasterizer are not differences); a case passes
under 1.5 % differing pixels. Also prints the strict count (same pixel only) for reference.
Writes <diff>/<name>.png (Chrome | native | differing pixels in red) and prints one line per case.
Usage: compare.py <native dir> <chrome dir> <diff dir>"""
import io, os, sys
import numpy as np
from PIL import Image, ImageCms

SRGB = ImageCms.createProfile('sRGB')
THRESHOLD = 48

def load(path):
    """RGBA in sRGB (the iOS pictures are Display P3, with their profile embedded)."""
    im = Image.open(path)
    icc = im.info.get('icc_profile')
    im = im.convert('RGBA')
    if icc:
        src = ImageCms.ImageCmsProfile(io.BytesIO(icc))
        rgb = ImageCms.profileToProfile(im.convert('RGB'), src, SRGB, outputMode='RGB')
        r, g, b = rgb.split()
        im = Image.merge('RGBA', (r, g, b, im.split()[3]))
    return im

def over_white(im):
    return np.asarray(Image.alpha_composite(Image.new('RGBA', im.size, 'white'), im).convert('RGB')).astype(np.int16)

native_dir, chrome_dir, diff_dir = sys.argv[1:4]
os.makedirs(diff_dir, exist_ok=True)
names = sorted(f for f in os.listdir(chrome_dir) if f.endswith('.png'))
failed = 0
for name in names:
    c = load(os.path.join(chrome_dir, name))
    path = os.path.join(native_dir, name)
    if not os.path.exists(path):
        print(f'MISSING {name}'); failed += 1; continue
    n = load(path)
    note = ''
    if n.size != c.size:
        n = n.resize(c.size)
        note = ' (resized)'
    cw, nw = over_white(c), over_white(n)
    h, w, _ = cw.shape
    strict = np.abs(cw - nw).max(axis=2) > THRESHOLD
    padded = np.pad(cw, ((1, 1), (1, 1), (0, 0)), mode='edge')
    best = np.full((h, w), 255, dtype=np.int16)
    for dy in (0, 1, 2):
        for dx in (0, 1, 2):
            best = np.minimum(best, np.abs(padded[dy:dy + h, dx:dx + w] - nw).max(axis=2))
    bad = best > THRESHOLD
    ratio = bad.sum() / (w * h)
    ok = ratio < 0.015
    if not ok: failed += 1
    marks = np.full((h, w, 3), 255, dtype=np.uint8)
    marks[bad] = (255, 0, 0)
    sheet = Image.new('RGB', (w * 3 + 8, h), (200, 200, 200))
    sheet.paste(Image.fromarray(cw.astype(np.uint8)), (0, 0))
    sheet.paste(Image.fromarray(nw.astype(np.uint8)), (w + 4, 0))
    sheet.paste(Image.fromarray(marks), (2 * w + 8, 0))
    sheet.save(os.path.join(diff_dir, name))
    print(f"{'ok  ' if ok else 'DIFF'} {name}: {ratio * 100:.2f}% pixels differ (strict {strict.sum() / (w * h) * 100:.2f}%){note}")
print(f'{failed} of {len(names)} cases differ')
sys.exit(1 if failed else 0)
