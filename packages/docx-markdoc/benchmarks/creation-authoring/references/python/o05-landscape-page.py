import sys
from docx import Document
from docx.enum.section import WD_ORIENT
from docx.shared import Inches

doc = Document()
section = doc.sections[0]
section.orientation = WD_ORIENT.LANDSCAPE
section.page_width = Inches(11)
section.page_height = Inches(8.5)
doc.add_paragraph("Schedule of Payments", style="Title")
table = doc.add_table(rows=3, cols=3)
for r, row in enumerate([("Date", "Amount", "Payee"), ("1 Jan 2027", "$10,000", "Acme"), ("1 Feb 2027", "$10,000", "Acme")]):
    for c, value in enumerate(row):
        table.cell(r, c).text = value
doc.save(sys.argv[1])
