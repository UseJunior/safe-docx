import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OOXML } from '@usejunior/docx-core';
import { buildDocxFromBodyXml, buildDocxWithAncillaryParts } from '../../docx-core/src/testing/ooxml-fixtures.js';
import { compileMarkdoc } from './compile.js';
import { importDocxToMarkdoc } from './import.js';
import { requireMarkdoc } from './markdoc.js';
import type { SourceParagraph } from './types.js';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const EDIT_TAG = /\{% (?:before|after|change|replace-source|delete-source|insert-before|insert-after|insert-table-rows|insert-table-column|delete-table-row)(?![\w-])/u;
/** Every README example that edits an imported document. */
const examples = Array.from(readme.matchAll(/^```markdoc\n([\s\S]*?)^```$/gmu), (match) => match[1]!)
  .filter((example) => EDIT_TAG.test(example));

const run = (text: string, properties = '') => `<w:r>${properties && `<w:rPr>${properties}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (runs: string, properties = '') => `<w:p>${properties && `<w:pPr>${properties}</w:pPr>`}${runs}</w:p>`;
const table = (rows: string[][]) => '<w:tbl><w:tblPr><w:tblW w:w="4800" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>'
  + rows.map((cells) => `<w:tr>${cells.map((text) => `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${paragraph(run(text))}</w:tc>`).join('')}</w:tr>`).join('')
  + '</w:tbl>';
const body = (bodyXml: string) => () => buildDocxFromBodyXml(bodyXml);
const page = '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';
const HEADER_PART = 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml';
const HEADER_RELATIONSHIP = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header';

interface Context {
  /** Text only this example holds. */
  example: string;
  source: () => Promise<Buffer>;
  /** The source text of the paragraph each placeholder bookmark stands for. */
  anchors: Record<string, string>;
  /** For an example that shows an after state alone: the before state of its edit. */
  before?: string;
}

const contexts: Context[] = [
  {
    example: 'edit="update-entity-name"',
    source: body(paragraph(run('The Old Name.'))),
    anchors: { '_bk_...': 'The Old Name.' },
  },
  {
    example: 'edit="update-date"',
    source: () => buildDocxWithAncillaryParts({
      bodyXml: paragraph(run('Body.')),
      sectPrXml: `<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/>${page}</w:sectPr>`,
      relationships: [{ id: 'rIdHeader', type: HEADER_RELATIONSHIP, target: 'header1.xml' }],
      parts: [{
        path: 'word/header1.xml', contentType: HEADER_PART,
        xml: `<w:hdr xmlns:w="${OOXML.W_NS}">${paragraph(run('Draft of September 17, 2026'), '<w:pStyle w:val="Header"/>')}</w:hdr>`,
      }],
    }),
    anchors: { '_bk_…': 'Draft of September 17, 2026' },
  },
  {
    example: 'edit="revise-provision"',
    source: body(paragraph(run('The original paragraph.'))),
    anchors: { '_bk_...': 'The original paragraph.' },
  },
  {
    example: 'Dates: {% run-format',
    source: body(paragraph(run('Dates: open.'))),
    anchors: { '_bk_...': 'Dates: open.' },
    before: 'Dates: open.',
  },
  {
    example: 'Status: {% retain-format',
    source: body(paragraph(run('Status: ') + run('Complete', '<w:highlight w:val="yellow"/>'))),
    anchors: { '_bk_...': 'Status: Complete' },
    before: 'Status: Complete',
  },
  {
    example: 'edit="add-item"',
    source: body(paragraph(run('The current item.'), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="7"/></w:numPr>') + paragraph(run('Tail.'))),
    anchors: { _bk_current_item: 'The current item.' },
  },
  {
    example: 'edit="add-inventory"',
    source: body(table([['Inventory', 'Status'], ['Obsolete', 'Closed']]) + paragraph(run('Tail.'))),
    anchors: { _bk_inventory: 'Inventory', _bk_obsolete: 'Obsolete' },
  },
  {
    example: 'edit="responses"',
    source: () => buildDocxWithAncillaryParts({
      bodyXml: table([['Inventory', 'Status'], ['Widgets', 'Open']]) + paragraph(run('Tail.')),
      sectPrXml: `<w:sectPr>${page}</w:sectPr>`,
    }),
    anchors: { _bk_inventory: 'Inventory' },
  },
  {
    example: 'edit="revise-defined-term"',
    source: body(paragraph(run('The ') + run('Defined Term', '<w:b/>') + run(' applies.'))),
    anchors: { '_bk_...': 'The Defined Term applies.' },
  },
  {
    example: 'edit="blank-date"',
    source: body(paragraph(run('2026-08-12'))),
    anchors: { '_bk_...': '2026-08-12' },
  },
];

const attributes = (source: SourceParagraph) =>
  `${source.story === undefined ? '' : `story="${source.story}" `}id="${source.id}" fingerprint="${source.fingerprint}" style="${source.style}"`;

/**
 * The example as a reader would use it: only the placeholder identities change
 * to those of the imported document; tags, layout and text stay as printed.
 */
function applied(example: string, context: Context, markdoc: string): string {
  const { scaffold, storyScaffold = [] } = requireMarkdoc(markdoc);
  // The import already declares its source and stories.
  let edit = example.replace(/^\{% (?:source|story) .*\/%\}\n+/gmu, '');
  let base = markdoc;
  if (context.before !== undefined) {
    edit = `{% change id="_bk_..." fingerprint="..." style="Normal" edit="edit" format="inherit-source-paragraph" %}\n{% before %}\n${context.before}\n{% /before %}\n${edit}{% /change %}\n`;
  }
  for (const [placeholder, text] of Object.entries(context.anchors)) {
    const source = [...scaffold, ...storyScaffold].find((candidate) => candidate.originalText === text);
    if (!source) throw new Error(`No imported paragraph reads ${JSON.stringify(text)}.`);
    const replaced = edit.replace(/(\{% change )(?:story="[^"]*" )?id="([^"]*)" fingerprint="[^"]*" style="[^"]*"/u,
      (tag, open: string, id: string) => id === placeholder ? `${open}${attributes(source)}` : tag);
    if (replaced !== edit) base = base.replace(`{% para ${attributes(source)} %}\n${text}\n{% /para %}\n`, '');
    edit = replaced.replaceAll(`"${placeholder}"`, `"${source.id}"`);
  }
  expect(edit, 'a placeholder is left').not.toMatch(/_bk_(?:\.\.\.|…|current_item|inventory|obsolete)/u);
  return `${base}\n${edit}`;
}

/** @see https://github.com/UseJunior/safe-docx/issues/1975 */
describe('README edit examples', () => {
  it('has one context for each example', () => {
    expect(examples.map((example) => contexts.filter((context) => example.includes(context.example)).map((context) => context.example)))
      .toEqual(contexts.map((context) => [context.example]));
  });

  it.each(contexts)('compiles $example as printed', async (context) => {
    const example = examples.find((candidate) => candidate.includes(context.example))!;
    const imported = await importDocxToMarkdoc(await context.source());
    const result = await compileMarkdoc(imported.anchoredSource, applied(example, context, imported.markdoc));
    expect(result.certificate.passed).toBe(true);
    expect(result.ir.operations.length).toBeGreaterThan(0);
  });
});
