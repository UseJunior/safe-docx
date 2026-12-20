# Managed revision allocation

`RevisionIdAllocator` owns asynchronous readiness for managed editors. Its
`ensureReady()` shares an in-flight seed and retries after failure. `allocate()`
refuses calls while unseeded or seeding. A successful seed yields plain
`RevisionIdState` for existing synchronous emitters. `createRevisionIdState()`
and caller-supplied allocation callbacks keep their existing behavior.
Legacy explicit contexts without a managed AI author remain caller-seeded: their
plain counter is copied into the candidate. The candidate takes the caller's
state as given, reserved set or none, and not the scan's reservations, so these
edits keep the ids they wrote before #1911; a caller state without a reserved
set throws at the 2^53 ceiling. The scanned parent high-water mark
survives failure and publication, so later automatic edits cannot rewind it.

The MCP session stores controllers outside cloneable session data. Mutation
candidates use `fork()` to copy ready allocation data or share the initial scan
before copying it. Failed, retired and no-op candidates discard tentative IDs;
an unpublished ID may be reused by the next edit. A changed live candidate
publishes its counter only if its checkpoint still matches the active state.
If a direct caller allocated in the meantime, the edit returns
`REVISION_ID_CONFLICT` and can be retried. Publication updates the active plain
object in place so previously issued contexts remain current.
The session's `revisionIdState` is derived publication data, not a setter for
replacing a controller after the first context or mutation. Mutation callbacks
must await context readiness before emitting tracked changes.

The scan covers the current main story, footnotes, endnotes, comments, glossary,
and relationship-selected headers and footers, including nonstandard filenames.
Header/footer selection uses the same current main-story DOM snapshot, including
unflushed section bindings, without writing that snapshot into the live archive.
Every numeric `w:id` reserves a counter value, on any element: revisions,
bookmarks, comments, notes and the rest. The first new revision id is above all
of them, and later allocations skip every id already taken. ECMA-376 asks for
a unique revision identifier and calls an annotation id unique within the
document. Word saves bookmarks, comments and revisions from one counter: in the
Word-saved files we scanned (about 70 distinct files), revision ids never
coincided with bookmark or comment ids. Comparison output needs the same rule,
because comparison issues bookmark ids from the allocator it uses for
revisions. Values `01`, `+1` and `1` are one id. Ids at or past 2^53 are
reserved but do not move the counter. Allocation returns safe integers only and
starts again from 1, skipping taken ids, if the counter would pass 2^53. Before
#1911 only revision-bearing ids reserved values, so a new revision could reuse
a bookmark or comment id. Malformed optional stories
retain the existing best-effort parse policy; they are not newly claimed as
validated or editable. Readiness never rewrites source IDs or changes the
[logical revision grouping policy](revision-id-policy.md).

This implements [#1299](https://github.com/UseJunior/safe-docx/issues/1299) in
the [state-machine remediation series](https://github.com/UseJunior/safe-docx/issues/1295).
[Contributor PR #1340](https://github.com/UseJunior/safe-docx/pull/1340) by
@cocvn157 informed the allocator and current-story scan. The separate managed
boundary and explicit publication operation accommodate the atomic mutation
forks subsequently merged for #1301 without cloning promises or class instances.
