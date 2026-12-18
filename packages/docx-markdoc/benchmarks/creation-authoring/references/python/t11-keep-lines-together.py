import sys
from docx import Document

doc = Document()
p = doc.add_paragraph("The Seller shall indemnify the Buyer against all Losses. This includes reasonable legal fees. It applies to third-party claims. It survives Closing for two years.")
p.paragraph_format.keep_together = True
doc.save(sys.argv[1])
