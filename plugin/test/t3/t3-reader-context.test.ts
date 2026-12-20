import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import type { ContextChip } from "../../src/types.ts";
import type { Papers } from "../../src/t3/papers.ts";
import { DATA, PIN } from "../../src/t3/wire.ts";
import { ContextTracker } from "../../src/zotero/context.ts";
import { dropChips } from "../../src/zotero/drop.ts";
import { captionMenu, createT3Host, discussionMenu, waitForTrialClose } from "../../src/zotero/t3-host.ts";

function fixture(t: TestContext) {
  const parent = {
    key: "PAPER123", id: 10, libraryID: 1,
    getField: () => "", getDisplayTitle: () => "Paper", getAttachments: () => [11],
    isRegularItem: () => true, isAttachment: () => false,
  };
  const att = {
    key: "ATTACH12", id: 11, libraryID: 1, parentItem: parent, parentID: parent.id, deleted: false,
    isPDFAttachment: () => true, isAttachment: () => true,
  };
  const items = new Map<number, any>([[att.id, att]]);
  function annotation(id: number, annotationType = "highlight", tags: string[] = []) {
    const ann = {
      id, key: "MARK000" + id, annotationType, parentID: att.id, deleted: false,
      annotationPosition: '{"pageIndex":0}', annotationPageLabel: "i",
      annotationText: annotationType === "highlight" ? "Quote " + id : "", annotationComment: "Comment " + id,
      isAnnotation: () => true, getTags: () => tags.map((tag) => ({ tag })),
    };
    items.set(id, ann);
    return ann;
  }
  let notify!: (event: string, type: string, ids: number[]) => void;
  let onPopup!: (event: any) => void;
  let poll!: () => void;
  const win = {
    Zotero_Tabs: { selectedType: "reader", selectedID: "tab" },
    document: { getElementById: () => null },
    setInterval(cb: () => void) { poll = cb; return 1; }, clearInterval() {}, btoa,
  };
  const stats = { pageIndex: 0, pageLabel: "i", pagesCount: 3, canCopy: false };
  const state = { selectedAnnotationIDs: [] as string[], primaryViewStats: stats };
  const reader = { itemID: att.id, _item: att, _window: win, _internalReader: { _state: state } };
  const renders: number[] = [];
  const prefs: Record<string, unknown> = {
    "httpServer.port": PIN.port, useDataDir: true, dataDir: PIN.dataDir,
    "httpServer.enabled": true, "httpServer.localAPI.enabled": true,
  };
  const zotero = {
    Profile: { dir: PIN.profileDir }, DataDirectory: { dir: prefs.dataDir },
    Prefs: { get: (key: string) => prefs[key] },
    getMainWindow: () => win, logError: assert.fail, debug: assert.fail,
    Reader: {
      _readers: [reader], getByTabID: () => reader,
      registerEventListener(_: string, cb: typeof onPopup) { onPopup = cb; }, unregisterEventListener() {},
    },
    Notifier: {
      registerObserver(observer: any, _: unknown, name: string) {
        if (name === "zotero-chat") notify = observer.notify;
        return name;
      },
      unregisterObserver() {},
    },
    Items: {
      get: (id: number) => items.get(id),
      getByLibraryAndKey: (library: number, key: string) => library === 1 && [...items.values()].find((a) => a.key === key),
    },
    Annotations: { getCacheImagePath: (ann: any) => ann.key + ".png" },
    PDFWorker: { async renderAttachmentAnnotations(id: number) { renders.push(id); } },
  };
  const io = { exists: async () => false, read: async () => Uint8Array.of(112, 110, 103) };
  Object.assign(globalThis, { Zotero: zotero, IOUtils: io });
  const tracker = new ContextTracker("chat");
  tracker.start(win);
  tracker.on(() => {});
  const attached: { paperKey: string; chip: ContextChip }[] = [];
  const shown: unknown[] = [];
  let host: ReturnType<typeof createT3Host>;
  // Open a local in-memory port on first click. No bridge or file access.
  function show(owner: unknown) {
    shown.push(owner);
    if (host) return;
    host = createT3Host(DATA, { spawn: assert.fail, run: assert.fail, baseEnv: assert.fail });
    host!.port.onAttachFigure!((event) => attached.push(event));
  }
  t.after(async () => {
    tracker.stop();
    host?.dispose();
    await waitForTrialClose();
    Reflect.deleteProperty(globalThis, "Zotero");
    Reflect.deleteProperty(globalThis, "IOUtils");
  });
  const drop = (...entries: object[]) => dropChips(tracker, {
    getData: (format: string) => format === "zotero/annotation"
      ? JSON.stringify(entries.map((entry) => ({ attachmentItemID: att.id, ...entry }))) : "",
  } as DataTransfer);
  return {
    att, reader, state, stats, win, tracker, annotation, renders, io, drop, attached, shown, show,
    add: (...ids: number[]) => notify("add", "item", ids),
    popup: (text: string) => onPopup({ reader, params: { annotation: { text, position: { pageIndex: 0 } } } }),
    poll: () => poll(), chips: () => tracker.current(win).slice(1),
  };
}

test("separate quote drops keep distinct stable IDs, integer page indices and printed labels", async (t) => {
  const { drop } = fixture(t);
  const quote = { type: "highlight", pageLabel: "i", position: { pageIndex: 0 }, text: "first" };
  const [a] = await drop(quote);
  const [b] = await drop({ ...quote, text: "second" });
  const [same, next, unknown] = await drop(
    { ...quote, id: "UNSAVED1" }, { ...quote, position: { pageIndex: 1 } }, { ...quote, position: { pageIndex: "0" } },
  );
  assert.deepEqual(same, a);
  assert.equal(new Set([a!.id, b!.id, next!.id, unknown!.id]).size, 4);
  assert.match(a!.id, /^selection:ATTACH12:0:/);
  assert.equal(a!.ref.pageLabel, "i");
  assert.equal(a!.ref.pageIndex, 0);
  assert.equal(next!.ref.pageIndex, 1);
  assert(!("pageIndex" in unknown!.ref));
  assert([a, b, next, unknown].every((c) => c?.kind === "selection" && c.pinned && !c.auto));
});

test("saved drops preserve annotation keys, pinned text and rendered areas", async (t) => {
  const { drop, annotation } = fixture(t);
  const text = annotation(1), area = annotation(2, "image");
  const chips = await drop({ id: text.key }, { id: area.key }, { type: "image" });
  assert.deepEqual(chips.map((c) => c.id), ["annotation:" + text.key, "area:" + area.key]);
  assert(chips.every((c) => c.pinned && !c.auto));
  assert.equal(chips[0]!.text, text.annotationText);
  assert.deepEqual(chips[1]!.image, { mime: "image/png", data: "cG5n" });
});

test("only active reader additions are tracked, excluding agent marks and other attachments", (t) => {
  const f = fixture(t);
  const text = f.annotation(1), agent = f.annotation(2, "highlight", ["other", "zotero-agent"]);
  const other = f.annotation(3);
  other.parentID++;
  f.tracker.setActive(false);
  f.add(text.id);
  f.tracker.setActive(true);
  f.add(agent.id, other.id, f.att.id);
  assert.deepEqual(f.chips(), []);
  f.add(text.id, agent.id, other.id);
  const [chip] = f.chips();
  assert.equal(chip!.text, text.annotationText);
  assert.equal(chip!.ref.pageIndex, 0);
  assert(chip!.auto && !chip!.pinned);
  assert.deepEqual(f.renders, []);
  text.deleted = true;
  assert.deepEqual(f.chips(), []);
  text.deleted = false;
  assert.deepEqual(f.chips(), []);
  text.annotationPosition = "{malformed";
  f.add(text.id);
  assert.equal(f.chips()[0]!.ref.pageIndex, undefined);
  text.parentID++;
  assert.deepEqual(f.chips(), []);
  const taggedLater = f.annotation(4);
  f.add(taggedLater.id);
  taggedLater.getTags = () => [{ tag: "zotero-agent" }];
  assert.deepEqual(f.chips(), []);
});

test("page changes, selected annotation IDs and plain text each retire the last toolbar mark", (t) => {
  const f = fixture(t);
  const a = f.annotation(1), b = f.annotation(2);
  f.add(a.id);
  f.stats.pageIndex = 1;
  f.poll();
  f.stats.pageIndex = 0;
  assert.deepEqual(f.chips(), []);
  f.add(a.id);
  f.state.selectedAnnotationIDs = [b.key];
  assert.deepEqual(f.chips().map((c) => c.ref.annotationKey), [b.key]);
  f.state.selectedAnnotationIDs = [];
  assert.deepEqual(f.chips(), []);
  f.add(a.id);
  f.stats.canCopy = true;
  f.popup("fresh selection");
  assert.deepEqual(f.chips().map((c) => c.text), ["fresh selection"]);
  f.stats.canCopy = false;
  assert.deepEqual(f.chips(), []);
});

test("Select Area supplies one live PNG chip with no copy or annotation selection", async (t) => {
  const f = fixture(t);
  const a = f.annotation(1), b = f.annotation(2, "image");
  f.add(a.id, b.id);
  assert.deepEqual(f.chips().map((c) => c.id), ["area:" + b.key]);
  await tick();
  assert.deepEqual(f.chips()[0]!.image, { mime: "image/png", data: "cG5n" });
  assert.deepEqual(f.renders, [f.att.id]);
});

test("Add to chat opens a cold panel and emits the same pinned quote as a drop", async (t) => {
  const f = fixture(t);
  const menu = captionMenu(f.show, () => true);
  const buttons: any[] = [];
  const popup = (text: string) => menu({
    reader: f.reader, params: { annotation: { text, position: { pageIndex: 0 }, pageLabel: "i" } },
    doc: { createElement: () => ({
      setAttribute() {}, addEventListener(_: string, fn: () => void) { Object.assign(this, { click: fn }); },
    }) },
    append: (button: any) => buttons.push(button),
  });
  popup("  Figure 2. Model  ");
  assert.deepEqual(buttons.map((b) => b.textContent), ["Ask about Fig 2", "Add to chat"]);
  assert.deepEqual(f.shown, []);
  await buttons[1].click();
  assert.deepEqual(f.shown, [f.win]);
  const [chip] = await f.drop({ text: "Figure 2. Model", position: { pageIndex: 0 }, pageLabel: "i" });
  assert.deepEqual(f.attached, [{ paperKey: "1:PAPER123", chip }]);
  popup(" A different quote ");
  await buttons[2].click();
  assert.equal(f.attached[1]!.chip.text, "A different quote");
  assert.notEqual(f.attached[1]!.chip.id, chip!.id);
  f.att.deleted = true;
  popup("stale");
  assert.equal(buttons.length, 3);
});

test("annotation menus attach text, comments, rendered or cached PNGs with or without a discussion", async (t) => {
  const f = fixture(t);
  const text = f.annotation(1), note = f.annotation(2, "note"), area = f.annotation(3, "image");
  let allowed = true;
  const menu = discussionMenu({
    discussion: (_paper: string, _att: string, key: string) => key === text.key ? "anchor" : undefined,
  } as Papers, f.show, () => assert.fail("unexpected discussion reveal"), () => allowed);
  const open = (key: string) => {
    const commands: any[] = [];
    menu({ reader: f.reader, params: { ids: [key] }, append: (command: any) => commands.push(command) });
    return commands;
  };
  const linked = open(text.key);
  assert.deepEqual(linked.map((c) => c.label), ["Add to chat in Zotero Agent", "Open discussion in Zotero Agent"]);
  await linked[0].onCommand();
  const unlinked = open(note.key);
  assert.deepEqual(unlinked.map((c) => c.label), ["Add to chat in Zotero Agent"]);
  await unlinked[0].onCommand();
  await open(area.key)[0].onCommand();
  f.io.exists = async () => true;
  await open(area.key)[0].onCommand();
  assert.deepEqual(f.renders, [f.att.id]);
  assert.deepEqual(f.attached.map(({ chip }) => chip.text ?? chip.image?.data), ["Quote 1", "Comment 2", "cG5n", "cG5n"]);
  assert(f.attached.every(({ paperKey, chip }) => paperKey === "1:PAPER123" && !chip.auto && chip.pinned && chip.ref.pageIndex === 0));
  assert.equal(f.attached[2]!.chip.id, "area:" + area.key);
  assert.equal(f.attached[2]!.chip.image?.mime, "image/png");
  const pending = open(area.key)[0].onCommand();
  area.deleted = true;
  await pending;
  text.deleted = true;
  await linked[0].onCommand();
  allowed = false;
  await unlinked[0].onCommand();
  assert.equal(f.attached.length, 4);
});
