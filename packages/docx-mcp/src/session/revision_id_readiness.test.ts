import { afterEach, describe, expect, vi, test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { OOXML } from '@usejunior/docx-core';
import { createRevisionContext, createRevisionIdState, allocateRevisionId, reserveRevisionId } from '@usejunior/docx-core/revisions';
import { makeDocxWithDocumentXml } from '../testing/docx_test_utils.js';
import { SessionManager, getRevisionContextForSession } from './manager.js';
import { replaceText } from '../tools/replace_text.js';
import { ok, err } from '../tools/types.js';

// Shared source fixtures are deliberately excluded from core's published build.
const { buildDocxFromBodyXml }: { buildDocxFromBodyXml(body: string): Promise<Buffer> } =
  await import(new URL('../../../docx-core/src/testing/ooxml-fixtures.ts', import.meta.url).href);

const managers: SessionManager[] = [];
const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(managers.splice(0).map(manager => manager.clearAllSessions()));
  await Promise.all(dirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

/**
 * The first identifier a fresh seed hands out for `setup()`'s document. Its
 * one paragraph carries the session's paragraph bookmark, `w:id="1"`, and
 * every numeric `w:id` is reserved when seeding, not only revision ids (#1911).
 */
const FIRST_FREE = 2;

async function setup(parts: Record<string, string> = {}, section = '') {
  const manager = new SessionManager({ defaultAiAuthor: 'Agent' });
  managers.push(manager);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'revision-readiness-'));
  dirs.push(dir);
  const file = path.join(dir, 'input.docx');
  const buffer = await makeDocxWithDocumentXml(
    `<w:document xmlns:w="${OOXML.W_NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>First</w:t></w:r></w:p>${section}</w:body></w:document>`, parts,
  );
  await fs.writeFile(file, buffer);
  const session = await manager.createSession(buffer, 'input.docx', file);
  const id = session.doc.buildDocumentView({ includeSemanticTags: false }).nodes[0]!.id;
  const edit = (oldText = 'First', newText = 'Next') => replaceText(manager, {
    file_path: file, target_paragraph_id: id, old_string: oldText, new_string: newText, instruction: 'Synthetic test',
  });
  return { manager, session, file, id, edit };
}

describe('managed session revision readiness', () => {
  test('concurrent direct callers share the seed and advanced data identity', async () => {
    const { session } = await setup();
    const entered = barrier();
    const resume = barrier();
    const original = session.doc.getRevisionSeedDocuments.bind(session.doc);
    const scan = vi.spyOn(session.doc, 'getRevisionSeedDocuments').mockImplementation(async () => {
      entered.release();
      await resume.promise;
      return original();
    });
    const first = getRevisionContextForSession(session).then(ctx => {
      expect(allocateRevisionId(ctx!.idState)).toBe(FIRST_FREE);
      return ctx!;
    });
    const second = getRevisionContextForSession(session);
    const third = getRevisionContextForSession(session);
    await entered.promise;
    expect(session.revisionIdState).toBeNull();
    resume.release();
    const contexts = await Promise.all([first, second, third]);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(contexts.every(ctx => ctx!.idState === session.revisionIdState)).toBe(true);
    expect(allocateRevisionId(contexts[2]!.idState)).toBe(FIRST_FREE + 1);
  });

  test('seed failure leaves session unseeded and concurrent retry succeeds', async () => {
    const { session } = await setup();
    const original = session.doc.getRevisionSeedDocuments.bind(session.doc);
    const scan = vi.spyOn(session.doc, 'getRevisionSeedDocuments')
      .mockRejectedValueOnce(new Error('transient seed read'))
      .mockImplementation(original);
    await expect(getRevisionContextForSession(session)).rejects.toThrow('transient seed read');
    expect(session.revisionIdState).toBeNull();
    const [a, b] = await Promise.all([getRevisionContextForSession(session), getRevisionContextForSession(session)]);
    expect(scan).toHaveBeenCalledTimes(2);
    expect(a!.idState).toBe(b!.idState);
    expect(allocateRevisionId(a!.idState)).toBe(FIRST_FREE);
  });

  for (const seedBefore of [false, true]) {
    test(`failure after tentative allocations preserves active counter (seed before mutation: ${seedBefore})`, async () => {
      const { manager, session, id, edit } = await setup();
      const direct = seedBefore ? await getRevisionContextForSession(session) : undefined;
      const identity = session.revisionIdState;
      const before = await session.doc.getMutationSnapshot();
      const response = await manager.mutateSession(session, async candidate => {
        const ctx = await getRevisionContextForSession(candidate);
        candidate.doc.insertParagraph({ positionalAnchorNodeId: id, relativePosition: 'AFTER', newText: 'Discarded' }, ctx);
        expect(ctx!.idState.nextId).toBeGreaterThan(1);
        return err('INJECTED', 'after allocation');
      });
      expect(response.success).toBe(false);
      expect(session.revisionIdState).toBe(identity);
      expect(identity?.nextId ?? FIRST_FREE).toBe(FIRST_FREE);
      expect(await session.doc.getMutationSnapshot()).toEqual(before);
      expect((await edit()).success).toBe(true);
      const ids = Array.from(session.doc.getDocumentXmlClone().getElementsByTagNameNS(OOXML.W_NS, 'ins')).map(el => Number(el.getAttribute('w:id')));
      expect(ids.length).toBeGreaterThan(0);
      expect(ids.every(value => value >= 1 && value < session.revisionIdState!.nextId)).toBe(true);
      if (direct) {
        expect(session.revisionIdState).toBe(direct.idState);
        expect(allocateRevisionId(direct.idState)).toBeGreaterThan(Math.max(...ids));
      }
    });
  }

  test('failed candidate seed retries on the next mutation without publishing state', async () => {
    const { session, edit } = await setup();
    const scan = vi.spyOn(session.doc, 'getRevisionSeedDocuments').mockRejectedValueOnce(new Error('seed failure'));
    expect((await edit()).success).toBe(false);
    expect(session.revisionIdState).toBeNull();
    expect(session.editRevision).toBe(0);
    expect((await edit()).success).toBe(true);
    expect(scan).toHaveBeenCalledTimes(2);
    expect(session.revisionIdState!.nextId).toBeGreaterThan(1);
  });

  test('a no-op candidate preserves null or ready active allocator identity', async () => {
    const { session, edit } = await setup();
    for (const seedBefore of [false, true]) {
      if (seedBefore) await getRevisionContextForSession(session);
      const identity = session.revisionIdState;
      expect((await edit('First', 'First')).success).toBe(true);
      expect(session.revisionIdState).toBe(identity);
      expect(session.editRevision).toBe(0);
    }
  });

  test('legacy caller-seeded contexts stay detached while automatic seed high-water survives failure and no-op', async () => {
    for (const outcome of ['failure', 'noop', 'success'] as const) {
      const { manager, session, id } = await setup({
        'word/comments.xml': `<w:comments xmlns:w="${OOXML.W_NS}"><w:comment w:id="0" w:author="Human"><w:p><w:ins w:id="77" w:author="Human"><w:r><w:t>Retained</w:t></w:r></w:ins></w:p></w:comment></w:comments>`,
      });
      session.aiAuthor = null;
      const template = createRevisionContext({ author: 'Caller', idState: createRevisionIdState(1) });
      const scan = vi.spyOn(session.doc, 'getRevisionSeedDocuments');
      expect((await manager.mutateSession(session, async candidate => {
        const ctx = await getRevisionContextForSession(candidate, template);
        // The caller's counter starts at 1, which the paragraph bookmark holds.
        expect(allocateRevisionId(ctx!.idState)).toBe(FIRST_FREE);
        expect(template.idState.nextId).toBe(1);
        if (outcome === 'success') candidate.doc.insertParagraph({ positionalAnchorNodeId: id, relativePosition: 'AFTER', newText: 'Caller edit' }, ctx);
        return outcome === 'failure' ? err('INJECTED', 'discard caller state') : ok();
      })).success).toBe(outcome !== 'failure');
      if (outcome !== 'success') expect(session.revisionIdState).toBeNull();
      session.aiAuthor = 'Agent';
      const managed = await getRevisionContextForSession(session);
      expect(managed!.idState.nextId).toBe(78);
      expect(scan).toHaveBeenCalledTimes(1);
    }
  });

  test('legacy caller-seeded contexts keep both the scanned and the caller reservations', async () => {
    const { session } = await setup();
    session.aiAuthor = null;
    const template = createRevisionContext({
      author: 'Caller',
      idState: createRevisionIdState(Number.MAX_SAFE_INTEGER),
    });
    reserveRevisionId(template.idState, String(FIRST_FREE));
    const ctx = await getRevisionContextForSession(session, template);
    // At the ceiling the state restarts from 1, skipping the bookmark's 1 and the caller's reservation.
    expect([allocateRevisionId(ctx!.idState), allocateRevisionId(ctx!.idState)])
      .toEqual([Number.MAX_SAFE_INTEGER, FIRST_FREE + 1]);
    expect(template.idState.reserved).toEqual(new Set([String(FIRST_FREE)]));
  });

  test('failure during final candidate invalidation cannot publish tentative allocations', async () => {
    const { manager, session, id } = await setup();
    const direct = await getRevisionContextForSession(session);
    await expect(manager.mutateSession(session, async candidate => {
      const ctx = await getRevisionContextForSession(candidate);
      candidate.doc.insertParagraph({ positionalAnchorNodeId: id, relativePosition: 'AFTER', newText: 'Discarded' }, ctx);
      vi.spyOn(candidate.doc, 'markMutated').mockImplementation(() => { throw new Error('final invalidation failed'); });
      return ok();
    })).rejects.toThrow('final invalidation failed');
    expect(session.revisionIdState).toBe(direct!.idState);
    expect(direct!.idState.nextId).toBe(FIRST_FREE);
    expect(session.editRevision).toBe(0);
    expect(session.doc.buildDocumentView().nodes).toHaveLength(1);
  });

  test('a retired candidate finishing its seed cannot publish into a reopened session', async () => {
    const { manager, session, file, id } = await setup();
    const entered = barrier();
    const resume = barrier();
    const original = session.doc.getRevisionSeedDocuments.bind(session.doc);
    vi.spyOn(session.doc, 'getRevisionSeedDocuments').mockImplementation(async () => {
      entered.release();
      await resume.promise;
      return original();
    });
    const pending = manager.mutateSession(session, async candidate => {
      const ctx = await getRevisionContextForSession(candidate);
      candidate.doc.insertParagraph({ positionalAnchorNodeId: id, relativePosition: 'AFTER', newText: 'Retired' }, ctx);
      return ok();
    });
    await entered.promise;
    await manager.clearSessionByPath(file);
    const replacement = await manager.createSession(session.originalBuffer, 'input.docx', file);
    const current = await getRevisionContextForSession(replacement);
    const allocated = allocateRevisionId(current!.idState);
    resume.release();
    expect(await pending).toMatchObject({ success: false, error: { code: 'SESSION_CLOSED' } });
    expect(session.revisionIdState).toBeNull();
    expect(replacement.revisionIdState).toBe(current!.idState);
    expect(allocateRevisionId(current!.idState)).toBe(allocated + 1);
    expect(replacement.editCount).toBe(0);
  });

  test('overlapping direct allocation refuses a stale candidate and later edits remain collision-free', async () => {
    const { manager, session, id, edit } = await setup();
    const response = await manager.mutateSession(session, async candidate => {
      const ctx = await getRevisionContextForSession(candidate);
      candidate.doc.insertParagraph({ positionalAnchorNodeId: id, relativePosition: 'AFTER', newText: 'Conflict' }, ctx);
      const direct = await getRevisionContextForSession(session);
      expect(allocateRevisionId(direct!.idState)).toBe(FIRST_FREE);
      return ok();
    });
    expect(response).toMatchObject({ success: false, error: { code: 'REVISION_ID_CONFLICT' } });
    expect(session.doc.getParagraphTextById(id)).toBe('First');
    expect(session.revisionIdState!.nextId).toBe(FIRST_FREE + 1);
    expect((await edit()).success).toBe(true);
    const xml = session.doc.getDocumentXmlClone();
    const wrappers = [...Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'ins')), ...Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'del'))];
    expect(wrappers.length).toBeGreaterThan(0);
    expect(wrappers.every(el => Number(el.getAttribute('w:id')) > FIRST_FREE)).toBe(true);
  });

  for (const [part, root, container] of [
    ['word/footnotes.xml', 'footnotes', 'footnote'],
    ['word/endnotes.xml', 'endnotes', 'endnote'],
    ['word/comments.xml', 'comments', 'comment'],
    ['word/glossary/document.xml', 'glossaryDocument', 'docPartBody'],
    ['word/letterhead.xml', 'hdr', ''],
    ['word/legal-footer.xml', 'ftr', ''],
  ] as const) {
    // Every numeric w:id reserves (#1911): the note, endnote or comment id
    // 9999 as well as the revision id 500.
    test(`first tracked edit seeds above every numeric id in ${part}`, async () => {
      const kind = root === 'hdr' ? 'header' : root === 'ftr' ? 'footer' : null;
      const section = kind ? `<w:sectPr><w:${kind}Reference w:type="default" r:id="rStory"/></w:sectPr>` : '';
      const paragraph = '<w:p><w:ins w:id="500" w:author="Human"><w:r><w:t>Side</w:t></w:r></w:ins></w:p>';
      const content = root === 'glossaryDocument'
        ? `<w:docParts><w:docPart><w:docPartPr><w:name w:val="Synthetic"/></w:docPartPr><w:docPartBody>${paragraph}</w:docPartBody></w:docPart></w:docParts>`
        : container ? `<w:${container} w:id="9999">${paragraph}</w:${container}>` : paragraph;
      const parts: Record<string, string> = { [part]: `<w:${root} xmlns:w="${OOXML.W_NS}">${content}</w:${root}>` };
      if (kind) parts['word/_rels/document.xml.rels'] = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rStory" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${path.basename(part)}"/></Relationships>`;
      const { session, edit } = await setup(parts, section);
      expect((await edit()).success).toBe(true);
      const xml = session.doc.getDocumentXmlClone();
      const wrappers = [...Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'ins')), ...Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'del'))];
      expect(wrappers.length).toBeGreaterThan(0);
      const floor = container && root !== 'glossaryDocument' ? 9999 : 500;
      expect(wrappers.every(el => Number(el.getAttribute('w:id')) > floor)).toBe(true);
    });
  }

  test('seeds current side-story edits instead of the original input buffer', async () => {
    const { session, id } = await setup();
    const custom = createRevisionContext({ author: 'Earlier', idState: createRevisionIdState(700) });
    await session.doc.addFootnote({ paragraphId: id, afterText: 'First', text: 'Existing tracked note' }, custom);
    const before = custom.idState.nextId;
    const ctx = await getRevisionContextForSession(session);
    expect(ctx!.idState.nextId).toBe(before);
  });

  test('selects headers from the current unflushed main-story DOM before the first seed', async () => {
    const { session, id } = await setup({
      'word/header9.xml': `<w:hdr xmlns:w="${OOXML.W_NS}"><w:p><w:ins w:id="900" w:author="Human"><w:r><w:t>Selected later</w:t></w:r></w:ins></w:p></w:hdr>`,
      'word/_rels/document.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rStory" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header9.xml"/></Relationships>',
    });
    const paragraph = session.doc.getParagraphElementById(id)!;
    const dom = paragraph.ownerDocument!;
    const section = dom.createElementNS(OOXML.W_NS, 'w:sectPr');
    const reference = dom.createElementNS(OOXML.W_NS, 'w:headerReference');
    reference.setAttributeNS(OOXML.W_NS, 'w:type', 'default');
    reference.setAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'r:id', 'rStory');
    section.appendChild(reference);
    paragraph.parentNode!.appendChild(section);
    const before = await session.doc.getMutationSnapshot();
    const ctx = await getRevisionContextForSession(session);
    expect(ctx!.idState.nextId).toBe(901);
    expect(await session.doc.getMutationSnapshot()).toEqual(before);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  test('a bookmark id above every revision id puts the first tracked edit above the bookmark', async () => {
    const manager = new SessionManager({ defaultAiAuthor: 'Agent' });
    managers.push(manager);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'revision-readiness-bookmark-'));
    dirs.push(dir);
    const file = path.join(dir, 'input.docx');
    const buffer = await buildDocxFromBodyXml(
      '<w:p><w:r><w:t>First</w:t></w:r></w:p>'
      + '<w:p><w:ins w:id="5" w:author="Human"><w:r><w:t>Prior</w:t></w:r></w:ins>'
      + '<w:bookmarkStart w:id="300" w:name="mark"/><w:r><w:t>Marked</w:t></w:r><w:bookmarkEnd w:id="300"/></w:p>',
    );
    await fs.writeFile(file, buffer);
    const session = await manager.createSession(buffer, 'input.docx', file);
    const id = session.doc.buildDocumentView({ includeSemanticTags: false }).nodes[0]!.id;
    const response = await replaceText(manager, {
      file_path: file, target_paragraph_id: id, old_string: 'First', new_string: 'Next', instruction: 'Synthetic test',
    });
    expect(response.success).toBe(true);
    const xml = session.doc.getDocumentXmlClone();
    const numericIds = (localName: string) => Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, localName))
      .map(el => Number(el.getAttributeNS(OOXML.W_NS, 'id')));
    const bookmarkIds = numericIds('bookmarkStart');
    expect(bookmarkIds).toContain(300);
    const fresh = [...Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'ins')), ...Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'del'))]
      .filter(el => el.getAttributeNS(OOXML.W_NS, 'author') === 'Agent')
      .map(el => Number(el.getAttributeNS(OOXML.W_NS, 'id')));
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.every(value => value > Math.max(...bookmarkIds))).toBe(true);
  });

  test('a published fork carries the reserved identifiers it added and allocated', async () => {
    const { manager, session, id } = await setup();
    const active = (await getRevisionContextForSession(session))!.idState;
    const reserved = active.reserved!;
    const response = await manager.mutateSession(session, async candidate => {
      const ctx = await getRevisionContextForSession(candidate);
      expect(ctx!.idState).not.toBe(active);
      reserveRevisionId(ctx!.idState, '1000000');
      candidate.doc.insertParagraph({ positionalAnchorNodeId: id, relativePosition: 'AFTER', newText: 'Published' }, ctx);
      return ok();
    });
    expect(response.success).toBe(true);
    expect(session.revisionIdState).toBe(active);
    expect(active.reserved).toBe(reserved);
    expect(active.reserved!.has('1000000')).toBe(true);
    const inserted = Array.from(session.doc.getDocumentXmlClone().getElementsByTagNameNS(OOXML.W_NS, 'ins'))
      .map(el => el.getAttributeNS(OOXML.W_NS, 'id')!);
    expect(inserted.length).toBeGreaterThan(0);
    for (const value of inserted) expect(active.reserved!.has(value), value).toBe(true);
    // The fork allocated above its reservation, and publication kept that.
    expect(Math.min(...inserted.map(Number))).toBeGreaterThan(1000000);
    expect(allocateRevisionId(active)).toBe(Math.max(...inserted.map(Number)) + 1);
  });
});
