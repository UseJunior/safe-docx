import sys
from docx import Document
from docx.enum.section import WD_SECTION
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls

def page_field(paragraph):
    paragraph._p.append(parse_xml(f'<w:fldSimple {nsdecls("w")} w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>'))

doc = Document()
doc.add_paragraph("This Agreement is made between the parties.")
page_field(doc.sections[0].footer.paragraphs[0])
exhibit = doc.add_section(WD_SECTION.NEW_PAGE)
exhibit.footer.is_linked_to_previous = False
footer = exhibit.footer.paragraphs[0]
footer.add_run("Exhibit A - ")
page_field(footer)
exhibit._sectPr.append(parse_xml(f'<w:pgNumType {nsdecls("w")} w:start="1"/>'))
doc.add_paragraph("Exhibit A", style="Heading 1")
doc.add_paragraph("Form of Notice.")
doc.save(sys.argv[1])
