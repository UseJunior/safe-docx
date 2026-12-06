import sys
from docx import Document

doc = Document()
p = doc.add_paragraph("Notice is given by ")
p.add_run("Acme Holdings").font.small_caps = True
p.add_run(" to ")
p.add_run("Beta Capital").font.small_caps = True
p.add_run(" under the Agreement.")
doc.save(sys.argv[1])
