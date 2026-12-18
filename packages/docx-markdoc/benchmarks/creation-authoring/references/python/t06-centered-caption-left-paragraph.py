import sys
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH

doc = Document()
doc.add_paragraph("ACTION BY UNANIMOUS WRITTEN CONSENT OF THE BOARD OF DIRECTORS").alignment = WD_ALIGN_PARAGRAPH.CENTER
doc.add_paragraph("RESOLVED, that the Company is authorised to enter into the Loan Agreement.").alignment = WD_ALIGN_PARAGRAPH.LEFT
doc.save(sys.argv[1])
