## 1. Implementation
- [x] 1.1 Admit `{% front-list %}` with a closed `tab` list (inches, default 1.5) and validate every entry: one TAB outside markup, a label and a title, one line
- [x] 1.2 Lower each entry to a left-aligned body paragraph with a left tab stop and a hanging indent at `tab`, its runs the label, a `w:tab` and the title
- [x] 1.3 Add tab stops to the layout token in the lowering and the read-back; read each entry's text and layout in the source oracle (its own default)
- [x] 1.4 `pull`: map each entry to its source line; edit in place, delete a line, and write an added entry-shaped paragraph into the adjacent front-list or a new one
- [x] 1.5 `create --help`, README, ECMA-376 registry entries for `w:tab` and `w:tabs`, tests in their own file
- [x] 1.6 Peer-review fixes: count `w:tab` runs in the layout token, refuse soft breaks inside an entry and `&#9;` separators, split a list around an entry with another tab, and replace a list retyped whole
