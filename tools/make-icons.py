# -*- coding: utf-8 -*-
"""生成 PWA 图标：深蓝圆角方块 + 白色「提」字"""
from PIL import Image, ImageDraw, ImageFont
import os
OUT = os.path.join(os.path.dirname(__file__), '..', 'icons')
os.makedirs(OUT, exist_ok=True)

def make(size, path):
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    r = int(size * 0.22)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=r, fill=(23, 37, 84, 255))
    font = None
    for f in [r'C:\Windows\Fonts\msyhbd.ttc', r'C:\Windows\Fonts\msyh.ttc', r'C:\Windows\Fonts\simhei.ttf']:
        if os.path.exists(f):
            try:
                font = ImageFont.truetype(f, int(size * 0.58))
                break
            except Exception:
                pass
    if font:
        text = '提'
        box = d.textbbox((0, 0), text, font=font)
        w, h = box[2] - box[0], box[3] - box[1]
        d.text(((size - w) / 2 - box[0], (size - h) / 2 - box[1]), text, font=font, fill=(255, 255, 255, 255))
    else:
        # 没有中文字体就画一本"书"的抽象图形
        d.rectangle([size*0.28, size*0.3, size*0.72, size*0.72], outline=(255,255,255,255), width=int(size*0.05))
        d.line([size*0.5, size*0.3, size*0.5, size*0.72], fill=(255,255,255,255), width=int(size*0.04))
    img.save(path)

make(192, os.path.join(OUT, 'icon-192.png'))
make(512, os.path.join(OUT, 'icon-512.png'))
make(180, os.path.join(OUT, 'apple-touch-icon.png'))
print('icons ok')
