## 1. Implementation
- [x] 1.1 docx-core: page-numbered TOC instruction, `pageReference` (PAGEREF) inline, `_Toc` table-of-contents bookmarks, validation
- [x] 1.2 Accept `{% toc page-numbers=true /%}`; lower bookmarks, tab and PAGEREF per entry; dot-leader right tab on the toc styles
- [x] 1.3 Source oracle: entry page numbers after a dot leader, the body paragraph holding each entry; PDF word check places requested entries on their printed page
- [x] 1.4 create: render rounds until the cached numbers match the render (at most three), the `tableOfContentsPages` PDF check, the no-render warning
- [x] 1.5 Table-of-contents check, read-back of PAGEREF results and `_Toc` bookmarks, certificate field, pull with page numbers
- [x] 1.6 `create --help`, README, CHANGELOG, registry, tests in their own files
