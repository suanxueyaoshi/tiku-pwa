# -*- coding: utf-8 -*-
"""生成一份真实的示例试卷 .docx（含一张几何图），用来测试"导入 Word"。"""
import os
from docx import Document
from docx.shared import Pt, Inches
from docx.enum.text import WD_ALIGN_PARAGRAPH
from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(__file__), 'fixtures')
os.makedirs(OUT, exist_ok=True)

# ---- 画一张简单的三棱锥图 ----
img = Image.new('RGB', (520, 380), 'white')
d = ImageDraw.Draw(img)
A = (90, 320); B = (430, 320); C = (250, 60); D = (300, 250)
for p, q in [(A, B), (B, C), (C, A), (A, D), (B, D), (C, D)]:
    d.line([p, q], fill='black', width=3)
for pt, label, dx, dy in [(A, 'A', -28, -6), (B, 'B', 14, -6), (C, 'C', -10, -34), (D, 'D', 14, 4)]:
    d.text((pt[0] + dx, pt[1] + dy), label, fill='black')
fig = os.path.join(OUT, '几何图.png')
img.save(fig)

doc = Document()
style = doc.styles['Normal']
style.font.name = '宋体'
style.font.size = Pt(11)

t = doc.add_paragraph('2027届高三数学十月月考')
t.alignment = WD_ALIGN_PARAGRAPH.CENTER
t.runs[0].bold = True
t.runs[0].font.size = Pt(16)

p = doc.add_paragraph('考试时间：120分钟　满分：150分')
p.alignment = WD_ALIGN_PARAGRAPH.CENTER

doc.add_paragraph('一、选择题：本题共 4 小题，每小题 5 分，共 20 分。')
doc.add_paragraph('1．已知集合 A={x | |x+1|>2}，B={x | x²-2x-8≤0}，则 A∩B＝')
doc.add_paragraph('A．[-2,1]　B．(1,4]　C．[-1,2)　D．(2,4]')
doc.add_paragraph('答案：B')

doc.add_paragraph('2．如图，在三棱锥 A-BCD 中，求直线 AB 与 CD 所成角的大小。')
doc.add_picture(fig, width=Inches(2.6))
doc.add_paragraph('A．30°　B．45°　C．60°　D．90°')
doc.add_paragraph('答案：C')
doc.add_paragraph('解析：建系后计算方向向量夹角。')

doc.add_paragraph('3．函数 f(x)=x³-3x 的单调递增区间是（　　）')
doc.add_paragraph('A．(-∞,-1)　B．(-1,1)　C．(1,+∞)　D．(-∞,-1) 与 (1,+∞)')
doc.add_paragraph('答案：D')

doc.add_paragraph('二、填空题：本题共 2 小题，每小题 5 分。')
doc.add_paragraph('4．从 7 人中选 2 人参加座谈会，至少 1 名女生的选法有______种。')
doc.add_paragraph('答案：15')

doc.add_paragraph('三、解答题：本题共 1 小题，共 12 分。')
doc.add_paragraph('5．（12分）在△ABC 中，角 A、B、C 的对边分别为 a、b、c，且 a=7，b=8，c=5。')
doc.add_paragraph('（1）求角 A 的大小；')
doc.add_paragraph('（2）求△ABC 的面积。')
doc.add_paragraph('第 1 页 共 2 页')

out = os.path.join(OUT, '示例试卷.docx')
doc.save(out)
print('生成：', out, os.path.getsize(out), 'bytes')
