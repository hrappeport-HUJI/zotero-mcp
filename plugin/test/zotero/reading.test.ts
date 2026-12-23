import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, unlinkSync, utimesSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { createHost } from "../../src/zotero/host.ts";
import { withDefaults } from "../../src/zotero/defaults.ts";
import {
  attachFigure, createSentImages, onAttachFigure, onFigureDragHover, onLiveFigure, openExternalUrl,
  setFigureDragHover, setLiveFigure, waitForReadingClose,
} from "../../src/zotero/reading.ts";

test("generic startup waits for a reader toolbar, then warms reading once on idle", async (t) => {
  const script = buildSync({
    entryPoints: ["src/zotero/plugin.ts"], bundle: true, write: false, format: "iife", target: "firefox140",
    globalName: "ZoteroChat", platform: "neutral", mainFields: ["module", "main"], charset: "utf8",
    legalComments: "none", minify: true,
    define: { "process.env.NODE_ENV": '"production"', __TEST_HOOKS__: "false", __T3_PROFILE__: '"main"', __T3_CONFIG__: "null" },
  }).outputFiles[0]!;
  t.diagnostic(`generic plugin.js ${script.contents.length} bytes`);
  assert(script.contents.length <= 12_000);
  assert.doesNotMatch(script.text, /za-fig-overlay-style|zotero-t3-demo/);
  const calls: string[] = [];
  let toolbar!: () => void;
  const idle: (() => Promise<void>)[] = [];
  const win = { document: { getElementById: () => null }, requestIdleCallback: (cb: () => Promise<void>) => idle.push(cb) };
  const ctx = {
    Components: { utils: { now: Date.now } }, ChromeUtils: {}, IOUtils: {}, PathUtils: {}, Cc: {}, Ci: {},
    Services: {
      obs: { addObserver() {}, removeObserver() {} },
      scriptloader: { loadSubScript(_: string, scope: any) {
        calls.push("load");
        scope.ZoteroChatPanel = {
          registerReading(id: string) { calls.push(id); }, registerDiscussions: assert.fail,
          waitForReadingClose() { calls.push("closed"); }, waitForTrialClose() {},
        };
      } },
    },
    Zotero: {
      getMainWindow: () => win, getMainWindows: () => [win, { ...win }], logError: assert.fail,
      PreferencePanes: { register: async () => {} },
      Reader: { registerEventListener(type: string, cb: () => void, id: string) {
        if (type === "renderToolbar") {
          assert.equal(id, "stock");
          toolbar = cb;
        }
      } },
    },
  };
  const plugin = runInNewContext(script.text + "\nZoteroChat.createPlugin({ id: 'stock', rootURI: 'test/' })", ctx);
  await plugin.startup();
  assert.deepEqual(calls, []);
  assert.equal(idle.length, 0);
  toolbar();
  toolbar();
  assert.deepEqual(calls, []);
  assert.equal(idle.length, 1);
  await idle[0]!();
  await plugin.shutdown();
  assert.deepEqual(calls, ["load", "stock", "closed"]);
});

test("auto-attach defaults off, migrates the old key and respects a new explicit false", () => {
  assert.equal(withDefaults({}).autoAttach, false);
  assert.equal(withDefaults({ t3AutoAttach: true }).autoAttach, true);
  const migrated = withDefaults({ autoAttach: false, t3AutoAttach: true });
  assert.equal(migrated.autoAttach, false);
  assert.equal(migrated.t3AutoAttach, false);
});

test("cold attachments queue only the latest once, live figures replay, and listeners detach independently", async () => {
  const chip = { kind: "area", ref: { libraryID: 1 }, id: "one", label: "Figure 1", auto: false, pinned: true } as const;
  const event = { paperKey: "1:PAPER123", chip } as const;
  const seen: string[] = [];
  attachFigure({ ...event, chip: { ...chip, id: "old" } });
  attachFigure(event);
  const off = onAttachFigure((e) => seen.push("stock-" + e.chip.id));
  onAttachFigure((e) => seen.push("t3-" + e.chip.id));
  attachFigure(event);
  off();
  attachFigure(event);
  assert.deepEqual(seen, ["stock-one", "stock-one", "t3-one", "t3-one"]);
  setLiveFigure(event);
  onLiveFigure((e) => seen.push(e?.chip.id ?? "cleared"));
  onFigureDragHover((v) => seen.push(String(v)));
  setFigureDragHover(true);
  await waitForReadingClose();
  assert.deepEqual(seen.slice(4), ["one", "true", "cleared", "false"]);
});

test("only bare lowercase Codex thread and Claude Desktop resume UUID URLs reach Zotero", async (t) => {
  const valid = "codex://threads/00000000-fa12-4321-abcd-fabcdef01234";
  const claudeValid = "claude://resume?session=00000000-fa12-4321-abcd-fabcdef01234";
  const launched: string[] = [];
  Object.assign(globalThis, { Zotero: { launchURL: (url: string) => launched.push(url) } });
  t.after(() => { Reflect.deleteProperty(globalThis, "Zotero"); });
  for (const url of [" " + valid, valid + "\n", valid + "?x", valid + "#q", valid + "/", valid + "\0",
    valid.replace("codex", "CODEX"), valid.replace("threads", "Threads"), valid.replace("fa12", "fA12"),
    valid.slice(1), valid.slice(0, -1), valid.replace("codex", "file"), valid.replace("codex", "https"),
    " " + claudeValid, claudeValid + "\n", claudeValid + "&x=1", claudeValid + "#q", claudeValid + "/", claudeValid + "\0",
    claudeValid.replace("claude", "CLAUDE"), claudeValid.replace("resume", "Resume"), claudeValid.replace("fa12", "fA12"),
    "claude://code/new", "claude://resume", "claude://other?session=00000000-fa12-4321-abcd-fabcdef01234",
    claudeValid.slice(0, -1)])
    assert.equal(await openExternalUrl(url), false, url);
  assert.equal(await openExternalUrl(valid), true);
  assert.equal(await openExternalUrl(claudeValid), true);
  assert.deepEqual(launched, [valid, claudeValid]);
});

const image = { mime: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=" };
const bytes = Buffer.from(image.data, "base64");
const limit = 10 * 1024 * 1024;

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "za-reading-"));
  const data = join(root, "profile"), base = join(data, "chat-images"), dir = join(base, "session");
  const errors: unknown[] = [];
  let next = 0;
  const win = { atob, btoa, crypto: { randomUUID: () => "img-" + ++next } };
  const io = {
    async makeDirectory(path: string, opts: any) { mkdirSync(path, { mode: opts.permissions }); },
    async getChildren(path: string) { return readdirSync(path).map((name) => join(path, name)); },
    async stat(path: string) { const s = statSync(path); return { size: s.size, lastModified: s.mtimeMs }; },
    async read(path: string) { return readFileSync(path); },
    async write(path: string, data: Uint8Array, opts: any) {
      assert.equal(opts.tmpPath, path + ".tmp");
      writeFileSync(opts.tmpPath, data, { flag: "wx" });
      renameSync(opts.tmpPath, path);
    },
    async setPermissions(path: string, mode: number) { chmodSync(path, mode); },
    async setModificationTime(path: string, ms: number) { utimesSync(path, ms / 1000, ms / 1000); },
    async remove(path: string, opts?: any) { rmSync(path, { recursive: !!opts?.recursive, force: !!opts?.ignoreAbsent }); },
  };
  Object.assign(globalThis, {
    PathUtils: { join, filename: basename }, IOUtils: io,
    Zotero: { logError: (e: unknown) => errors.push(e), getMainWindow: () => win, File: { pathToFile: (path: string) => ({
      exists: () => existsSync(path), isSymlink: () => lstatSync(path).isSymbolicLink(),
      isDirectory: () => statSync(path).isDirectory(), isFile: () => statSync(path).isFile(),
    }) } },
  });
  t.after(async () => {
    await waitForReadingClose();
    for (const key of ["Zotero", "PathUtils", "IOUtils"]) Reflect.deleteProperty(globalThis, key);
    rmSync(root, { recursive: true, force: true });
  });
  return { root, data, base, dir, io, errors, ...createSentImages(data) };
}

test("PNG store validates keys, encoding, signature and size, touches reads and removes session or profile images", async (t) => {
  const f = fixture(t);
  for (const bad of ["", ".", "../escape", "foo/bar", "x".repeat(81), "a\n"]) {
    assert.equal(await f.saveSentImage(bad, image), null);
    assert.equal(await f.loadSentImage("session", bad), null);
  }
  for (const data of ["", image.data + " ", "!???", "cG5n", "a".repeat(4 * Math.ceil(limit / 3) + 4)])
    assert.equal(await f.saveSentImage("session", { ...image, data }), null);
  assert.equal(await f.saveSentImage("session", { ...image, mime: "image/jpeg" }), null);
  assert(!existsSync(f.base));
  const id = await f.saveSentImage("session", image);
  assert(id);
  const path = join(f.dir, id + ".png");
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(f.dir).mode & 0o777, 0o700);
  utimesSync(path, 1, 1);
  assert.deepEqual(await f.loadSentImage("session", id), image);
  assert(statSync(path).mtimeMs > 1000);
  assert.equal(await f.loadSentImage("other", id), null);
  truncateSync(path, limit + 1);
  assert.equal(await f.loadSentImage("session", id), null);
  assert(await f.saveSentImage("other", image));
  await f.deleteSessionImages("session");
  assert(!existsSync(f.dir));
  assert(existsSync(join(f.base, "other")));
  await f.clearAllSentImages();
  assert(!existsSync(f.base));
});

test("quota is shared across sessions, by file count then total bytes, preserving touched images", async (t) => {
  const f = fixture(t);
  mkdirSync(f.dir, { recursive: true });
  for (let i = 0; i < 100; i++) {
    const path = join(f.dir, i + ".png");
    writeFileSync(path, bytes);
    utimesSync(path, i + 1, i + 1);
  }
  assert(await f.loadSentImage("session", "0"));
  assert(await f.saveSentImage("other", image));
  assert.equal(readdirSync(f.dir).length, 99);
  assert(!existsSync(join(f.dir, "1.png")));
  // Stay below the file count limit so that only the byte limit triggers eviction.
  unlinkSync(join(f.dir, "99.png"));
  for (let i = 2; i <= 6; i++) {
    const path = join(f.dir, i + ".png");
    truncateSync(path, limit);
    utimesSync(path, i, i);
  }
  assert(await f.saveSentImage("third", image));
  assert(!existsSync(join(f.dir, "2.png")));
  assert(existsSync(join(f.dir, "3.png")));
  assert(existsSync(join(f.dir, "0.png")));
});

test("links at every directory level, final files and dangling temporary paths cannot redirect image operations", async (t) => {
  const f = fixture(t);
  const target = join(f.root, "elsewhere");
  mkdirSync(target);
  const original = join(target, "original.png");
  writeFileSync(original, bytes);
  for (const path of [f.data, f.base, f.dir]) {
    symlinkSync(target, path, "dir");
    assert.equal(await f.saveSentImage("session", image), null);
    assert.equal(await f.loadSentImage("session", "original"), null);
    await f.deleteSessionImages("session");
    if (path !== f.dir) await f.clearAllSentImages();
    assert.deepEqual(readdirSync(target), ["original.png"]);
    unlinkSync(path);
    mkdirSync(path);
  }
  symlinkSync(original, join(f.dir, "img-4.png"));
  symlinkSync(join(target, "missing"), join(f.dir, "img-5.png.tmp"));
  assert.equal(await f.loadSentImage("session", "img-4"), null);
  assert.equal(await f.saveSentImage("session", image), null);
  assert.equal(await f.saveSentImage("session", image), null);
  assert(await f.saveSentImage("other", image));
  await f.clearAllSentImages();
  assert.deepEqual(readdirSync(target), ["original.png"]);
  assert.deepEqual(readFileSync(original), bytes);
});


test("a failed atomic save cleans up and cannot block subsequent operations", async (t) => {
  const f = fixture(t);
  const write = f.io.write;
  f.io.write = async (_path, data, opts) => {
    writeFileSync(opts.tmpPath, data);
    throw new Error("interrupted");
  };
  assert.equal(await f.saveSentImage("session", image), null);
  assert.deepEqual(readdirSync(f.dir), []);
  f.io.write = write;
  const saved = f.saveSentImage("session", image);
  const deleted = f.deleteSessionImages("session");
  assert(await saved);
  await deleted;
  assert(!existsSync(f.dir));
});

test("pruning removes only stale regular temporary files in session directories", async (t) => {
  const f = fixture(t);
  mkdirSync(f.dir, { recursive: true });
  const stale = join(f.dir, "interrupted.png.tmp");
  const fresh = join(f.dir, "saving.png.tmp");
  const outside = join(f.base, "outside.tmp");
  const link = join(f.dir, "link.tmp");
  for (const path of [stale, fresh, outside]) {
    writeFileSync(path, bytes);
    const time = Date.now() / 1000 - (path === fresh ? 240 : 360);
    utimesSync(path, time, time);
  }
  symlinkSync(outside, link);
  assert(await f.saveSentImage("another", image));
  assert(!existsSync(stale));
  assert(existsSync(fresh));
  assert(existsSync(outside));
  assert(lstatSync(link).isSymbolicLink());
});

test("a pruning failure leaves the newly saved image readable", async (t) => {
  const f = fixture(t);
  const failure = new Error("cannot list sessions");
  const children = f.io.getChildren;
  f.io.getChildren = async (path) => {
    if (path === f.base) throw failure;
    return children(path);
  };
  const id = await f.saveSentImage("session", image);
  assert(id);
  assert.deepEqual(f.errors, [failure]);
  assert.deepEqual(await f.loadSentImage("session", id), image);
});

function panelFixture(t: TestContext) {
  // Dispose before the image fixture drops the Zotero globals.
  t.after(() => { panel.dispose(); Reflect.deleteProperty(globalThis, "Services"); });
  const f = fixture(t);
  const win = {
    document: { getElementById: () => null }, matchMedia: () => ({}),
    Zotero_Tabs: { selectedType: "reader", selectedID: "active" },
    setInterval: () => 1, clearInterval() {},
  };
  Object.assign(globalThis, { Services: { appinfo: { OS: "Darwin" } } });
  Object.assign(Zotero, {
    Profile: { dir: f.root },
    Prefs: { registerObserver() {}, unregisterObserver() {} },
    Reader: { registerEventListener() {}, unregisterEventListener() {} },
    Notifier: { registerObserver() {} },
  });
  const panel = createHost({ id: "test", version: "test", win, dataDir: f.data });
  return { ...f, host: panel.host };
}

test("renderFigure rejects mismatched sources before cropping and honors a ref across reader switches", async (t) => {
  const { host } = panelFixture(t);
  const render = host.reading!.renderFigure!;
  const candidate = { label: "Fig 1", pageIndex: 0, pageLabel: "1", rect: [0, 0, 1, 1] } as const;
  const paperKey = "1:PAPER123";
  const ref = { libraryID: 1, itemKey: "PAPER123", attachmentKey: "PDF12345" };
  const parent = {
    id: 1, libraryID: 1, key: ref.itemKey, deleted: false, isRegularItem: () => true, isAttachment: () => false,
    getAttachments: () => [2], getDisplayTitle: () => "Original",
  };
  const pdf = {
    id: 2, libraryID: 1, key: ref.attachmentKey, parentID: 1, parentItem: parent, deleted: false,
    isAttachment: () => true, isPDFAttachment: () => true,
  };
  const other = {
    key: "OTHER123", libraryID: 1, isRegularItem: () => false, isAttachment: () => true,
    isPDFAttachment: () => true, getDisplayTitle: () => "Other",
  };
  const opened: string[] = [];
  const readers = [other, pdf].map((_item) => ({
    _item, _internalReader: { _primaryView: { _iframeWindow: { PDFViewerApplication: { pdfDocument: {
      numPages: 1, getPage() { opened.push(_item.key); throw new Error("reached PDF.js"); },
    } } } } },
  }));
  Zotero.Items = {
    get: () => pdf,
    getByLibraryAndKey: (_library: number, key: string) => [pdf, parent, other].find((item) => item.key === key),
  };
  Object.assign(Zotero.Reader, { _readers: readers, getByTabID: () => readers[0] });
  await assert.rejects(render({ ...candidate, paperKey }), /different paper/);
  await assert.rejects(render({ ...candidate, ref, paperKey: "1:OTHER123" }), /different paper/);
  await assert.rejects(render({ ...candidate, ref: { ...ref, itemKey: "OTHER123" } }), /no longer belongs/);
  parent.deleted = true;
  await assert.rejects(render({ ...candidate, ref }), { code: "invalid" });
  parent.deleted = false;
  pdf.deleted = true;
  await assert.rejects(render({ ...candidate, ref }), { code: "invalid" });
  pdf.deleted = false;
  pdf.isPDFAttachment = () => false;
  await assert.rejects(render({ ...candidate, ref }), /original PDF/);
  pdf.isPDFAttachment = () => true;
  assert.deepEqual(opened, []);
  await assert.rejects(render({ ...candidate, ref, paperKey }), /reached PDF.js/);
  await assert.rejects(render({ ...candidate, ref }), /reached PDF.js/);
  await assert.rejects(render({ ...candidate, paperKey: "1:OTHER123" }), /reached PDF.js/);
  await assert.rejects(render(candidate), /reached PDF.js/);
  assert.deepEqual(opened, [pdf.key, pdf.key, other.key, other.key]);
});

test("session and history deletions succeed when image cleanup fails", async (t) => {
  const f = panelFixture(t);
  mkdirSync(f.dir, { recursive: true });
  const failure = new Error("cannot remove images");
  const remove = f.io.remove;
  f.io.remove = async (path, opts) => {
    if (path === f.dir || path === f.base) throw failure;
    await remove(path, opts);
  };
  const history = join(f.data, "sessions");
  mkdirSync(history);
  writeFileSync(join(history, "session.jsonl"), "");
  Object.assign(f.io, { writeUTF8: async (path: string, data: string) => writeFileSync(path, data) });
  await f.host.deleteSession("session");
  assert(!existsSync(join(history, "session.jsonl")));
  await f.host.clearHistory();
  assert(!existsSync(history));
  assert.deepEqual(f.errors, [failure, failure]);
});
