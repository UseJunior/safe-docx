import sys
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH

doc = Document()
for line in ["Smith & Partners LLP", "100 Main Street", "Springfield, IL 62701"]:
    doc.add_paragraph(line).alignment = WD_ALIGN_PARAGRAPH.RIGHT
doc.add_paragraph("Dear Ms. Jones, we write to confirm the terms of our engagement.")
doc.save(sys.argv[1])
