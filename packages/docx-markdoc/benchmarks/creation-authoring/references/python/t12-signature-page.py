import sys
from docx import Document

doc = Document()
doc.add_paragraph("This Agreement is the entire agreement between the parties.")
doc.add_page_break()
for name in ["Jane Doe", "John Smith"]:
    doc.add_paragraph("______________________________")
    doc.add_paragraph(name)
    doc.add_paragraph("Date: December 1, 2026")
doc.save(sys.argv[1])
