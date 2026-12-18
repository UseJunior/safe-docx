import sys
from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.shared import Pt

doc = Document()
style = doc.styles.add_style("Clause Body", WD_STYLE_TYPE.PARAGRAPH)
style.base_style = doc.styles["Normal"]
style.font.name = "Georgia"
style.font.size = Pt(11)
style.paragraph_format.space_after = Pt(6)
doc.add_paragraph("1. The Supplier shall deliver the Goods on the Delivery Date.", style="Clause Body")
doc.add_paragraph("2. The Buyer shall pay the Price within thirty days of delivery.", style="Clause Body")
doc.save(sys.argv[1])
