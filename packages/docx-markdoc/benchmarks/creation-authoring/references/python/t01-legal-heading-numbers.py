import sys
from docx import Document
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls, qn

doc = Document()
numbering = doc.part.numbering_part.element
numbering.find(qn("w:num")).addprevious(parse_xml(
    f'<w:abstractNum {nsdecls("w")} w:abstractNumId="90"><w:multiLevelType w:val="multilevel"/>'
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="upperRoman"/><w:pStyle w:val="Heading1"/><w:lvlText w:val="ARTICLE %1"/><w:lvlJc w:val="left"/></w:lvl>'
    '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimalZero"/><w:pStyle w:val="Heading2"/><w:isLgl/><w:lvlText w:val="Section %1.%2"/><w:lvlJc w:val="left"/></w:lvl>'
    '</w:abstractNum>'))
numbering.append(parse_xml(f'<w:num {nsdecls("w")} w:numId="90"><w:abstractNumId w:val="90"/></w:num>'))

def numbered(text, style, level):
    p = doc.add_paragraph(text, style=style)
    numPr = p._p.get_or_add_pPr().get_or_add_numPr()
    numPr.get_or_add_ilvl().val = level
    numPr.get_or_add_numId().val = 90
    return p

doc.add_paragraph("Consulting Agreement", style="Title")
for article, sections in [("Definitions", ["Defined Terms"]), ("Services", ["Scope", "Standard of Care"]), ("Term", ["Duration"])]:
    numbered(article, "Heading 1", 0)
    for section in sections:
        numbered(section, "Heading 2", 1)
        doc.add_paragraph(f"Text of the {section.lower()} section.")
doc.save(sys.argv[1])
