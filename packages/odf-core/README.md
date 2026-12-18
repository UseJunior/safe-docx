# @usejunior/odf-core

Open and edit `.odt` documents with `OdfArchive` and `OdfDocument`. Use
`compareOdf` for tracked changes and `validateOdfArchiveSafety` to check an
archive before processing it.

## Creating an ODT

Generate a DOCX with [`generateDocx(spec)`](../docx-core/README.md), then call
`convertDocxToOdt`. Inspect the conversion's lossiness entries before using
the output. The package does not currently export `generateOdt(spec)`. A
native ODT compiler would need its own schema mapping, fidelity guarantees,
validation and parity contract for `DocumentSpec`.
