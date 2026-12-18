import sys
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH

doc = Document()
doc.add_paragraph("Notice of Stock Issuance", style="Title")
doc.add_paragraph("The Company has issued 1,000 shares of Common Stock to the Holder.")
legend = doc.add_paragraph()
legend.add_run("THE SHARES HAVE NOT BEEN REGISTERED UNDER THE SECURITIES ACT OF 1933 AND MAY NOT BE TRANSFERRED WITHOUT REGISTRATION OR AN EXEMPTION.").bold = True
legend.alignment = WD_ALIGN_PARAGRAPH.CENTER
doc.save(sys.argv[1])
