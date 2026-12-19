# -*- coding: utf-8 -*-
"""用 python-docx 打开，并把公式数出来（oMath 节点）"""
import sys
from docx import Document
from docx.oxml.ns import qn
d = Document(sys.argv[1])
body = d.element.body
ns = {'m': 'http://schemas.openxmlformats.org/officeDocument/2006/math'}
maths = body.findall('.//m:oMath', ns)
print("段落", len(d.paragraphs), "｜表格", len(d.tables), "｜图片", len(d.inline_shapes), "｜公式", len(maths))
# 打印第 3 段的 XML 片段看看公式结构
for p in d.paragraphs:
    if p.text.strip().startswith('1.'):
        xml = p._p.xml
        print("\n第 1 题的段落里有 oMath:", '<m:oMath' in xml)
        i = xml.find('<m:oMath')
        print(xml[i:i+260].replace('\n', ' '))
        break
