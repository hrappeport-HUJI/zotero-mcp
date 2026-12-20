import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyMark,
  linkIntent,
  recoverUndo,
  parseMarks,
  stripMarksBlock,
  recoverWrite,
  reconcileAnchor,
  relink,
  type Journal,
  type LiveMark,
  type NativeMarks,
  type SavedAnchor,
} from "../../src/t3/marks.ts";
import { discussionMenu, installDiscussionMenu, resolveOrigin } from "../../src/zotero/t3-host.ts";
import { proposalKey, trackHashes } from "../../src/t3/client.ts";
import { nativeFields, placement, readerFilter, nativeMarks, tag } from "../../src/zotero/t3-marks.ts";
import { findQuote } from "../../src/zotero/quote.ts";
import { blank, type Papers } from "../../src/t3/papers.ts";

const origin = { key: "1:CM6LVVL5" as const, title: "Attention", attachmentKey: "WYFP449A" };
const ref = { libraryID: 1, attachmentKey: origin.attachmentKey, itemKey: "CM6LVVL5", pageIndex: 4, pageLabel: "5" };
const by = { instanceId: null, driver: null, model: null, basis: "unknown" as const };
const good = [
  { kind: "highlight", page: 5, quote: "These are concatenated and once again projected", comment: "Evidence" },
  { kind: "area", page: 4, rect: [0.1, 0.2, 0.3, 0.4], comment: "Figure" },
  { kind: "note", page: 2, at: [0, 1], comment: "Check" },
];
const parse = (text: string) => parseMarks(text, origin, "T", "S", "row", by);
const block = (marks: unknown[], attachmentKey = ref.attachmentKey, v = 1) =>
  "```za-marks\n" + JSON.stringify({ v, attachmentKey, marks }) + "\n```";
const examples = parse(block(good));

test("proposals have stable source indices, source batch, attribution and zero-based native page", () => {
  assert.deepEqual(
    examples.map((m) => m.kind),
    ["highlight", "area", "note"],
  );
  assert.deepEqual(examples[0]!.ref, ref);
  assert.deepEqual(
    examples.map((m) => m.id),
    [0, 1, 2].map((i) => JSON.stringify(["T", "S", i])),
  );
  assert(examples.every((m) => m.batchId === "row" && m.rowKey === "row" && m.state === "proposed" && m.by === by));
  assert.deepEqual(parse(block(good).replaceAll("\n", "\r\n")), examples);
  assert.deepEqual(parse(block([null, good[1]]))[0]?.id, examples[1]!.id);
  assert.deepEqual(parse(block(good) + "\n" + block(good)), examples);
});
test("only the first valid block contributes unique marks, keeping original indices and bounding untrusted fields", () => {
  const many = parse(block(Array.from({ length: 5000 }, (_, i) => ({ ...good[2], page: i + 1 }))));
  assert.equal(many.length, 50);
  assert.equal(many[49]?.id, JSON.stringify(["T", "S", 49]));
  const limit = { ...good[0], quote: "q".repeat(1024), comment: "a".repeat(2048) };
  const values = [
    limit,
    limit,
    { ...limit, quote: limit.quote + "q" },
    { ...limit, comment: limit.comment + "a" },
    good[1],
    good[1],
    good[2],
    good[2],
    { ...good[2], comment: "different" },
  ];
  const marks = parse([block(good, "FOREIGN1"), block(values), block(good)].join("\n"));
  assert.deepEqual(
    marks.map((m) => JSON.parse(m.id)[2]),
    [0, 4, 6, 8],
  );
});
test("untrusted JSON cannot choose a key or authorize an update, foreign PDF or invalid geometry", () => {
  for (const text of [
    block(good, "YSPT9URM"),
    block(good, undefined, 2),
    "\n```za-marks\n{\n```",
    block(good).slice(0, -3),
    block(good).replace("za-marks", "json"),
    block(good).replace('"marks":', '"other":'),
  ])
    assert.deepEqual(parse(text), []);
  assert.equal(
    parse(block([{ ...good[2], annotationKey: "SPUBCW9A", state: "written", key: "key" }]))[0]?.ref.annotationKey,
    undefined,
  );
  assert.equal(parse(block([{ ...good[2], annotationKey: "SPUBCW9A", state: "written" }]))[0]?.state, "proposed");
  assert.deepEqual(
    parse(
      block([
        ...[0, -1, 1.2, null, "4", 1e100].map((page) => ({ ...good[0], page })),
        ...[
          [0, 0, 0, 1],
          [0, -1, 1, 1],
          [0, 0, 1.1, 1],
          [0.4, 0.1, 0.62, 0.2],
          [0.1, 0.9, 0.1, 0.2],
          ["1", 0, 1, 1],
          null,
          [],
        ].map((rect) => ({ ...good[1], rect })),
        ...[
          [2, 0],
          [1, 1, 1],
          [null, 0],
          ["0", 1],
        ].map((at) => ({ ...good[2], at })),
        { ...good[0], quote: "  " },
        { ...good[2], comment: 5 },
        { kind: "area", page: 1, quote: "not a box" },
        { ...good[2], kind: "ink" },
        { ...good[1], at: [0, 0] },
        null,
        {},
      ]),
    ),
    [],
  );
});
const page = {
  view: [0, 0, 600, 800],
  getViewport: () => ({ width: 600, height: 800, convertToPdfPoint: (x: number, y: number) => [x, 800 - y] }),
};
const glyphs = (s: string) => [...s].map((c, i) => ({ c, rect: [i, 30, i + 1, 40], lineBreakAfter: i === 12 }));
test("PDF marks require unique complete quotes, never an adjacent page, partial phrase or ambiguous match", () => {
  const quote = examples[0]!.quote!;
  assert.deepEqual(findQuote(glyphs(quote), quote, true), [0, quote.length - 1]);
  assert.equal(findQuote(glyphs(quote + " " + quote), quote, true), null);
  assert.equal(findQuote(glyphs(quote), quote + " extra words that do not occur", true), null);
  assert.throws(() => placement(examples[0]!, glyphs(quote + " " + quote), page, "v"), { code: "invalid" });
  assert.equal(placement(examples[0]!, glyphs(quote), page, "v").position.rects.length, 2);
  assert.deepEqual(placement(examples[1]!, [], page, "4").position.rects[0]?.map(Math.round), [60, 320, 240, 640]);
  assert.deepEqual(placement(examples[2]!, [], page, "2").position.rects, [[0, 0, 22, 22]]);
});
test("highlight text comes directly from the matched PDF glyphs and tiny matches fail", () => {
  const text = "The  ORIGINAL, mixed-Case PDF";
  const proposal = { ...examples[0]!, quote: "the original mixed case pdf" };
  const place = placement(proposal, glyphs("..." + text + "..."), page, "5");
  assert.equal(nativeFields(proposal, place).text, text);
  assert.equal(findQuote(glyphs(text), "PDF", true), null);
});

function harness() {
  const history: Journal[] = [];
  const db = new Map<string, LiveMark>();
  let saves = 0,
    deletes = 0,
    flashes = 0;
  const key = "ZZZZZZZ2";
  const host: NativeMarks = {
    hash: async () => "hash",
    annotation: async () => undefined,
    filter: () => "unsupported",
    prepare: async (m) => ({
      key,
      fingerprint: "content",
      async save() {
        assert.equal(history.at(-1)?.state, "writing");
        assert.equal(history.at(-1)?.ref.annotationKey, key);
        saves++;
        db.set(key, { ref: { ...m.ref, annotationKey: key }, tagged: true, version: "1", fingerprint: "content" });
      },
    }),
    read: async (r) => db.get(r.annotationKey!),
    async flash() {
      flashes++;
    },
    async erase(e) {
      deletes++;
      db.delete(e.ref.annotationKey!);
      return undefined;
    },
  };
  const apply = (action: Parameters<typeof applyMark>[0]) =>
    applyMark(action, { ...examples[0]!, state: history.at(-1)?.state ?? "proposed" }, history.at(-1), host, async (entry) => {
      history.push(entry);
    });
  return { history, key, db, host, apply, counts: () => [saves, deletes, flashes] };
}
test("a batch spanning two PDFs checks each attachment against its own original hash", async () => {
  const { host } = harness();
  const a = examples[0]!;
  const b = { ...examples[1]!, ref: { ...ref, attachmentKey: "PDFOTHER" } };
  host.hash = async (r) => "hash-" + r.attachmentKey;
  for (const previous of [undefined, { [a.batchId]: "hash-" + a.ref.attachmentKey }]) {
    const hashes = await trackHashes([a, b], previous, host);
    assert.equal(hashes?.[proposalKey(a)], await host.hash(a.ref));
    assert.equal(hashes?.[proposalKey(b)], await host.hash(b.ref));
    host.hash = async () => "changed";
    assert.equal(await trackHashes([a, b], hashes, host), hashes);
    host.hash = async (r) => "hash-" + r.attachmentKey;
  }
});

test("uncertain save after commit adopts only a verified match, even across restart", async () => {
  const { apply, host, history, counts } = harness();
  const prepare = host.prepare;
  host.prepare = async (m) => {
    const plan = await prepare(m);
    return {
      ...plan,
      async save() {
        await plan.save();
        throw Error("lost reply");
      },
    };
  };
  assert.equal(await apply("accept"), undefined);
  assert.deepEqual(
    history.map((x) => x.state),
    ["writing", "written"],
  );
  assert.deepEqual(await recoverWrite(history[0]!, host), history[1]);
  assert.equal(await apply("accept"), "stale");
  assert.deepEqual(counts(), [1, 0, 0]);
  assert.equal(await apply("undo"), undefined);
  assert.equal(await apply("undo"), "stale");
  assert.deepEqual(counts(), [1, 1, 0]);
  assert.equal((await recoverWrite(history[0]!, host)).state, "conflict");
});
test("retry only after confirmed absence, preserving the generated key, and never erase twice", async () => {
  const { host, apply, history, counts } = harness();
  const prepare = host.prepare;
  let attempts = 0;
  host.prepare = async (m) => {
    const plan = await prepare(m);
    return {
      ...plan,
      async save() {
        if (!attempts++) throw Error("before commit");
        await plan.save();
      },
    };
  };
  await apply("accept");
  assert.equal(attempts, 2);
  const erase = host.erase;
  host.erase = async (e) => {
    await erase(e);
    throw Error("lost delete acknowledgement");
  };
  await assert.rejects(apply("undo"));
  assert.equal(history.at(-1)?.state, "conflict");
  assert.equal(await apply("undo"), "conflict");
  assert.deepEqual(counts(), [1, 1, 0]);
});
test("Undo checks the guard before recording an interrupted erase", async () => {
  const { apply, host, history, counts } = harness();
  await apply("accept");
  host.guard = async () => {
    throw Error("guard failed");
  };
  await assert.rejects(apply("undo"), /guard failed/);
  assert.equal(history.at(-1)?.state, "written");
  assert.deepEqual(counts(), [1, 0, 0]);
});

test("read-only interrupted Undo recovery requires absence or an exact match, and never adopts a failed write", async () => {
  const { apply, host, history, counts, db, key } = harness();
  await apply("accept");
  host.erase = async () => {
    throw Error("interrupted");
  };
  await assert.rejects(apply("undo"));
  const entry = history.at(-1)!;
  assert.equal(entry.state, "conflict");
  const live = db.get(key)!;
  assert.equal((await recoverUndo(entry, host)).state, "written");
  assert.equal((await recoverUndo({ ...entry, reason: "Attachment or key changed before save" }, host)).state, "conflict");
  for (const change of [
    { version: "2" },
    { fingerprint: "edited" },
    { tagged: false },
    { ref: { ...live.ref, libraryID: 2 } },
    { ref: { ...live.ref, attachmentKey: "PDFOTHER" } },
    { ref: { ...live.ref, itemKey: "NEWPAPER" } },
  ]) {
    db.set(key, { ...live, ...change });
    assert.equal(await recoverUndo(entry, host), entry);
  }
  db.delete(key);
  assert.equal((await recoverUndo(entry, host)).state, "undone");
  assert.deepEqual(counts(), [1, 0, 0]);
});

test("undo protects edited, retagged, changed dateModified, moved, cross-library and missing marks", async () => {
  for (const [change, reason] of [
    [{ fingerprint: "new" }, "edited"],
    [{ tagged: false }, "edited"],
    [{ version: "2" }, "edited"],
    [{ ref: { ...ref, annotationKey: "ZZZZZZZ2", attachmentKey: "YSPT9URM" } }, "moved"],
    [{ ref: { ...ref, annotationKey: "ZZZZZZZ2", libraryID: 2 } }, "moved"],
    [null, "missing"],
  ] as const) {
    const { apply, db, key, counts } = harness();
    await apply("accept");
    if (change) db.set(key, { ...db.get(key)!, ...change });
    else db.delete(key);
    assert.equal(await apply("undo"), reason);
    assert.deepEqual(counts(), [1, 0, 0]);
  }
});
test("flash, dismiss, stale clicks and colliding keys perform no Zotero writes", async () => {
  const { apply, db, key, counts, history } = harness();
  db.set(key, { ref: { ...ref, annotationKey: key }, tagged: true, fingerprint: "other", version: "1" });
  assert.equal(await apply("accept"), "conflict");
  await apply("flash");
  assert.equal(history.length, 0);
  await apply("dismiss");
  assert.equal(await apply("accept"), "stale");
  assert.deepEqual(counts(), [0, 0, 1]);
});
test("transient annotation, parse and PDF errors stay linked and clear after a successful retry", async () => {
  const { host } = harness();
  const chip = {
    id: "c",
    kind: "annotation" as const,
    label: "Annotation",
    text: "quoted",
    auto: false,
    pinned: true,
    ref: { ...ref, annotationKey: "SPUBCW9A" },
  };
  host.annotation = async () => {
    throw new SyntaxError("position unavailable");
  };
  host.hash = async () => {
    throw Error("stat failed");
  };
  const { anchors } = await linkIntent(
    origin,
    blank(),
    {
      chips: [chip],
      draftRevision: 0,
      text: "question",
      target: { instanceId: "i", model: "m" },
    },
    () => "id",
    host,
  );
  const a = anchors[0]!;
  assert.equal(a.state, "linked");
  assert(a.reason);
  const retry = await reconcileAnchor(origin, { ...a, reason: undefined }, host);
  assert.equal(retry.state, "linked");
  assert(retry.reason);
  host.hash = async () => "hash";
  assert.equal((await reconcileAnchor(origin, retry, host)).state, "linked");
  host.annotation = async () => ({ ...a, position: "initial", quote: "quoted" });
  const restored = await reconcileAnchor(origin, retry, host);
  assert.equal(restored.reason, undefined);
  assert.equal(restored.pdfHash, "hash");
  assert.equal(restored.position, "initial");
  host.annotation = async () => ({ ...a, position: "changed" });
  assert.equal((await reconcileAnchor(origin, restored, host)).state, "orphaned");
});

test("relink prevents duplicate discussions and preserves cached evidence when the destination lacks it", async () => {
  const { host, key } = harness();
  const a: SavedAnchor = {
    id: "old",
    kind: "area",
    ref,
    state: "orphaned",
    label: "box",
    rowKeys: ["r"],
    quote: "cached",
    image: { mime: "image/png", data: "cG5n" },
    imageHash: "abcd",
  };
  const live = { kind: "highlight" as const, ref: { ...ref, annotationKey: key }, label: "new", position: "position" };
  host.annotation = async () => live;
  await assert.rejects(relink(origin, a, key, host, [{ ...a, ...live, id: "other", state: "linked" }]), { code: "invalid" });
  const next = await relink(origin, a, key, host, [a]);
  assert.equal(next.quote, a.quote);
  assert.equal(next.image, a.image);
  assert.equal(next.imageHash, a.imageHash);
  assert.equal((await reconcileAnchor(origin, next, host)).state, "linked");
});

test("orphaning preserves cached area, comment and rows across deletion, move and PDF replacement", async () => {
  const { host } = harness();
  const a: SavedAnchor = {
    id: "box",
    state: "linked",
    ref: { ...ref, annotationKey: "SPUBCW9A" },
    kind: "area",
    label: "Figure",
    readerComment: "  verbatim\n",
    quote: "evidence",
    image: { mime: "image/png", data: "cG5n" },
    rowKeys: ["one", "two"],
    pdfHash: "hash",
  };
  for (const mode of ["delete", "changed", "move"]) {
    host.hash = async () => (mode === "changed" ? "new" : "hash");
    host.annotation = async () => (mode === "delete" ? undefined : { ...a, ref: { ...a.ref, attachmentKey: "OTHERKEY" } });
    const next = await reconcileAnchor(origin, a, host);
    assert(next.reason);
    assert.deepEqual(next, { ...a, state: "orphaned", reason: next.reason });
    assert.equal((await relink(origin, next, null, host)).state, "unlinked");
    await assert.rejects(relink(origin, next, "SPUBCW9A", host), { code: "invalid" });
  }
});
test("filter clones values into each reader, restores exact prior settings and respects later reader changes", () => {
  const reader = () => ({
    _iframeWindow: {},
    _internalReader: {
      _state: { filter: { tags: ["mine"], colors: ["green"], query: "a", authors: [], enabledTypes: ["note"] } },
    },
    setFilter(next: any) {
      this._internalReader._state.filter = next;
    },
  });
  const a = reader(),
    b = reader(),
    before = structuredClone(a._internalReader._state.filter);
  let clones = 0;
  Object.assign(globalThis, {
    Components: {
      utils: {
        cloneInto: (v: any, w: any) => {
          assert(w);
          clones++;
          return structuredClone(v);
        },
      },
    },
  });
  try {
    assert.equal(readerFilter(a, "10.1.0", true), "unsupported");
    assert.equal(readerFilter({}, "10.0.11", true), "unsupported");
    assert.equal(readerFilter(a, "10.0.11", true), "on");
    assert.deepEqual(a._internalReader._state.filter.tags, [tag]);
    const state = a._internalReader._state;
    state.filter = Object.fromEntries(Object.entries(state.filter).reverse()) as typeof state.filter;
    assert.equal(readerFilter(b, "10.0.11"), "off");
    assert.equal(readerFilter(a, "10.0.11", true), "on");
    assert.equal(readerFilter(a, "10.0.11", false), "off");
    assert.deepEqual(a._internalReader._state.filter, before);
    assert.equal(clones, 2);
    readerFilter(a, "10.0.11", true);
    a._internalReader._state.filter.tags = ["edited"];
    readerFilter(a, "10.0.11", false);
    assert.deepEqual(a._internalReader._state.filter.tags, ["edited"]);
  } finally {
    Reflect.deleteProperty(globalThis, "Components");
  }
});
test("Reader context menu is synchronous, guarded and only reveals a single linked discussion", () => {
  const events: string[] = [];
  let allowed = true,
    item: any;
  const menu = discussionMenu(
    {
      discussion: (p: string, att: string, key: string) =>
        p === origin.key && att === ref.attachmentKey && key === "A" ? "box" : undefined,
    } as Papers,
    () => events.push("opened"),
    (r) => events.push(r.paperKey, r.anchorId),
    () => allowed,
  );
  let registered!: typeof menu;
  Object.assign(globalThis, {
    Zotero: {
      Reader: {
        registerEventListener(type: string, callback: typeof menu, plugin: string) {
          assert.equal(type, "createAnnotationContextMenu");
          assert.equal(plugin, "chat@zotero-mcp");
          registered = callback;
        },
      },
    },
  });
  try {
    installDiscussionMenu("chat@zotero-mcp", menu);
  } finally {
    Reflect.deleteProperty(globalThis, "Zotero");
  }
  const show = (...ids: string[]) =>
    registered({
      reader: { _item: { libraryID: 1, key: ref.attachmentKey, parentItem: { key: ref.itemKey }, isPDFAttachment: () => true } },
      params: { ids },
      append: (m: any) => {
        item = m;
      },
    });
  show("A", "B");
  assert(!item);
  show("B");
  assert.equal(item.label, "Add to chat in Zotero Agent");
  item = undefined;
  allowed = false;
  show("A");
  assert(!item);
  allowed = true;
  show("A");
  assert.equal(item.label, "Open discussion in Zotero Agent");
  item.onCommand();
  assert.deepEqual(events, ["opened", origin.key, "box"]);
  allowed = false;
  item.onCommand();
  assert.equal(events.length, 3);
});

test("native adapter checks editability, flashes via navigate and creates a separate tagged note", async () => {
  const att = {
    id: 22,
    key: ref.attachmentKey,
    libraryID: 1,
    parentItem: { key: ref.itemKey, libraryID: 1 },
    isPDFAttachment: () => true,
    isEditable: () => true,
  };
  const calls: any[] = [];
  const reader = {
    itemID: 22,
    navigate: (p: any) => calls.push(p),
    _internalReader: {
      _lastView: {
        _pdfPages: [null, { chars: [] }],
        _ensureBasicPageData: async () => {},
        _iframeWindow: { PDFViewerApplication: { pdfDocument: { numPages: 2, getPage: async () => page } } },
      },
    },
  };
  Object.assign(globalThis, {
    Zotero: {
      Reader: { open: async () => reader, _readers: [reader] },
      Items: { getByLibraryAndKey: (_: any, k: string) => (k === att.key ? att : undefined) },
      DataObjectUtilities: { generateKey: () => "ZZZZZZZ2" },
      Annotations: { saveFromJSON: (a: any, j: any) => calls.push([a, j]) },
    },
  });
  try {
    const host = nativeMarks(
      async () => {},
      async () => undefined,
      async () => "hash",
    );
    await host.flash(examples[2]!);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].position.pageIndex, 1);
    const plan = await host.prepare(examples[2]!);
    await plan.save();
    assert.equal(calls[1][0], att);
    assert.equal(calls[1][1].key, "ZZZZZZZ2");
    assert.equal(calls[1][1].type, "note");
    assert.deepEqual(calls[1][1].tags, [{ name: tag }]);
    att.isEditable = () => false;
    await assert.rejects(plan.save(), { code: "invalid" });
    assert.equal(calls.length, 2);
  } finally {
    Reflect.deleteProperty(globalThis, "Zotero");
  }
});

test("standalone PDFs are their own paper without enumerating forbidden attachment children", () => {
  const pdf = {
    key: "WYFP449A",
    libraryID: 1,
    isAttachment: () => true,
    isRegularItem: () => false,
    getDisplayTitle: () => "Paper",
    getAttachments: () => assert.fail(),
  };
  const o = resolveOrigin({ libraryID: 1, attachmentKey: pdf.key }, () => pdf);
  assert.equal(o.key, "1:WYFP449A");
  assert.deepEqual(o.attachments, [pdf.key]);
});
test("a conflicting upsert guard cannot adopt an unrelated matching key", async () => {
  const { apply, host, history, db, key } = harness();
  host.prepare = async (m) => ({
    key,
    fingerprint: "content",
    async save() {
      db.set(key, { ref: { ...m.ref, annotationKey: key }, tagged: true, version: "1", fingerprint: "content" });
      throw { code: "conflict" };
    },
  });
  assert.equal(await apply("accept"), "conflict");
  assert.equal(history.at(-1)?.state, "conflict");
  assert.equal(await apply("undo"), "conflict");
  assert.equal(db.size, 1);
});

test("a sync-only Zotero version bump permits Undo with both current and legacy journals", async () => {
  const att = {
    id: 17,
    key: ref.attachmentKey,
    libraryID: 1,
    parentItem: { key: ref.itemKey, libraryID: 1 },
    isPDFAttachment: () => true,
    isEditable: () => true,
  };
  let erased = 0;
  const ann = {
    key: "SYNC0001",
    libraryID: 1,
    parentID: att.id,
    parentItem: att,
    version: 7,
    dateModified: "2026-12-20 11:00:01",
    isAnnotation: () => true,
    isEditable: () => true,
    getTags: () => [{ tag }],
    annotationType: "highlight",
    annotationPosition: JSON.stringify({ pageIndex: 4, rects: [[0, 0, 10, 10]] }),
    annotationText: "Original text",
    eraseTx: async () => {
      erased++;
    },
  };
  Object.assign(globalThis, {
    Zotero: {
      Items: {
        getByLibraryAndKey: (_: number, key: string) => (key === ann.key ? ann : key === att.key ? att : undefined),
      },
    },
  });
  try {
    const host = nativeMarks(
      async () => {},
      async () => undefined,
    );
    const mark = { ...examples[0]!, state: "written" as const, ref: { ...ref, annotationKey: ann.key } };
    const live = (await host.read(mark.ref))!;
    assert.equal(live.version, ann.dateModified);
    const legacy = JSON.stringify([ann.version, ann.dateModified]);
    ann.version++;
    for (const version of [legacy, live.version]) {
      const entry = { ...live, version, batchId: mark.batchId, state: mark.state };
      const journal: Journal[] = [];
      assert.equal(
        await applyMark("undo", mark, entry, host, async (e) => {
          journal.push(e);
        }),
        undefined,
      );
      assert.equal(journal.at(-1)?.state, "undone");
    }
    assert.equal(erased, 2);
  } finally {
    Reflect.deleteProperty(globalThis, "Zotero");
  }
});

test("bare and folded proposals parse identically and leave only the surrounding answer", () => {
  const folded = "<details><summary>Suggested 3 PDF marks</summary>\n\n" + block(good) + "\n</details>";
  assert.deepEqual(parse(folded), examples);
  const adjacent = "<details><summary>Suggested marks</summary>" + block(good) + "</details>";
  assert.deepEqual(parse(adjacent), examples);
  assert.equal(stripMarksBlock(adjacent, false).text, "");
  assert.deepEqual(parse(block(good)), examples);
  for (const streaming of [true, false]) {
    for (const body of [folded, block(good), folded + "\n\n" + block(good)]) {
      assert.deepEqual(stripMarksBlock("Before\n\n" + body + "\n\nAfter", streaming), {
        text: "Before\n\nAfter", hasIncompleteBlock: false,
      });
    }
  }
});
test("streaming suppresses pending proposal details and fences only while incomplete", () => {
  for (const rest of [
    "```za-marks", "```za-marks\n{", "<details><summary>Suggested 2 PDF marks",
    "<details>za-marks", "<details>\n" + block(good),
  ]) {
    assert.deepEqual(stripMarksBlock("Answer\n" + rest, true), { text: "Answer", hasIncompleteBlock: true });
    assert.equal(stripMarksBlock(rest, false).hasIncompleteBlock, false);
  }
  assert.equal(stripMarksBlock("```za-marks\n{", false).text, "```za-marks\n{");
});
test("malformed details prefixes and repeated hint words leave unrelated text intact", () => {
  const prefix = "<details ".repeat(12000);
  assert.deepEqual(stripMarksBlock(prefix, true), { text: prefix, hasIncompleteBlock: false });
  const words = "<details open>" + "suggested ".repeat(12000);
  assert.deepEqual(stripMarksBlock(words, true), { text: words, hasIncompleteBlock: false });
  const folded = '<details class="proposal" open>\n' + block(good) + "\n</details>";
  assert.equal(stripMarksBlock(prefix + "\n" + folded, false).text, prefix);
});
test("ordinary code, nested examples and unrelated details stay visible and never propose marks", () => {
  const other = "<details><summary>Notes</summary>\n\n```json\n{}\n```\n</details>";
  for (const text of [other, "<details>Explanation", "<details>Other\n```js\n// za-marks", "```ts\nconst name = 'za-marks';",
    "````md\n<details>\n" + block(good) + "\n</details>\n````", "~~~\n" + block(good) + "\n~~~"]) {
    assert.deepEqual(stripMarksBlock(text, true), { text, hasIncompleteBlock: false });
    assert.deepEqual(parse(text), []);
  }
  assert.equal(stripMarksBlock(other + "\n<details>\n" + block(good) + "\n</details>", false).text, other);
});
