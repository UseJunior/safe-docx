import sys
from docx import Document

doc = Document()
p = doc.add_paragraph("In this Agreement, ")
p.add_run("Effective Date").underline = True
p.add_run(" means 1 January 2027 and ")
p.add_run("Purchase Price").underline = True
p.add_run(" means $1,000,000.")
doc.save(sys.argv[1])
