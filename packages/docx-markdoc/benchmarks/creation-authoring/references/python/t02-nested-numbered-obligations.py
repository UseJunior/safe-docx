import sys
from docx import Document

doc = Document()
doc.add_paragraph("The Recipient shall:")
doc.add_paragraph("keep the Confidential Information secret;", style="List Number")
doc.add_paragraph("use the Confidential Information only to evaluate the Transaction, and in particular:", style="List Number")
doc.add_paragraph("make no copies; and", style="List Number 2")
doc.add_paragraph("store it securely;", style="List Number 2")
doc.add_paragraph("return it on request.", style="List Number")
doc.save(sys.argv[1])
