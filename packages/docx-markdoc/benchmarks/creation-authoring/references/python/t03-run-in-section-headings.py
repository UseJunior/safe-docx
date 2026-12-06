import sys
from docx import Document
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls, qn

doc = Document()
numbering = doc.part.numbering_part.element
numbering.find(qn("w:num")).addprevious(parse_xml(
    f'<w:abstractNum {nsdecls("w")} w:abstractNumId="91"><w:multiLevelType w:val="multilevel"/>'
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/></w:lvl>'
    '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimalZero"/><w:isLgl/><w:suff w:val="space"/><w:lvlText w:val="%1.%2"/><w:lvlJc w:val="left"/></w:lvl>'
    '</w:abstractNum>'))
numbering.append(parse_xml(f'<w:num {nsdecls("w")} w:numId="91"><w:abstractNumId w:val="91"/></w:num>'))
doc.add_paragraph("Article 1. Engagement", style="Heading 1")
for heading, text in [("Engagement", "The Client engages the Firm to advise on the acquisition."), ("Fees", "The Client will pay the Firm's fees monthly.")]:
    p = doc.add_paragraph()
    numPr = p._p.get_or_add_pPr().get_or_add_numPr()
    numPr.get_or_add_ilvl().val = 1
    numPr.get_or_add_numId().val = 91
    p.add_run(heading).bold = True
    p.add_run(f". {text}")
doc.save(sys.argv[1])
