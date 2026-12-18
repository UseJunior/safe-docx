import sys
from docx import Document

doc = Document()
doc.add_paragraph("Dear Sir, we have reviewed the documents you sent.")
section = doc.sections[0]
section.different_first_page_header_footer = True
section.header.paragraphs[0].text = "Draft - Subject to Review"
doc.save(sys.argv[1])
