import sys
from docx import Document
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls

doc = Document()
p = doc.add_paragraph("The Buyer will pay within ")
p._p.append(parse_xml(f'<w:del {nsdecls("w")} w:id="1" w:author="Jane Roe" w:date="2026-12-01T00:00:00Z"><w:r><w:delText>30</w:delText></w:r></w:del>'))
p._p.append(parse_xml(f'<w:ins {nsdecls("w")} w:id="2" w:author="Jane Roe" w:date="2026-12-01T00:00:00Z"><w:r><w:t>45</w:t></w:r></w:ins>'))
p.add_run(" days.")
doc.save(sys.argv[1])
