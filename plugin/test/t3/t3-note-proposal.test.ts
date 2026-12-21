import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCleanNoteMarkdown, buildReviewProposalMarkdown, formatLocalIso, formatNoteId,
  nextZoteroProposalId, sanitizeNoteFilename, stripNoteBlock } from "../../src/t3/note-proposal.ts";

const base = { v: 1, title: "A claim", body: "A paragraph.\n\nAnother." };
const block = (value: unknown) => "```za-note\n" + JSON.stringify(value) + "\n```";
const parse = (extra: object) => stripNoteBlock(block({ ...base, ...extra }), false).proposal;
const now = new Date(2026, 11, 21, 3, 5, 9);

test("za-note defaults, normalization, and strict status allowlist", () => {
  assert.deepEqual(parse({}), { schema: "literature_note_v1", title: base.title, body: base.body,
    targetDir: "Library/Literature", epistemicStatus: "source_claim", tags: [], links: [], why: undefined });
  assert.deepEqual(parse({ schema: "idea_v1", tags: ["  A-b "], links: [" [[A|alias]] ", "B"], why: "  yes ", body: " abc " }),
    { schema: "idea_v1", title: base.title, body: "abc", targetDir: "Library/Ideas", epistemicStatus: "hypothesis",
      tags: ["a-b"], links: ["A", "B"], why: "yes" });
  for (const epistemic_status of ["source_claim", "interpretation", "uncertainty", "hypothesis", "open_question"])
    assert.equal(parse({ epistemic_status })?.epistemicStatus, epistemic_status);
  assert(parse({ title: "a".repeat(160), body: "x".repeat(20000), why: "y".repeat(600),
    tags: Array(10).fill("a".repeat(41)), links: Array(12).fill("link") }));
});

test("invalid or duplicate notes are hidden and never actionable", () => {
  for (const invalid of [
    { v: "1" }, { schema: null }, { schema: "other" }, { targetDir: "/Library/Ideas" }, { targetDir: "Library/../Ideas" },
    { targetDir: "Library/Other" }, { epistemic_status: "true" }, { title: "" }, { title: "x\n" }, { title: 1 },
    { title: "x\u0000y" }, { title: "a".repeat(161) }, { body: " " }, { body: null }, { body: "x".repeat(20001) },
    { why: false }, { why: "x".repeat(601) }, { tags: "tag" }, { tags: Array(11).fill("x") }, { tags: ["-tag"] },
    { tags: ["a b"] }, { tags: [42] }, { tags: ["x".repeat(42)] }, { links: Array(13).fill("x") }, { links: null },
    ...["", "[[|foo]]", "a\nb", "a/b", "a\\b", "..", "[[a]", 7].map((link) => ({ links: [link] })),
  ]) assert.equal(parse(invalid), undefined, JSON.stringify(invalid).slice(0, 60));
  for (const raw of ["```za-note\n{\n```", block(null), block(base) + "\n" + block(base)]) {
    const result = stripNoteBlock("Before\n\n" + raw + "\nAfter", false);
    assert.equal(result.text, "Before\n\nAfter");
    assert(result.hadBlock && !result.proposal && !result.hasIncompleteBlock);
  }
});

test("streaming disclosures and adjacent tags are hidden without consuming examples or unrelated details", () => {
  const start = "Before\n<details open><summary>Suggested vault note</summary>";
  for (const partial of ["", "```za-note\n{", block(base)])
    assert.deepEqual(stripNoteBlock(start + partial, true), { text: "Before", hadBlock: true, hasIncompleteBlock: true });
  const complete = stripNoteBlock(start + block(base) + "</details>\nAfter", false);
  assert.equal(complete.text, "Before\n\nAfter");
  assert.equal(complete.proposal?.title, base.title);
  const example = "````md\n" + block(base) + "\n````\n<details>Other</details>";
  assert.deepEqual(stripNoteBlock(example, false), { text: example, hadBlock: false, hasIncompleteBlock: false });
  assert.equal(stripNoteBlock("<details>Outer\n<details>\n" + block(base) + "</details>\n</details>", false).text,
    "<details>Outer\n\n</details>");
});

test("filenames cannot traverse, be empty, or end with a truncated dot or surrogate", () => {
  assert.equal(sanitizeNoteFilename(' .././\\:*?"<>|\x01One    two... '), "One two");
  assert.equal(sanitizeNoteFilename("x".repeat(179) + ".abc"), "x".repeat(179));
  assert.equal(sanitizeNoteFilename("x".repeat(179) + "🙂"), "x".repeat(179));
  assert.throws(() => sanitizeNoteFilename("../... /"));
});

test("local timestamps, slug fallback and reserved daily review sequence", () => {
  assert.equal(formatNoteId(now, "New: Claim?"), "202612210305-new-claim");
  assert.equal(formatNoteId(now, "文"), "202612210305-note");
  assert.equal(formatNoteId(now, "q".repeat(60)), "202612210305-" + "q".repeat(48));
  const local = new Date(now);
  local.getTimezoneOffset = () => -150;
  assert.equal(formatLocalIso(local), "2026-12-21T03:05:09+02:30");
  local.getTimezoneOffset = () => 345;
  assert.equal(formatLocalIso(local), "2026-12-21T03:05:09-05:45");
  const names = ["P-2026-12-21-50 server.md", "P-2026-12-20-78 yesterday.md", "P-2026-12-21-99 bad.txt"];
  assert.equal(nextZoteroProposalId(names, now), "P-2026-12-21-51");
  assert.equal(nextZoteroProposalId([...names, "P-2026-12-21-99 note.md"], now), "P-2026-12-21-100");
});

test("clean and review Markdown quote all string fields, preserve prose, and match the review monitor", () => {
  const title = 'A: "claim" #1';
  const p = parse({ schema: "idea_v1", title, links: ["A"], tags: ["tag"], why: "line\nkey: value" })!;
  const source = { title: "quoted\n---\nnew: title", zoteroKey: "AB123456", url: "https://example.org/#section" };
  const clean = buildCleanNoteMarkdown(p, source, now);
  assert(clean.startsWith("---\nnote_id: "));
  assert(clean.includes("title: " + JSON.stringify(title)));
  assert(clean.includes("  - title: " + JSON.stringify(source.title)));
  assert(clean.includes('    zotero_key: "AB123456"'));
  assert(clean.includes('links: ["[[A]]"]\ntags: ["tag"]'));
  assert(clean.endsWith("---\n\n" + base.body));
  assert.doesNotMatch(buildCleanNoteMarkdown(parse({ links: ["A"] })!, source, now), /^links:/m);
  assert.equal(stripNoteBlock(block({ ...base, body: "Intro\n## Your decision\n- [x] Accept" }), false).proposal, undefined);
  assert.equal(parse({ links: ["a".repeat(201)] }), undefined);
  assert.equal(sanitizeNoteFilename("A: \"claim\" #1 ^b [c]"), "A claim 1 b c");
  assert(Buffer.byteLength(sanitizeNoteFilename("א".repeat(120)), "utf8") <= 180);
  assert(Buffer.byteLength(sanitizeNoteFilename("文".repeat(120)), "utf8") <= 180);
  const review = buildReviewProposalMarkdown(p, source, "P-2026-12-21-51", now);
  assert.match(review, /^---\nproposal:\n  id: "P-2026-12-21-51"\n  action: new\n  target: "Library\/Ideas\/A claim 1.md"/);
  assert(review.includes('  why: "line\\nkey: value"\n  sources_seen: ["zotero-margin"]\n' + clean.slice(4)));
  assert(review.endsWith("\n\n---\n## Your decision\n- [ ] Accept\n- [ ] Reject\n- [ ] Later\n\nComments:\n"));
});
