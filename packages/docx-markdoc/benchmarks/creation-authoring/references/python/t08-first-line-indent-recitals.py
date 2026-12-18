import sys
from docx import Document
from docx.shared import Inches

doc = Document()
for text in ["WHEREAS, the Seller owns the Assets;", "WHEREAS, the Buyer wishes to buy the Assets; and", "WHEREAS, the parties wish to set out the terms of the sale."]:
    doc.add_paragraph(text).paragraph_format.first_line_indent = Inches(0.5)
doc.save(sys.argv[1])
