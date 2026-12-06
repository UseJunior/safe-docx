import sys
from docx import Document

doc = Document()
doc.add_paragraph("IN WITNESS WHEREOF, the parties have executed this Agreement as of the date first written above.").paragraph_format.keep_with_next = True
doc.add_paragraph("______________________________").paragraph_format.keep_with_next = True
doc.add_paragraph("Jane Doe")
doc.save(sys.argv[1])
