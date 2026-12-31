# Draws the letters of the share cards into one picture. Run once when the font changes: python3 scripts/letters.py <folder with the font files>
import json, sys
from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

folder = sys.argv[1]
SETS = [('name', 'Bold', 76), ('price', 'Bold', 104), ('text', 'Medium', 34), ('small', 'Medium', 28)]
W, x, y, row, out = 2048, 1, 1, 0, {}
sheet = Image.new('L', (W, 3000), 0)
for name, weight, size in SETS:
    path = f'{folder}/OverusedGrotesk-{weight}.otf'
    font, have = ImageFont.truetype(path, size), TTFont(path).getBestCmap()
    chars = [chr(c) for c in have if 0x20 <= c <= (0x17f if name in ('name', 'text') else 0x7e) or 0x2080 <= c <= 0x2089]
    up, down = font.getmetrics()
    glyphs = {}
    for ch in chars:
        l, t, r, b = font.getbbox(ch)
        w, h = r - l, b - t
        if w > 0 and h > 0:
            if x + w + 1 > W: x, y, row = 1, y + row + 1, 0
            ImageDraw.Draw(sheet).text((x - l, y - t), ch, font=font, fill=255)
            glyphs[ch] = [x, y, w, h, l, t, round(font.getlength(ch), 2)]
            x += w + 1
            row = max(row, h)
        else: glyphs[ch] = [0, 0, 0, 0, 0, 0, round(font.getlength(ch), 2)]
    out[name] = {'size': size, 'up': up, 'glyphs': glyphs}
sheet.crop((0, 0, W, y + row + 1)).save('src/web/card/letters.png', optimize=True)
json.dump(out, open('src/web/card/letters.json', 'w'), ensure_ascii=False, separators=(',', ':'))
print(sheet.size, y + row, {k: len(v['glyphs']) for k, v in out.items()})
