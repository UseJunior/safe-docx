import sys
from datetime import datetime, timezone
from docx import Document

doc = Document()
doc.add_paragraph("Mutual Non-Disclosure Agreement", style="Title")
doc.add_paragraph("The parties agree to keep each other's information confidential.")
props = doc.core_properties
props.title = "Mutual Non-Disclosure Agreement"
props.author = "Jane Roe"
props.created = datetime(2026, 12, 1, tzinfo=timezone.utc)
doc.save(sys.argv[1])
