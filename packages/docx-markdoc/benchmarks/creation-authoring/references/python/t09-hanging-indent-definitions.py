import sys
from docx import Document
from docx.shared import Inches

doc = Document()
doc.add_paragraph("Definitions", style="Heading 1")
for term, meaning in [("Affiliate", "a controlled person."), ("Business Day", "a weekday."), ("Losses", "all losses and costs.")]:
    p = doc.add_paragraph()
    p.add_run(f'"{term}"').bold = True
    p.add_run(f" means {meaning}")
    p.paragraph_format.left_indent = Inches(1)
    p.paragraph_format.first_line_indent = Inches(-0.5)
doc.save(sys.argv[1])
