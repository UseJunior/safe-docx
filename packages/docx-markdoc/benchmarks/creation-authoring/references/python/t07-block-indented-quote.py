import sys
from docx import Document
from docx.shared import Inches

doc = Document()
doc.add_paragraph("For this Agreement, \"affiliate\" has the meaning given in the statute, which reads:")
doc.add_paragraph("An affiliate of a person is a person that controls, is controlled by, or is under common control with that person.").paragraph_format.left_indent = Inches(1)
doc.save(sys.argv[1])
