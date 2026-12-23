import { PIN } from "./fixtures.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paperContext, paperMetaFromOrigin } from "../../src/zotero/t3-host.ts";
import { countOpenReview, createNotebookService, matchPaperNotes, openObsidian, parseVaultNote, scanVault,
  sendNoteToReview, type PaperMeta, type VaultFS } from "../../src/zotero/t3-notebook.ts";
import type { NotebookNoteProposal } from "../../src/t3/contracts.ts";

const paper: PaperMeta = { libraryID: 1, isGroup: false, itemKey: "AB123456", title: "An Example: A Study of Motion",
  doi: "https://doi.org/10.12345/Test.8", attachmentRelFolder: "attachments:Papers/Study Folder/" };
const proposal: NotebookNoteProposal = { schema: "literature_note_v1", targetDir: "Library/Literature",
  title: "A claim", tags: [], links: [], body: "Prose", epistemicStatus: "source_claim" };
const today = new Date(2026, 11, 21, 13);
const source = (ref: string, title = "Claim", schema = "literature_note_v1") =>
  "---\ntitle: " + JSON.stringify(title) + "\nnote_schema: " + schema + "\nsource_refs:\n  - " + ref + "\n---\nPrivate prose.";
const note = (ref: string, path = "test.md") => parseVaultNote(path, source(ref));

async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "margin-")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "vault"), tmp = join(base, "temp"), review = join(root, "Review");
  const books = join(root, "Library/Literature");
  for (const dir of [tmp, review, books]) await mkdir(dir, { recursive: true });
  const reads: string[] = [], temps: string[] = [], lists: string[] = [], launches: string[] = [];
  const fs: VaultFS = {
    exists: (path) => lstat(path).then(() => true, () => false),
    isSymlink: async (path) => (await lstat(path)).isSymbolicLink(),
    isDirectory: async (path) => (await lstat(path)).isDirectory(),
    isFile: async (path) => (await lstat(path)).isFile(),
    statSize: async (path) => (await lstat(path)).size,
    listChildren: async (dir) => { lists.push(dir); return readdir(dir); },
    readUTF8: async (path) => { reads.push(path); return readFile(path, "utf8"); },
    async writeCreateAtomic(path, text, dir) {
      const temp = join(dir, randomUUID() + ".tmp");
      temps.push(temp);
      await writeFile(temp, text, { flag: "wx" });
      try { await link(temp, path); } finally { await unlink(temp); }
    },
  };
  const cfg = { root, vault: "Demo", dirs: ["Library/Literature"], reviewDir: "Review" };
  const launch = (url: string) => { launches.push(url); };
  return { base, books, root, tmp, review, cfg, fs, reads, temps, lists, launches, launch };
}

test("frontmatter handles folded and quoted values, inline sources, markup, and bounded unique wikilinks", () => {
  const parsed = parseVaultNote("Example.md", [
    "---", "title: >-", "  A title:", "  two lines", "note_schema: 'lab_record_v1'",
    "source_refs:", '  - locator: "doi:10.12345/Test.8"', "    title: 'A, B''s paper'", "  - doi: >",
    "      10.4321/second", "---", "# Heading", "- bullet", "| col |", "> [!note]", "> callout",
    "```text", "code [[Hidden]]", "```", "Related: [[First]]", "Possible relevance: maybe", "",
    "[[First|Label]] and [[Second]] with *emphasis*, _italics_, `code` and [a link](https://example.org).",
    "A second line.", "", "![[Embed]] [[Third#Section|Alias]] [[First]] [[4]] [[5]] [[6]] [[7]]",
  ].join("\n"));
  assert.equal(parsed.title, "A title: two lines");
  assert.equal(parsed.schema, "lab");
  assert.deepEqual(parsed.sources, [{ locator: "doi:10.12345/Test.8", title: "A, B's paper" }, { doi: "10.4321/second" }]);
  assert.equal(parsed.excerpt, "Label and Second with emphasis, italics, code and a link. A second line.");
  assert.deepEqual(parsed.links, ["First", "Second", "Third", "4", "5", "6"]);
  const inline = parseVaultNote("A/B.md", '---\nsource_refs: [{title: "A, B", locator: "doi:10.12345/Test.8"}, {doi: 10.4321/foo}]\n---\n' + "x".repeat(270));
  assert.equal(inline.title, "B");
  assert.equal(inline.excerpt.length, 240);
  assert.equal(inline.sources[0]!.title, "A, B");
  assert.equal(matchPaperNotes([inline], paper)[0]?.matchedBy, "doi");
});

test("source priority, exact folder/title boundaries, group library keys and deduplication", () => {
  const by = (ref: string, extra = {}) => matchPaperNotes([note(ref)], { ...paper, ...extra })[0]?.matchedBy;
  assert.equal(by("doi: 10.12345/TEST.8.:"), "doi");
  assert.equal(by('locator: "doi:10.12345/test.8), more"'), "doi");
  assert.equal(by("doi: 10.1016/0022-2836(81)90087-5", { doi: "10.1016/0022-2836(81)90087-5" }), "doi");
  assert.equal(by("doi: 10.1016/0022-2836(81)99999-9", { doi: "10.1016/0022-2836(81)90087-5" }), undefined);
  assert.equal(by("title: AN EXAMPLE  a study of motion!"), undefined);
  assert.equal(by("relative_path: Papers/study folder/"), "path");
  assert.equal(by("relative_path: Study Folder/"), "path");
  assert.equal(by("relative_path: Older Study Folder/"), undefined);
  assert.equal(by("relative_path: Other/Study Folder/"), undefined);
  assert.equal(by("zotero_key: AB123456"), "zotero_key");
  assert.equal(by("zotero_key: AB123456", { isGroup: true }), undefined);
  assert.equal(by("zotero_key: ABC", { itemKey: "ABC" }), undefined);
  assert.equal(by("title: AN EXAMPLE  a study of motion!", { doi: undefined }), "title");
  assert.equal(by("title: A short title", { title: "A short title" }), undefined);
  assert.equal(by("title: Different", { title: "Claim" }), undefined);
  assert.equal(matchPaperNotes([parseVaultNote("A.md", source("title: Other", paper.title))], paper).length, 0);
  const index = ["unknown", "project_v1", "experiment_v1", "idea_v1", "literature_note_v1"].map((s) =>
    parseVaultNote(s, source("zotero_key: AB123456", "B", s)));
  const matches = matchPaperNotes([...index, note("zotero_key: AB123456"), note("doi: 10.12345/test.8\n    zotero_key: AB123456"),
    note("relative_path: Study Folder/")], paper);
  assert.deepEqual(matches.map((m) => m.schema), ["literature", "literature", "idea", "lab", "project", "note"]);
  assert.equal(matches[1]!.matchedBy, "doi");
});

test("scan skips symlinks, hidden, oversized and excluded files, including explicit Personal directories", async (t) => {
  const { books, root, fs, cfg, reads, lists } = await fixture(t);
  const content = source("zotero_key: AB123456");
  for (const rel of ["Personal", "Library/Literature/.hidden", "Library/Literature/attachments", "Library/Literature/logs",
    "Library/Literature/one/two/three/four"]) {
    await mkdir(join(root, rel), { recursive: true });
    await writeFile(join(root, rel, "Skip.md"), content);
  }
  await writeFile(join(books, ".hidden.md"), content);
  await writeFile(join(books, "Large.md"), "x".repeat(65537));
  await writeFile(join(books, "OK.md"), content);
  await symlink(join(root, "Personal"), join(books, "Linked"));
  await symlink(join(root, "Personal/Skip.md"), join(books, "Link.md"));
  await symlink(join(books, "missing"), join(books, "Dangling.md"));
  const index = await scanVault({ ...cfg, dirs: [...cfg.dirs, "Personal", "Personal/More"] }, fs);
  assert.deepEqual(index.map((m) => m.title), ["Claim"]);
  assert.deepEqual(reads, [join(books, "OK.md")]);
  assert(!lists.some((dir) => dir.includes("Personal")));
});

test("configured paths reject traversal and symlinked roots, ancestors, subdirectories and review folders", async (t) => {
  const { base, root, tmp, cfg, fs, launch } = await fixture(t);
  await symlink(root, join(base, "alias"));
  await symlink(join(root, "Library"), join(root, "Alias"));
  for (const bad of ["../Review", "Library//Ideas", "Library/./Ideas", "/Review", "Library\\Ideas", ".git", "Alias/Literature"]) {
    await assert.rejects(scanVault({ ...cfg, dirs: [bad] }, fs));
    await assert.rejects(sendNoteToReview({ ...cfg, reviewDir: bad }, proposal, paper, tmp, fs, today, launch));
  }
  for (const bad of ["relative", join(base, "alias"), join(base, "alias/Library")]) {
    await assert.rejects(scanVault({ ...cfg, root: bad }, fs));
    await assert.rejects(sendNoteToReview({ ...cfg, root: bad }, proposal, paper, tmp, fs, today, launch));
  }
  await assert.rejects(sendNoteToReview(cfg, proposal, paper, join(root, "tmp"), fs, today, launch));
  await symlink(root, join(base, "temp-link"));
  await assert.rejects(sendNoteToReview(cfg, proposal, paper, join(base, "temp-link"), fs, today, launch));
});

test("review decisions and comments count only under the monitor heading", async (t) => {
  const { review, fs, cfg } = await fixture(t);
  const decisions = ["- [x] Accept", "- [X] Reject", "- [x] Later", "Comments:\n more", "Comments:   \n", "- [ ] Accept"];
  for (const [i, dec] of decisions.entries())
    await writeFile(join(review, "P-2026-12-20-" + i + " file.md"), "- [x] Accept\nComments: old\n## Your decision\n" + dec);
  await writeFile(join(review, "P-2026-12-21-50 waiting.md"), "Comments: body only");
  await writeFile(join(review, "Other.md"), "");
  await symlink(join(review, "Other.md"), join(review, "P-2026-12-20-90 link.md"));
  assert.equal(await countOpenReview(cfg, fs), 3);
});

test("review uses actual metadata and outside-vault temporary files, never overwrites, and opens by relative path", async (t) => {
  const { cfg, review, tmp, fs, launch, launches, temps } = await fixture(t);
  const fake = { ...proposal, doi: "10.1234/fake", zoteroKey: "FAKEKEY1" };
  const result = await sendNoteToReview(cfg, fake, paper, tmp, fs, today, launch);
  assert.equal(result.id, "P-2026-12-21-51");
  assert.match(result.filename, /^P-\d{4}-\d{2}-\d{2}-\d+ .*\.md$/);
  assert.equal(result.openReviewCount, 1);
  const path = join(review, result.filename), content = await readFile(path, "utf8");
  assert.doesNotMatch(content, /fake|FAKEKEY1/);
  assert.equal(matchPaperNotes([parseVaultNote(result.relativePath, content)], paper)[0]!.matchedBy, "doi");
  assert.match(content, /zotero_key: "AB123456"/);
  assert.match(content, /relative_path: "Papers\/Study Folder\/"/);
  await assert.rejects(fs.writeCreateAtomic(path, "overwrite", tmp), { code: "EEXIST" });
  assert.equal(await readFile(path, "utf8"), content);
  assert(temps.every((name) => name.startsWith(tmp + "/")));
  assert.deepEqual(await readdir(tmp), []);
  result.open();
  assert.equal(launches[0], "obsidian://open?vault=Demo&file=" + encodeURIComponent(result.relativePath));
  assert.equal((await sendNoteToReview(cfg, proposal, paper, tmp, fs, today, launch)).id, "P-2026-12-21-52");
});

test("Obsidian URI encodes each parameter and rejects controls and empty paths", () => {
  let uri = "";
  const launch = (value: string) => { uri = value; };
  openObsidian("A & B", "/../Notes/One #א", launch);
  assert.equal(uri, "obsidian://open?vault=A%20%26%20B&file=Notes%2FOne%20%23%D7%90");
  for (const invalid of ["", " ", "\n", "x\x00", "\t"]) {
    assert.throws(() => openObsidian(invalid, "Note", launch));
    assert.throws(() => openObsidian("Demo", invalid, launch));
  }
  assert.throws(() => openObsidian("Demo", "../", launch));
});

test("service coalesces scans, expires after 30s, limits UTF-8 context, and invalidates on write", async (t) => {
  const { books, cfg, tmp, fs, launch, launches, reads } = await fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: today });
  await writeFile(join(books, "A.md"), source("zotero_key: AB123456", "Claim"));
  await writeFile(join(books, "B.md"), source("title: different", "文".repeat(1500)));
  const service = createNotebookService(cfg, tmp, launch, fs);
  assert.equal(service.cachedContextForPaper(paper).matchedNotes.length, 0);
  assert.match(service.cachedContextForPaper(paper).reviewRule, /za-note/);
  const [lookup, context] = await Promise.all([service.lookup(paper), service.contextForPaper(paper)]);
  assert.equal(lookup.matches[0]!.excerpt, "Private prose.");
  assert.deepEqual(context.matchedNotes, [{ relativePath: "Library/Literature/A.md", schema: "literature", title: "Claim" }]);
  assert.doesNotMatch(JSON.stringify(context), /Private prose/);
  assert(Buffer.byteLength(JSON.stringify(context.libraryTitles)) <= 4000);
  assert.deepEqual(service.cachedContextForPaper(paper), context);
  lookup.matches[0]!.open();
  lookup.matches[0]!.openLink("Related");
  assert.equal(launches.length, 2);
  assert.doesNotMatch(service.formatMarkdown(proposal, paper), /proposal:|Your decision/);
  t.mock.timers.tick(29_999);
  await service.lookup(paper);
  assert.equal(reads.length, 2);
  t.mock.timers.tick(1);
  assert.match(service.cachedContextForPaper(paper).reviewRule, /za-note/);
  await service.lookup(paper);
  assert.ok(reads.length >= 4);
  await service.sendToReview(proposal, paper);
  assert.match(service.cachedContextForPaper(paper).reviewRule, /za-note/);
  assert.equal((await service.lookup(paper)).openReviewCount, 1);
});

test("paper context drops library titles before clipping quotes without mutating cached context", () => {
  const origin = { key: "1:AB123456" as const, title: paper.title };
  const quote = "文".repeat(19000);
  const intent = { text: "question", draftRevision: 0, target: { instanceId: "codex", model: "test" }, chips: [
    { id: "1", kind: "selection" as const, label: "quote", ref: { libraryID: 1 }, auto: false, pinned: true, text: quote },
  ] };
  const context = { libraryTitles: ["文".repeat(1300)], matchedNotes: [], reviewRule: "Review" };
  const payload = paperContext(PIN, origin, intent, undefined, context).records[0]!.payload as any;
  assert(Buffer.byteLength(JSON.stringify(payload)) <= 60_000);
  assert.equal(payload.quotes[0].text, quote);
  assert.equal(payload.notebook.libraryTitles, undefined);
  assert.equal(payload.notebook.reviewRule, "Review");
  assert.equal(context.libraryTitles.length, 1);
});

test("origin metadata uses linked files only and handles a missing item", (t) => {
  const fields: Record<string, string> = { DOI: paper.doi!, title: paper.title, firstCreator: "Example", date: "2024-01-01",
    publicationTitle: "Journal", url: "https://example.org/" };
  const items: Record<string, unknown> = {
    AB123456: { getField: (name: string) => fields[name], library: { isGroup: true } },
    CD123456: { attachmentPath: "attachments:Papers/Study Folder/article.pdf", attachmentLinkMode: 2 },
    EF123456: { attachmentPath: "attachments:Wrong/file.pdf", attachmentLinkMode: 1 },
  };
  const scope = globalThis as any, previous = scope.Zotero;
  scope.Zotero = { Items: { getByLibraryAndKey: (_: number, key: string) => items[key] }, Attachments: { LINK_MODE_LINKED_FILE: 2 } };
  t.after(() => { if (previous === undefined) delete scope.Zotero; else scope.Zotero = previous; });
  const origin = { key: "1:AB123456" as const, title: "Fallback", attachments: ["EF123456", "CD123456"] };
  assert.deepEqual(paperMetaFromOrigin(origin), { ...paper, isGroup: true, authorsYearLocator: "Example, 2024, Journal",
    url: fields.url, attachmentRelFolder: "Papers/Study Folder/" });
  assert.equal(paperMetaFromOrigin({ ...origin, attachmentKey: "EF123456" }).attachmentRelFolder, undefined);
  assert.equal(paperMetaFromOrigin({ ...origin, key: "1:ZZ123456" }).title, "Fallback");
});

test("the 500-note scan budget is shared across configured directories", async (t) => {
  const { books, root, cfg, fs, reads } = await fixture(t);
  const ideas = join(root, "Library/Ideas");
  await mkdir(ideas);
  for (let i = 0; i < 503; i++) await writeFile(join(i < 250 ? books : ideas, i + ".md"), "# Heading");
  const notes = await scanVault({ ...cfg, dirs: [...cfg.dirs, "Library/Ideas"] }, fs);
  assert.equal(notes.length, 500);
  assert.equal(reads.length, 500);
});

test("concurrent submissions with different titles receive distinct IDs", async (t) => {
  const { cfg, tmp, launch, fs } = await fixture(t);
  const service = createNotebookService(cfg, tmp, launch, fs);
  const results = await Promise.all(["First", "Second"].map((title) => service.sendToReview({ ...proposal, title }, paper)));
  assert.notEqual(results[0]!.id, results[1]!.id);
  assert.equal(results[1]!.openReviewCount, 2);
});

test("a folded first list field ends at the next source key and table rows are not prose", () => {
  const note = parseVaultNote("N.md", [
    "---", "source_refs:", "  - title: >-", "      First line", "      second line", "    doi: 10.12345/test.8",
    "---", "Column | Value", "--- | ---", "Row | Value", "", "First real paragraph.",
  ].join("\n"));
  assert.deepEqual(note.sources, [{ title: "First line second line", doi: "10.12345/test.8" }]);
  assert.equal(note.excerpt, "First real paragraph.");
});

test("scan skips unreadable files and sendNoteToReview succeeds even if post-write recount fails", async (t) => {
  const { books, cfg, tmp, fs, launch } = await fixture(t);
  await writeFile(join(books, "Bad.md"), source("zotero_key: AB123456", "Bad"));
  await writeFile(join(books, "Good.md"), source("zotero_key: AB123456", "Good"));
  const origRead = fs.readUTF8.bind(fs);
  let failReviewReads = false;
  const flakyFS: VaultFS = {
    ...fs,
    readUTF8: async (p) => {
      if (p.endsWith("Bad.md")) throw new Error("invalid UTF-8");
      if (failReviewReads && p.includes("/Review/")) throw new Error("recount boom");
      return origRead(p);
    },
    listChildren: async (dir) => {
      if (failReviewReads && dir.endsWith("/Review")) {
        const list = await fs.listChildren(dir);
        if (list.length > 0) throw new Error("recount boom");
        return list;
      }
      return fs.listChildren(dir);
    },
  };
  const notes = await scanVault(cfg, flakyFS);
  assert.deepEqual(notes.map((n) => n.title), ["Good"]);
  failReviewReads = true;
  const sent = await sendNoteToReview(cfg, proposal, paper, tmp, flakyFS, today, launch, 4);
  assert.equal(sent.id, "P-2026-12-21-51");
  assert.equal(sent.openReviewCount, 5);
});
