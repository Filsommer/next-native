# labels.py <dir>: one transparent 1080x1920 PNG per clip with its number and a word (overlaid by gen.sh).
import sys
from PIL import Image, ImageDraw, ImageFont
words = ["SUNRISE","FRACTAL","LIFE","CANDY","RULE 110","BARS","LAGOON","SPECTRUM","DIVE","CITRUS",
         "NEON","GRID","VORTEX","PAL","MINT","ORBIT","RULE 30","DUSK","PRISM","EMBER"]
f1 = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 300)
f2 = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 110)
for i, w in enumerate(words):
    im = Image.new("RGBA", (1080, 1920), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    for text, font, y in ((f"#{i+1}", f1, 560), (w, f2, 900)):
        tw = d.textlength(text, font=font)
        d.text(((1080 - tw) / 2, y), text, font=font, fill="white", stroke_width=12, stroke_fill=(0, 0, 0, 160))
    im.save(f"{sys.argv[1]}/l{i+1:02d}.png")
