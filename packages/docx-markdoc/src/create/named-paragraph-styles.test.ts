import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect } from 'vitest';
import { parseXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { creationGrammarHelp } from '../cli-help.js';
import { lintCreationSource, runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc, type CreationCertificate } from './create.js';
import { lowerCreationMarkdoc, type CreationLowering } from './lower.js';
import { projectSourceText } from './oracle.js';
import { namedStyleReadback, readCreatedDocx } from './readback.js';
import { pullCreationEdits } from './pull.js';

const TEST_FEATURE = 'add-created-named-paragraph-styles';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1712 named paragraph styles from the style profile',
    severity: 'critical',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.3.1.27' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** The issue's profile: a hanging-indent definition style, and a style the source never uses. */
const PROFILE = {
  paragraphStyles: {
    Definition: { basedOn: 'Normal', indentLeftIn: 0.5, indentHangingIn: 0.5 },
    'Recital Text': { align: 'left' },
  },
};

const AGREEMENT = [
  '# Sample Services Agreement',
  '',
  '{% paragraph-layout style="Definition" %}',
  '"Services" means the services described in a statement of work.',
  '',
  '"Term" has the meaning given in the order form.',
  '{% /paragraph-layout %}',
  '',
  'The Supplier shall perform the Services during the Term.',
  '',
].join('\n');

type ParagraphShape = { text: string; style?: string; jc?: string; ind?: Record<string, string>; keepNext: boolean };

const elements = (parent: Element | undefined, name: string): Element[] => (parent ? Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === name) : []);
const attributesOf = (element: Element | undefined): Record<string, string> | undefined => (element ? Object.fromEntries(Array.from(element.attributes).filter((attribute) => attribute.namespaceURI === W).map((attribute) => [attribute.localName, attribute.value])) : undefined);

/** Every body paragraph's style, direct w:jc, w:ind and w:keepNext, with its text, read from the DOCX through the DOM. */
async function bodyParagraphs(docx: Buffer): Promise<ParagraphShape[]> {
  const document = parseXml(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'));
  const body = document.getElementsByTagNameNS(W, 'body')[0]!;
  return elements(body, 'p').map((paragraph) => {
    const pPr = elements(paragraph, 'pPr')[0];
    const style = elements(pPr, 'pStyle')[0]?.getAttributeNS(W, 'val');
    const jc = elements(pPr, 'jc')[0]?.getAttributeNS(W, 'val');
    const ind = attributesOf(elements(pPr, 'ind')[0]);
    return {
      text: Array.from(paragraph.getElementsByTagNameNS(W, 't')).map((t) => t.textContent ?? '').join(''),
      ...(style ? { style } : {}),
      ...(jc ? { jc } : {}),
      ...(ind ? { ind } : {}),
      keepNext: elements(pPr, 'keepNext').length > 0,
    };
  });
}

type StyleShape = { type: string | null; name?: string; basedOn?: string; next?: string; pPr: Record<string, Record<string, string>>; rPr: boolean };

/** One w:style of word/styles.xml by its ID, with each w:pPr child's attributes, read through the DOM. */
async function styleOf(docx: Buffer, styleId: string): Promise<StyleShape | undefined> {
  const styles = parseXml(await (await JSZip.loadAsync(docx)).file('word/styles.xml')!.async('string'));
  const style = Array.from(styles.getElementsByTagNameNS(W, 'style')).find((candidate) => candidate.getAttributeNS(W, 'styleId') === styleId);
  if (!style) return undefined;
  const value = (name: string) => elements(style, name)[0]?.getAttributeNS(W, 'val') ?? undefined;
  const pPr = elements(style, 'pPr')[0];
  return {
    type: style.getAttributeNS(W, 'type'),
    ...(value('name') ? { name: value('name') } : {}),
    ...(value('basedOn') ? { basedOn: value('basedOn') } : {}),
    ...(value('next') ? { next: value('next') } : {}),
    pPr: Object.fromEntries((pPr ? Array.from(pPr.childNodes).filter((node): node is Element => node.nodeType === 1) : []).map((child) => [child.localName, attributesOf(child) ?? {}])),
    rPr: elements(style, 'rPr').length > 0,
  };
}

async function failure(source: string, profile: unknown = PROFILE): Promise<{ code?: string; message: string; details?: unknown } | undefined> {
  return createDocumentFromMarkdoc(source, { profile }).then(() => undefined, (error: { code?: string; message: string; details?: unknown }) => error);
}

async function editDocument(docx: Buffer, change: (xml: string) => string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  zip.file('word/document.xml', change(await zip.file('word/document.xml')!.async('string')));
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** The w:p element whose text run holds `text`. */
function paragraphHolding(xml: string, text: string): string {
  const at = xml.indexOf(text);
  if (at === -1 || xml.indexOf(text, at + 1) !== -1) throw new Error(`exactly one paragraph must hold ${text}`);
  const start = xml.lastIndexOf('<w:p>', at);
  return xml.slice(start, xml.indexOf('</w:p>', at) + '</w:p>'.length);
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Traceability: named paragraph styles in created documents', () => {
  test.openspec('[SDX-MDOC-PARASTYLE-01] a named style is declared in styles.xml and applied by pStyle')(
    'Scenario: a named style is declared in styles.xml and applied by pStyle',
    async () => {
      const created = await createDocumentFromMarkdoc(AGREEMENT, { profile: PROFILE });
      expect(created.certificate.passed).toBe(true);

      // 0.5 inch is 720 twips; the style is based on Normal, as the profile asks, and names no next style.
      expect(await styleOf(created.docx, 'Definition')).toEqual({
        type: 'paragraph', name: 'Definition', basedOn: 'Normal', pPr: { ind: { left: '720', hanging: '720' } }, rPr: false,
      });
      // A style the source never uses is declared too, so a reader can apply it in Word; its ID drops the space.
      expect(await styleOf(created.docx, 'RecitalText')).toEqual({
        type: 'paragraph', name: 'Recital Text', basedOn: 'BodyText', pPr: { jc: { val: 'left' } }, rPr: false,
      });

      const paragraphs = await bodyParagraphs(created.docx);
      // Each definition carries the style and no direct indent; the plain paragraph stays in Body Text.
      expect(paragraphs.filter((paragraph) => paragraph.style === 'Definition')).toEqual([
        { text: '"Services" means the services described in a statement of work.', style: 'Definition', keepNext: false },
        { text: '"Term" has the meaning given in the order form.', style: 'Definition', keepNext: false },
      ]);
      expect(paragraphs.find((paragraph) => paragraph.text.startsWith('The Supplier'))).toEqual({ text: expect.any(String), style: 'BodyText', keepNext: false });
      expect(paragraphs.some((paragraph) => paragraph.ind !== undefined)).toBe(false);

      expect(created.certificate.checks.readback).toMatchObject({ passed: true, layouts: { paragraphs: 2, negativeControlDetected: true } });
      expect(created.certificate.checks.roundTrip.paragraphLayout).toEqual({
        passed: true,
        paragraphs: { expected: 2, actual: 2 },
        mismatches: [],
        negativeControls: { changedLayout: true, droppedParagraph: true, movedLayout: true },
      });
      // Both named styles, Normal and Body Text, which they are based on, and the document defaults under them.
      expect(created.certificate.checks.styles).toEqual({ passed: true, styles: 5, mismatches: [], negativeControlDetected: true });
      // The source oracle reads the style name straight from the tag.
      expect(projectSourceText(AGREEMENT).body.map((entry) => entry.layout ?? null)).toEqual([null, 'pStyle=Definition', 'pStyle=Definition', null]);
      expect(created.certificate.profile.paragraphStyles).toEqual(PROFILE.paragraphStyles);

      // Without paragraphStyles, styles.xml and the certificate are what they were: no named-style check is recorded.
      const plain = await createDocumentFromMarkdoc('Text.\n', { profile: { paragraphStyles: {} } });
      expect(plain.certificate.checks.styles).toBeUndefined();
      expect(plain.certificate.profile).not.toHaveProperty('paragraphStyles');
      expect(plain.docx.equals((await createDocumentFromMarkdoc('Text.\n')).docx)).toBe(true);

      const help = creationGrammarHelp().join('\n');
      expect(help).toContain('keep-with-next, keep-lines, style)');
      expect(help).toContain('style="<name>" (a paragraph style the style profile defines under paragraphStyles, written as w:pStyle');
    },
  );

  test.openspec('[SDX-MDOC-PARASTYLE-02] direct attributes override a named style and the style vocabulary is complete')(
    'Scenario: direct attributes override a named style and the style vocabulary is complete',
    async () => {
      const profile = {
        paragraphStyles: {
          Definition: { align: 'justify', indentLeftIn: 0.5, indentFirstIn: 0.25, spacingBeforePt: 6, spacingAfterPt: 0, keepWithNext: true, keepLines: true },
          Clause: { indentLeftIn: 1, indentHangingIn: 0.5, keepWithNext: false },
        },
      };
      const source = [
        '{% paragraph-layout style="Definition" %}Alpha means the first letter.{% /paragraph-layout %}',
        '',
        '{% paragraph-layout style="Clause" indent-left=1.5 keep-with-next=true %}(a) Beta overrides its style.{% /paragraph-layout %}',
        '',
        'Gamma.',
        '',
      ].join('\n');
      const created = await createDocumentFromMarkdoc(source, { profile });
      expect(created.certificate.passed).toBe(true);
      // Every key of the vocabulary, in twips (6 pt is 120), based on Body Text by default.
      expect(await styleOf(created.docx, 'Definition')).toEqual({
        type: 'paragraph', name: 'Definition', basedOn: 'BodyText',
        pPr: { keepNext: {}, keepLines: {}, spacing: { before: '120', after: '0' }, ind: { left: '720', firstLine: '360' }, jc: { val: 'both' } },
        rPr: false,
      });
      // keepWithNext=false writes nothing.
      expect((await styleOf(created.docx, 'Clause'))?.pPr).toEqual({ ind: { left: '1440', hanging: '720' } });

      const paragraphs = await bodyParagraphs(created.docx);
      expect(paragraphs[0]).toEqual({ text: 'Alpha means the first letter.', style: 'Definition', keepNext: false });
      // The tag's own attributes stay direct, over the style.
      expect(paragraphs[1]).toEqual({ text: '(a) Beta overrides its style.', style: 'Clause', ind: { left: '2160' }, keepNext: true });
      expect(created.certificate.checks.roundTrip.paragraphLayout?.passed).toBe(true);
      expect(projectSourceText(source).body.map((entry) => entry.layout ?? null)).toEqual(['pStyle=Definition', 'pStyle=Clause ind.left=2160 keepNext', null]);

      // A section ending on a paragraph whose style inherits Body Text's justification puts its break in its own paragraph.
      const sections = '{% paragraph-layout style="Clause" %}First section.{% /paragraph-layout %}\n\n{% section /%}\n\nSecond section.\n';
      const lowered = lowerCreationMarkdoc(sections, profile);
      expect(lowered.spec.sections[0]!.breakPlacement).toBe('ownParagraph');
      expect(lowerCreationMarkdoc(sections, { ...profile, justify: false }).spec.sections[0]!.breakPlacement).toBe('lastParagraph');
      expect((await createDocumentFromMarkdoc(sections, { profile })).certificate.passed).toBe(true);

      // After a table, a style's own space before stands; a style without one takes the house spacing there.
      const table = '{% table %}\n| A | B |\n|---|---|\n| 1 | 2 |\n{% /table %}\n\n';
      const afterTable = (style: string) => lowerCreationMarkdoc(`${table}{% paragraph-layout style="${style}" %}After the table.{% /paragraph-layout %}\n`, profile)
        .spec.sections[0]!.blocks.find((block) => block.kind === 'paragraph');
      expect(afterTable('Definition')).not.toHaveProperty('spacing');
      expect(afterTable('Clause')).toMatchObject({ spacing: { beforeTwips: 160 } });
      expect((await createDocumentFromMarkdoc(`${table}{% paragraph-layout style="Definition" %}After the table.{% /paragraph-layout %}\n`, { profile })).certificate.passed).toBe(true);
    },
  );

  test.openspec('[SDX-MDOC-PARASTYLE-03] an unknown style name or an indent conflict with the style fails before any output')(
    'Scenario: an unknown style name or an indent conflict with the style fails before any output',
    async () => {
      const layout = (attributes: string) => `{% paragraph-layout ${attributes} %}Text.{% /paragraph-layout %}\n`;
      const cases: Array<[string, unknown, string, RegExp]> = [
        [layout('style="Defined Term"'), PROFILE, 'UNKNOWN_PARAGRAPH_STYLE', /style="Defined Term" is not a paragraph style the style profile defines; it defines "Definition" and "Recital Text"/u],
        [layout('style="definition"'), PROFILE, 'UNKNOWN_PARAGRAPH_STYLE', /did you mean "Definition"\?/u],
        [layout('style="RecitalText"'), PROFILE, 'UNKNOWN_PARAGRAPH_STYLE', /did you mean "Recital Text"\?/u],
        [layout('style="Definition"'), {}, 'UNKNOWN_PARAGRAPH_STYLE', /the style profile defines no paragraphStyles/u],
        [layout('style=3'), PROFILE, 'INVALID_PARAGRAPH_LAYOUT', /style must be a quoted style name, got 3/u],
        [layout('style="Definition" indent-first=0.5'), PROFILE, 'INVALID_PARAGRAPH_LAYOUT', /cannot combine indent-first and indent-hanging \(from style "Definition"\)/u],
        [layout('style="Definition" indent-left=0.25'), PROFILE, 'INVALID_PARAGRAPH_LAYOUT', /indent-hanging="0\.5" \(from style "Definition"\) needs an indent-left of at least "0\.5", not "0\.25"/u],
        [layout('style="Recital Text" indent-hanging=0.5'), PROFILE, 'INVALID_PARAGRAPH_LAYOUT', /indent-hanging="0\.5" needs an indent-left of at least "0\.5", so/u],
      ];
      const directory = await mkdtemp(path.join(tmpdir(), 'named-styles-'));
      directories.push(directory);
      const profilePath = path.join(directory, 'profile.json');
      await writeFile(profilePath, JSON.stringify(PROFILE));
      for (const [index, [source, profile, code, message]] of cases.entries()) {
        const error = await failure(source, profile);
        expect(error?.code, source).toBe(code);
        expect(error?.message, source).toMatch(message);
        // The CLI runs below read PROFILE from its file; the profile without paragraphStyles is covered above.
        if (profile !== PROFILE) continue;
        // validate --create fails the same way, and create writes nothing.
        const sourcePath = path.join(directory, `case-${index}.mdoc`);
        await writeFile(sourcePath, source);
        await expect(lintCreationSource(sourcePath, { profilePath }), source).rejects.toMatchObject({ code, message: expect.stringMatching(message) });
        const output = path.join(directory, `out-${index}`);
        await expect(runCreateCommand([sourcePath, output, '--no-pdf', '--style-profile', profilePath]), source).rejects.toMatchObject({ code });
        await expect(readdir(output)).rejects.toMatchObject({ code: 'ENOENT' });
      }
      // The same source passes under the profile that defines the style.
      const sourcePath = path.join(directory, 'ok.mdoc');
      await writeFile(sourcePath, layout('style="Definition" indent-left=1'));
      await expect(lintCreationSource(sourcePath, { profilePath })).resolves.toMatchObject({ valid: true });
      // pStyle, an OOXML name, is taken for style.
      expect((await failure(layout('pStyle="Definition"')))?.message).toMatch(/did you mean style\? style is the name of a paragraph style/u);
    },
  );

  test.openspec('[SDX-MDOC-PARASTYLE-04] a malformed paragraphStyles profile fails closed')(
    'Scenario: a malformed paragraphStyles profile fails closed',
    async () => {
      const cases: Array<[unknown, RegExp]> = [
        [[], /paragraphStyles must be an object/u],
        [{ 'Body Text': {} }, /"Body Text" is a style create or Word already defines/u],
        [{ BodyText: {} }, /"BodyText" is a style create or Word already defines/u],
        [{ normal: {} }, /"normal" is a style create or Word already defines/u],
        [{ 'Heading 3': {} }, /"Heading 3" is a style create or Word already defines/u],
        [{ TOC4: {} }, /"TOC4" is a style create or Word already defines/u],
        [{ 'Footnote Text': {} }, /"Footnote Text" is a style create or Word already defines/u],
        [{ '1st Level': {} }, /must be letters and digits, starting with a letter/u],
        [{ 'Two  Spaces': {} }, /must be letters and digits/u],
        [{ 'Defined-Term': {} }, /must be letters and digits/u],
        [{ [`D${'x'.repeat(40)}`]: {} }, /at most 40 characters/u],
        [{ Definition: {}, definition: {} }, /"definition" is the same style name or ID as another profile style/u],
        [{ 'Recital Text': {}, RecitalText: {} }, /"RecitalText" is the same style name or ID/u],
        [{ Definition: 1 }, /paragraphStyles\.Definition must be an object/u],
        [{ Definition: { indentRightIn: 0.5 } }, /unknown key 'indentRightIn'; a paragraph style admits basedOn, align/u],
        [{ Definition: { indentLeftIn: 720 } }, /indentLeftIn must be one of 0\.25 to 6\.5 in steps of 0\.25 \(inches\), got 720/u],
        [{ Definition: { indentLeftIn: '0.5' } }, /indentLeftIn must be one of .* got "0\.5"/u],
        [{ Definition: { indentLeftIn: 0.25, indentHangingIn: 0.5 } }, /indentHangingIn 0\.5 needs an indentLeftIn of at least 0\.5/u],
        [{ Definition: { indentFirstIn: 0.5, indentHangingIn: 0.5, indentLeftIn: 1 } }, /cannot combine indentFirstIn and indentHangingIn/u],
        [{ Definition: { basedOn: 'Quote' } }, /basedOn must be "Body Text" or "Normal", got "Quote"/u],
        [{ Definition: { align: 'both' } }, /align must be one of left, center, right, justify, got "both"/u],
        [{ Definition: { spacingAfterPt: 73 } }, /spacingAfterPt must be a number of points from 0 to 72/u],
        [{ Definition: { spacingBeforePt: -1 } }, /spacingBeforePt must be a number of points/u],
        [{ Definition: { keepLines: 'yes' } }, /keepLines must be true or false/u],
      ];
      for (const [paragraphStyles, message] of cases) {
        const error = await failure('Text.\n', { paragraphStyles });
        expect(error?.code, JSON.stringify(paragraphStyles)).toBe('INVALID_CREATION_PROFILE');
        expect(error?.message, JSON.stringify(paragraphStyles)).toMatch(message);
      }
    },
  );

  test.openspec('[SDX-MDOC-PARASTYLE-05] verification fails when a named style is lost or changed')(
    'Scenario: verification fails when a named style is lost or changed',
    async () => {
      const certificateOf = async (transformLowering: (lowering: CreationLowering) => CreationLowering) => {
        const error = await createDocumentFromMarkdoc(AGREEMENT, { profile: PROFILE, transformLowering }).then(() => undefined, (caught: { code?: string; details?: unknown }) => caught);
        expect(error?.code).toBe('CREATION_VERIFICATION_FAILED');
        return error!.details as CreationCertificate;
      };

      // The first definition written in Body Text.
      const unstyled = await certificateOf((lowering) => {
        const spec = structuredClone(lowering.spec);
        const paragraph = spec.sections[0]!.blocks.find((block) => block.kind === 'paragraph' && block.styleId === 'Definition');
        if (paragraph?.kind !== 'paragraph') throw new Error('no Definition paragraph');
        paragraph.styleId = 'BodyText';
        return { ...lowering, spec };
      });
      expect(unstyled.checks.readback.passed).toBe(false);
      expect(unstyled.checks.readback.detail).toContain('paragraph 2 layout: expected "pStyle=Definition", read null');
      expect(unstyled.checks.roundTrip.paragraphLayout?.mismatches[0]).toMatchObject({
        paragraph: 2,
        expected: expect.stringMatching(/^pStyle=Definition \| "Services" means/u),
        actual: expect.stringMatching(/^no layout \| "Services" means/u),
      });

      // The style's definition loses its hanging indent: only the named-style check, which reads the profile, sees it.
      const changed = await certificateOf((lowering) => {
        const spec = structuredClone(lowering.spec);
        const style = spec.styles!.find((candidate) => candidate.styleId === 'Definition')!;
        style.paragraph = { indent: { leftTwips: 720 } };
        return { ...lowering, spec };
      });
      expect(changed.checks.readback.passed).toBe(true);
      expect(changed.checks.styles).toMatchObject({
        passed: false,
        negativeControlDetected: true,
        mismatches: [{ style: 'Definition', expected: 'type=paragraph name="Definition" basedOn=Normal ind.left=720 ind.hanging=720', actual: 'type=paragraph name="Definition" basedOn=Normal ind.left=720' }],
      });
      expect(changed.checks.styles?.detail).toContain('style Definition: expected');

      // A parent a named style inherits from is compared too: an indent added to Body Text fails.
      const parent = await certificateOf((lowering) => {
        const spec = structuredClone(lowering.spec);
        const body = spec.styles!.find((candidate) => candidate.styleId === 'BodyText')!;
        body.paragraph = { ...body.paragraph, indent: { leftTwips: 360 } };
        return { ...lowering, spec };
      });
      expect(parent.checks.styles?.mismatches).toEqual([{ style: 'BodyText', expected: 'type=paragraph name="Body Text" basedOn=Normal jc=both', actual: 'type=paragraph name="Body Text" basedOn=Normal jc=both ind.left=360' }]);

      // So are the document defaults under them all: a larger default size fails.
      const defaults = await certificateOf((lowering) => ({ ...lowering, spec: { ...lowering.spec, defaults: { ...lowering.spec.defaults, run: { ...lowering.spec.defaults!.run, sizePt: 24 } } } }));
      expect(defaults.checks.styles?.mismatches).toEqual([expect.objectContaining({ style: '(document defaults)', actual: expect.stringContaining('sz(val=48)') })]);

      // A direct keep-with-next switched off cancels a style's flag, so it is not the same as none.
      const keepProfile = { paragraphStyles: { Caption: { keepWithNext: true } } };
      const keepSource = '{% paragraph-layout style="Caption" %}If to the Buyer:{% /paragraph-layout %}\n\nAcme Corporation\n';
      expect((await createDocumentFromMarkdoc(keepSource, { profile: keepProfile })).certificate.passed).toBe(true);
      const keepOff = await createDocumentFromMarkdoc(keepSource, {
        profile: keepProfile,
        transformLowering: (lowering) => {
          const spec = structuredClone(lowering.spec);
          const paragraph = spec.sections[0]!.blocks[0]!;
          if (paragraph.kind !== 'paragraph') throw new Error('expected a paragraph');
          paragraph.keepNext = false;
          // The projection follows the spec, so only the source oracle can tell.
          return { ...lowering, spec, projection: { ...lowering.projection, layouts: ['pStyle=Caption keepNext=off', null] } };
        },
      }).then(() => undefined, (caught: { code?: string; details?: unknown }) => caught);
      expect(keepOff?.code).toBe('CREATION_VERIFICATION_FAILED');
      expect((keepOff!.details as CreationCertificate).checks.roundTrip.paragraphLayout?.mismatches[0]).toMatchObject({
        expected: expect.stringMatching(/^pStyle=Caption \| If to the Buyer:/u),
        actual: expect.stringMatching(/^pStyle=Caption keepNext=off \| If to the Buyer:/u),
      });

      // A next style the profile does not give fails; so would a link or the default flag, which the token reads too.
      const withNext = await certificateOf((lowering) => ({ ...lowering, spec: { ...lowering.spec, styles: lowering.spec.styles!.map((style) => (style.styleId === 'Definition' ? { ...style, next: 'BodyText' } : style)) } }));
      expect(withNext.checks.styles?.mismatches).toEqual([expect.objectContaining({ style: 'Definition', actual: expect.stringContaining('next=BodyText') })]);
      const styleElement = (xml: string) => parseXml(`<w:styles xmlns:w="${W}">${xml}</w:styles>`).getElementsByTagNameNS(W, 'style')[0]!;
      expect(namedStyleReadback(styleElement('<w:style w:type="paragraph" w:default="1" w:styleId="Definition"><w:name w:val="Definition"/><w:link w:val="DefinitionChar"/></w:style>')))
        .toBe('type=paragraph name="Definition" default link=DefinitionChar');
      expect(namedStyleReadback(styleElement('<w:style w:type="paragraph" w:default="0" w:styleId="Definition"><w:name w:val="Definition"/></w:style>'))).toBe('type=paragraph name="Definition"');
      // A hidden or locked style reads as such, so the comparison with the profile fails on it.
      expect(namedStyleReadback(styleElement('<w:style w:type="paragraph" w:styleId="Definition"><w:name w:val="Definition"/><w:hidden/><w:semiHidden w:val="on"/><w:locked w:val="1"/></w:style>'))).toBe('type=paragraph name="Definition" hidden semiHidden locked');
      // Any other style-level child but Word's style-list metadata shows too.
      expect(namedStyleReadback(styleElement('<w:style w:type="paragraph" w:styleId="Definition"><w:name w:val="Definition"/><w:aliases w:val="Def"/><w:autoRedefine/><w:uiPriority w:val="1"/><w:qFormat/></w:style>'))).toBe('type=paragraph name="Definition" style.other=aliases,autoRedefine');
      expect(namedStyleReadback(styleElement('<w:style w:type="paragraph" w:styleId="Definition"><w:name w:val="Definition"/><w:hidden w:val="0"/><w:locked w:val="false"/></w:style>'))).toBe('type=paragraph name="Definition"');

      // A style the profile does not define, added to styles.xml, fails too.
      const extra = await certificateOf((lowering) => ({ ...lowering, spec: { ...lowering.spec, styles: [...lowering.spec.styles!, { styleId: 'Stray', name: 'Stray', type: 'paragraph' }] } }));
      expect(extra.checks.styles?.mismatches).toEqual([{ style: 'Stray', expected: null, actual: 'type=paragraph name="Stray"' }]);
      // A second definition with a named style's ID stays in its read-back token, so it cannot replace the first unseen.
      const created = await createDocumentFromMarkdoc(AGREEMENT, { profile: PROFILE });
      const duplicated = await JSZip.loadAsync(created.docx);
      const stylesXml = await duplicated.file('word/styles.xml')!.async('string');
      duplicated.file('word/styles.xml', stylesXml.replace(/<w:style w:type="paragraph" w:styleId="Definition">[^]*?<\/w:style>/u, (style) => `${style.replace('w:hanging="720"', 'w:hanging="360"')}${style}`));
      expect((await readCreatedDocx(await duplicated.generateAsync({ type: 'nodebuffer' }))).styles.Definition)
        .toBe('type=paragraph name="Definition" basedOn=Normal ind.left=720 ind.hanging=360 | type=paragraph name="Definition" basedOn=Normal ind.left=720 ind.hanging=720');
      // A house style defined twice fails too, though its properties are not compared (#1721): written into styles.xml
      // as create packages it, so the certificate reads the output itself.
      const file = JSZip.prototype.file;
      JSZip.prototype.file = function (this: JSZip, name: string, ...rest: unknown[]) {
        if (name === 'word/styles.xml' && typeof rest[0] === 'string') {
          rest[0] = (rest[0] as string).replace(/<w:style w:type="paragraph" w:styleId="Heading1">[^]*?<\/w:style>/u, (style) => `${style.replace('<w:next w:val="BodyText"/>', '<w:next w:val="Definition"/>')}${style}`);
        }
        return (file as (...args: unknown[]) => unknown).call(this, name, ...rest);
      } as typeof file;
      const twice = await createDocumentFromMarkdoc(`## Definitions\n\n${AGREEMENT}`, { profile: PROFILE })
        .then(() => undefined, (caught: { code?: string; details?: unknown }) => caught)
        .finally(() => { JSZip.prototype.file = file; });
      expect(twice?.code).toBe('CREATION_VERIFICATION_FAILED');
      expect((twice!.details as CreationCertificate).checks.styles?.mismatches).toEqual([expect.objectContaining({ style: 'Heading1', expected: 'one definition' })]);
      // So does a house style the source does not call for (a header style without a header), and an ID that names an
      // inherited object key.
      for (const styleId of ['Header', 'TOC1', 'FootnoteText', 'FootnoteReference', '__proto__', '(document defaults)']) {
        const added = await certificateOf((lowering) => ({ ...lowering, spec: { ...lowering.spec, styles: [...lowering.spec.styles!, { styleId, name: styleId, type: 'paragraph' }] } }));
        expect(added.checks.styles?.mismatches, styleId).toEqual([{ style: styleId, expected: null, actual: `type=paragraph name="${styleId}"` }]);
      }
      // With a header, a table of contents and a footnote in the source, their styles are create's own.
      const featured = await createDocumentFromMarkdoc(['---', 'header: Sample Services Agreement', '---', '', AGREEMENT, '{% toc /%}', '', '## Performance', '', 'The Supplier shall act diligently.{% fnref id="n" /%}', '', '{% footnote id="n" %}Diligence is measured monthly.{% /footnote %}', ''].join('\n'), { profile: PROFILE });
      expect(featured.certificate.checks.styles).toMatchObject({ passed: true, mismatches: [] });
      // The source applies a profile style to body paragraphs only: one in the header fails, though the header's text and
      // the style's definition are right.
      const headed = ['---', 'header: Sample Services Agreement', '---', '', AGREEMENT].join('\n');
      const inHeader = await createDocumentFromMarkdoc(headed, {
        profile: PROFILE,
        transformLowering: (lowering) => {
          const spec = structuredClone(lowering.spec);
          const header = spec.sections[0]!.headers!.default!.blocks[0]!;
          if (header.kind !== 'paragraph') throw new Error('no header paragraph');
          header.styleId = 'Definition';
          return { ...lowering, spec };
        },
      }).then(() => undefined, (caught: { code?: string; details?: unknown }) => caught);
      expect(inHeader?.code).toBe('CREATION_VERIFICATION_FAILED');
      expect((inHeader!.details as CreationCertificate).checks.styles?.mismatches).toEqual([{ style: 'Definition', expected: 'body paragraphs only', actual: 'applied in a header, footer or note' }]);
    },
  );

  test.openspec('[SDX-MDOC-PARASTYLE-06] pull keeps a named style')(
    'Scenario: pull keeps a named style',
    async () => {
      const source = [
        '{% paragraph-layout style="Definition" %}',
        '"Services" means the services described in a statement of work.',
        '',
        '"Term" has the meaning given in the order form.',
        '{% /paragraph-layout %}',
        '',
        '{% paragraph-layout style="Definition" keep-lines=true %}"Fees" means the amounts in the order form.{% /paragraph-layout %}',
        '',
        'The Supplier shall perform the Services during the Term.',
        '',
      ].join('\n');
      const base = await createDocumentFromMarkdoc(source, { profile: PROFILE });

      // A changed word inside a styled tag keeps the tag.
      const worded = await pullCreationEdits({ source, profile: PROFILE, base, edited: await editDocument(base.docx, (xml) => xml.replace('described in a statement', 'listed in a statement')) });
      expect(worded).toMatchObject({ complete: true, diagnostics: [], pulledSource: source.replace('described in a statement', 'listed in a statement') });

      // A paragraph a reader adds in the Definition style (Enter after a definition) and a retyped styled paragraph.
      const edited = await editDocument(base.docx, (xml) => {
        const term = paragraphHolding(xml, 'has the meaning given');
        const added = term.replace('&quot;Term&quot; has the meaning given in the order form.', '&quot;Order&quot; means a signed order form.').replace('"Term" has the meaning given in the order form.', '"Order" means a signed order form.');
        expect(added).not.toBe(term);
        return xml.replace(term, `${term}${added}`).replace('means the amounts in the order form.', 'is defined in Schedule 2 alone.').replace('"Fees"', '"Charges"').replace('&quot;Fees&quot;', '&quot;Charges&quot;');
      });
      const pulled = await pullCreationEdits({ source, profile: PROFILE, base, edited });
      expect(pulled.diagnostics).toEqual([]);
      expect(pulled.complete).toBe(true);
      expect(pulled.pulledSource).toContain('{% paragraph-layout style="Definition" %}"Order" means a signed order form.{% /paragraph-layout %}');
      expect(pulled.pulledSource).toContain('style="Definition" keep-lines=true %}"Charges" is defined in Schedule 2 alone.{% /paragraph-layout %}');
      const rebuilt = await createDocumentFromMarkdoc(pulled.pulledSource!, { profile: PROFILE });
      expect(rebuilt.certificate.passed).toBe(true);
      expect((await bodyParagraphs(rebuilt.docx)).map((paragraph) => paragraph.style)).toEqual((await bodyParagraphs(edited)).map((paragraph) => paragraph.style));

      // A reader's change to the style itself: its type, name, next or linked style is reported; Word's metadata is not.
      const restyled = async (change: (xml: string) => string, profile: typeof PROFILE = PROFILE, built = base) => {
        const zip = await JSZip.loadAsync(built.docx);
        const xml = await zip.file('word/styles.xml')!.async('string');
        const changed = change(xml);
        expect(changed).not.toBe(xml);
        zip.file('word/styles.xml', changed);
        return pullCreationEdits({ source, profile, base: built, edited: await zip.generateAsync({ type: 'nodebuffer' }) });
      };
      const definition = '<w:style w:type="paragraph" w:styleId="Definition"><w:name w:val="Definition"/>';
      for (const change of [
        (xml: string) => xml.replace(definition, '<w:style w:type="character" w:styleId="Definition"><w:name w:val="Definition"/>'),
        (xml: string) => xml.replace(definition, '<w:style w:type="paragraph" w:styleId="Definition"><w:name w:val="Defined Term"/>'),
        (xml: string) => xml.replace(definition, `${definition}<w:next w:val="BodyText"/>`),
        (xml: string) => xml.replace(definition, `${definition}<w:link w:val="DefinitionChar"/>`),
        (xml: string) => xml.replace(definition, '<w:style w:type="paragraph" w:styleId="Definition" w:default="1"><w:name w:val="Definition"/>'),
        // Hidden from Word's style lists, or locked against use.
        (xml: string) => xml.replace(definition, `${definition}<w:hidden/>`),
        (xml: string) => xml.replace(definition, `${definition}<w:semiHidden/>`),
        // Any other style-level setting: Word updating the style from direct formatting, or another name for it.
        (xml: string) => xml.replace(definition, `${definition}<w:autoRedefine/>`),
        (xml: string) => xml.replace(definition, `${definition}<w:aliases w:val="Def"/>`),
        (xml: string) => xml.replace(definition, `${definition}<w:locked/>`),
        // A second, different definition with the same ID, before or after the first.
        (xml: string) => xml.replace(/<w:style w:type="paragraph" w:styleId="Definition">[^]*?<\/w:style>/u, (style) => `${style.replace('w:hanging="720"', 'w:hanging="360"')}${style}`),
        (xml: string) => xml.replace(/<w:style w:type="paragraph" w:styleId="Definition">[^]*?<\/w:style>/u, (style) => `${style}${style.replace('w:hanging="720"', 'w:hanging="360"')}`),
      ]) {
        const result = await restyled(change);
        expect(result.complete).toBe(false);
        expect(result.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_STYLE_CHANGED', message: expect.stringContaining('style Definition changed') })]);
      }
      // Distributed is not justified, though the property signature reads both alike: Body Text distributed changes every
      // style based on it, and a rebuild would restore plain justification.
      const distributed = await restyled((xml) => xml.replace(/(<w:style [^>]*w:styleId="BodyText"[^]*?)<w:jc w:val="both"\/>/u, '$1<w:jc w:val="distribute"/>'));
      expect(distributed.complete).toBe(false);
      expect(distributed.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_STYLE_CHANGED', message: expect.stringContaining('style BodyText changed') })]);
      for (const change of [
        (xml: string) => xml.replace(definition, '<w:style w:type="paragraph" w:customStyle="1" w:styleId="Definition"><w:name w:val="Definition"/><w:uiPriority w:val="1"/><w:rsid w:val="00A1B2C3"/>'),
        (xml: string) => xml.replace(definition, `${definition}<w:next w:val="Definition"/>`),
        // A left alignment written where the style already aligns left is no change.
        (xml: string) => xml.replace('<w:ind w:left="720" w:hanging="720"/></w:pPr></w:style>', '<w:ind w:left="720" w:hanging="720"/><w:jc w:val="left"/></w:pPr></w:style>'),
      ]) {
        expect(await restyled(change)).toMatchObject({ complete: true, diagnostics: [] });
      }
      // So is a justification written where the style inherits it from Body Text.
      const justified = { paragraphStyles: { ...PROFILE.paragraphStyles, Definition: { indentLeftIn: 0.5, indentHangingIn: 0.5 } } } as typeof PROFILE;
      const justifiedBase = await createDocumentFromMarkdoc(source, { profile: justified });
      expect(await restyled((xml) => xml.replace('<w:ind w:left="720" w:hanging="720"/></w:pPr></w:style>', '<w:ind w:left="720" w:hanging="720"/><w:jc w:val="both"/></w:pPr></w:style>'), justified, justifiedBase))
        .toMatchObject({ complete: true, diagnostics: [] });
      // The document defaults are compared apart from the style IDs: a style with their label neither hides a change to
      // them nor is one.
      const labelled = (xml: string) => xml.replace('</w:styles>', '<w:style w:type="paragraph" w:styleId="(document defaults)"><w:name w:val="Alias"/></w:style></w:styles>');
      expect(await restyled(labelled)).toMatchObject({ complete: true, diagnostics: [] });
      const resized = await restyled((xml) => labelled(xml).replace(/(<w:rPrDefault>[^]*?<w:sz w:val=")\d+/u, '$148'));
      expect(resized.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_STYLE_CHANGED', message: expect.stringContaining('the document defaults changed') })]);
      // A paragraph added after a table in a style with its own spacing before keeps the spacing Word gave it directly as
      // the reader's: create leaves the style's spacing in place there, so a rebuild would lose it.
      const spaced = { paragraphStyles: { Definition: { basedOn: 'Normal', spacingBeforePt: 72 } } } as unknown as typeof PROFILE;
      const tableSource = '{% table %}\n| Label | Value |\n| --- | --- |\n| Item | One |\n{% /table %}\n\nAfter table.\n\nClosing prose.\n';
      const tableBase = await createDocumentFromMarkdoc(tableSource, { profile: spaced });
      const tableZip = await JSZip.loadAsync(tableBase.docx);
      const documentXml = await tableZip.file('word/document.xml')!.async('string');
      const afterTable = /<w:p>(?:(?!<w:p>).)*After table\.(?:(?!<w:p>).)*?<\/w:p>/su.exec(documentXml)![0];
      expect(afterTable).toContain('<w:spacing w:before=');
      tableZip.file('word/document.xml', documentXml.replace(afterTable, afterTable + afterTable.replace('After table.', 'New definition.').replace('w:val="BodyText"', 'w:val="Definition"')));
      const spacedPull = await pullCreationEdits({ source: tableSource, profile: spaced, base: tableBase, edited: await tableZip.generateAsync({ type: 'nodebuffer' }) });
      expect(spacedPull.complete).toBe(false);
      expect(spacedPull.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_PARAGRAPH_FORMATTING' })]);
    },
  );
});
