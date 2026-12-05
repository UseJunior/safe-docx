import sys
from docx import Document
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls, qn

doc = Document()
numbering = doc.part.numbering_part.element
numbering.find(qn("w:num")).addprevious(parse_xml(
    f'<w:abstractNum {nsdecls("w")} w:abstractNumId="92"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/></w:lvl></w:abstractNum>'))
numbering.append(parse_xml(f'<w:num {nsdecls("w")} w:numId="92"><w:abstractNumId w:val="92"/></w:num>'))

def section(title):
    p = doc.add_paragraph(style="Heading 2")
    numPr = p._p.get_or_add_pPr().get_or_add_numPr()
    numPr.get_or_add_ilvl().val = 0
    numPr.get_or_add_numId().val = 92
    return p

payment = section("Payment")
payment._p.append(parse_xml(f'<w:bookmarkStart {nsdecls("w")} w:id="1" w:name="Payment"/>'))
payment.add_run("Payment")
payment._p.append(parse_xml(f'<w:bookmarkEnd {nsdecls("w")} w:id="1"/>'))
doc.add_paragraph("The Client will pay each invoice within thirty days.")
section("Termination").add_run("Termination")
p = doc.add_paragraph("Either party may terminate if the other breaches Section ")
for xml in ['<w:r {0}><w:fldChar w:fldCharType="begin"/></w:r>', '<w:r {0}><w:instrText xml:space="preserve"> REF Payment \\r \\h </w:instrText></w:r>',
            '<w:r {0}><w:fldChar w:fldCharType="separate"/></w:r>', '<w:r {0}><w:t>1.</w:t></w:r>', '<w:r {0}><w:fldChar w:fldCharType="end"/></w:r>']:
    p._p.append(parse_xml(xml.format(nsdecls("w"))))
p.add_run(".")
doc.save(sys.argv[1])
