import sys
from docx import Document
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls

doc = Document()
p = doc.add_paragraph("The Court has ordered that this notice be filed under seal.")
p._p.append(parse_xml(
    f'<w:r {nsdecls("w")} xmlns:v="urn:schemas-microsoft-com:vml"><w:pict>'
    '<v:shape id="box1" type="#_x0000_t202" style="position:absolute;margin-left:350pt;margin-top:0;width:120pt;height:30pt;mso-position-horizontal-relative:margin;mso-position-vertical-relative:page">'
    '<v:textbox><w:txbxContent><w:p><w:r><w:t>Filed under seal</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r>'))
doc.save(sys.argv[1])
