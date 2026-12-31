import { PIN, DATA } from "./fixtures.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import type { ContextChip, ZoteroRef } from "../../src/types.ts";
import type { DraggedFigure } from "../../src/t3/contracts.ts";

import { consumeDraggedFigure, onLiveFigure, registerReading, waitForReadingClose } from "../../src/zotero/reading.ts";
import { cliWrapper, createT3Host, registerDiscussions, waitForTrialClose } from "../../src/zotero/t3-host.ts";
import {
  hitFigure, installPdfFigureOverlays, isAnnotationToolActive, isOverChatPanel,
  paddedFigureRect, pageRectToStageRect, resizeCropRect, shortFigureLabel,
  subCropToPageRect, toMainWindowPoint, type Crop,
} from "../../src/zotero/t3-pdf-figures.ts";

test("compact figure labels retain table, panel and supplement identities", () => {
  for (const [label, short] of [
    ["Figure 2", "Fig 2"], ["Extended Data Figure 1", "ED Fig 1"], ["Supplementary Fig. S3A", "Supp Fig S3A"],
    ["Table 1", "Table 1"], ["Graphic 4", "Graphic 4"],
  ] as const) assert.equal(shortFigureLabel(label), short);
});

function rounded(rect: readonly number[] | null | undefined) {
  return rect?.map((v) => Number(v.toFixed(7)));
}
test("figure padding stops at page edges and subfigure drags are clipped to the padded area", () => {
  assert.deepEqual(rounded(paddedFigureRect([0.01, 0.2, 0.4, 0.8])), [0, 0.18, 0.43, 0.82]);
  const outer = paddedFigureRect([0.25, 0.25, 0.5, 0.5], 0.05);
  assert.deepEqual(rounded(subCropToPageRect({ x: 0.25, y: 0.5, w: 0.25, h: 0.5 }, outer)), [0.35, 0.5, 0.15, 0.3]);
  assert.deepEqual(rounded(subCropToPageRect({ x: -0.2, y: 0, w: 1.4, h: 2 }, outer)), [0.2, 0.2, 0.6, 0.6]);
  assert.deepEqual(rounded(subCropToPageRect({ x: 0, y: 0, w: 1, h: 1 }, [0, 0, 1.1, 1.1])), [0, 0, 1, 1]);
  for (const [w, h] of [[0.02, 1], [1, 0.02], [0, 1], [NaN, 1]] as const)
    assert.equal(subCropToPageRect({ x: 0, y: 0, w, h }, outer), null);
});

test("pure helpers: hitFigure, pageRectToStageRect, resizeCropRect, toMainWindowPoint, isOverChatPanel", () => {
  const outer = { id: "a", label: "Figure 1", pageIndex: 0, pageLabel: "1", rect: [0.1, 0.1, 0.8, 0.8] as const, source: "sdt" as const };
  const inner = { id: "b", label: "Figure 1A", pageIndex: 0, pageLabel: "1", rect: [0.2, 0.2, 0.3, 0.3] as const, source: "sdt" as const };
  assert.equal(hitFigure(0.25, 0.25, [outer, inner]), inner);
  assert.equal(hitFigure(0.7, 0.7, [outer, inner]), outer);
  assert.equal(hitFigure(0.05, 0.05, [outer, inner]), null);

  assert.deepEqual(rounded(pageRectToStageRect([0.3, 0.4, 0.2, 0.2], [0.2, 0.2, 0.6, 0.6])), [0.1666667, 0.3333333, 0.3333333, 0.3333333]);
  assert.deepEqual(rounded(pageRectToStageRect([0, 0, 1, 1], [0, 0, 0, 0])), [0, 0, 1, 1]);

  const start: [number, number, number, number] = [0.2, 0.2, 0.4, 0.4];
  assert.deepEqual(rounded(resizeCropRect(start, "move", 0.5, -0.5)), [0.6, 0, 0.4, 0.4]);
  assert.deepEqual(rounded(resizeCropRect(start, "nw", -0.1, 0.1)), [0.1, 0.3, 0.5, 0.3]);
  assert.deepEqual(rounded(resizeCropRect(start, "n", 0.5, 0.5, 0.05)), [0.2, 0.55, 0.4, 0.05]);
  assert.deepEqual(rounded(resizeCropRect(start, "ne", 0.6, -0.5)), [0.2, 0, 0.8, 0.6]);
  assert.deepEqual(rounded(resizeCropRect(start, "e", -0.5, 0, 0.05)), [0.2, 0.2, 0.05, 0.4]);
  assert.deepEqual(rounded(resizeCropRect(start, "se", 0.1, 0.2)), [0.2, 0.2, 0.5, 0.6]);
  assert.deepEqual(rounded(resizeCropRect(start, "s", 0, 0.9)), [0.2, 0.2, 0.4, 0.8]);
  assert.deepEqual(rounded(resizeCropRect(start, "sw", 0.5, 0.1, 0.05)), [0.55, 0.2, 0.05, 0.5]);
  assert.deepEqual(rounded(resizeCropRect(start, "w", -0.5, 0)), [0, 0.2, 0.6, 0.4]);

  const topWin: any = { mozInnerScreenX: 100, mozInnerScreenY: 50 };
  const nestedFrame = { frameElement: { getBoundingClientRect: () => ({ left: 40, top: 20 }), ownerDocument: { defaultView: topWin } } };
  assert.deepEqual(toMainWindowPoint(topWin, nestedFrame, { clientX: 10, clientY: 15 }), { x: 50, y: 35 });
  assert.deepEqual(toMainWindowPoint(topWin, { frameElement: null }, { clientX: 0, clientY: 0, screenX: 220, screenY: 130 }), { x: 120, y: 80 });
  assert.deepEqual(toMainWindowPoint(topWin, {}, { clientX: 7, clientY: 9 }), { x: 7, y: 9 });

  const panel = { hidden: false, getBoundingClientRect: () => ({ left: 400, top: 0, right: 800, bottom: 600, width: 400, height: 600 }) };
  const panelWin = { document: { getElementById: (id: string) => (id === "zmc-panel" ? panel : null) } };
  assert.equal(isOverChatPanel(panelWin, { x: 500, y: 200 }), true);
  assert.equal(isOverChatPanel(panelWin, { x: 300, y: 200 }), false);
  panel.hidden = true;
  assert.equal(isOverChatPanel(panelWin, { x: 500, y: 200 }), false);
});

test("any named reader tool except the pointer takes precedence", () => {
  for (const type of ["area", "highlight", "ink", "note", "future"]) assert(isAnnotationToolActive(type));
  for (const type of ["pointer", "", undefined, null, 1, {}]) assert(!isAnnotationToolActive(type));
});

// Sized nodes and actual event listeners keep this independent of a browser and a live Zotero profile.
class NodeStub extends EventTarget {
  hidden = false;
  children: NodeStub[] = [];
  parent?: NodeStub;
  ownerDocument: any;
  tag: string;
  attrs: Record<string, string> = {};
  className = "";
  textContent = "";
  title = "";
  id = "";
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  capture?: number;
  classList = {
    contains: (name: string) => this.className.split(" ").includes(name),
    toggle: (name: string, on: boolean) => {
      const names = new Set(this.className.split(" "));
      if (on) names.add(name);
      else names.delete(name);
      this.className = [...names].join(" ");
    },
    remove: (name: string) => this.classList.toggle(name, false),
    add: (name: string) => this.classList.toggle(name, true),
  };
  constructor(doc: any, tag = "div") { super(); this.ownerDocument = doc; this.tag = tag; }
  setAttribute(name: string, value: string) { this.attrs[name] = value; }
  focus() {}
  get parentElement() { return this.parent; }
  get isConnected(): boolean { return !!this.parent?.isConnected || this === this.ownerDocument; }
  setPointerCapture(id: number) { this.capture = id; }
  releasePointerCapture() { this.capture = undefined; }
  hasPointerCapture(id: number) { return this.capture === id; }
  getBoundingClientRect() { return { top: 0, left: 0, width: 100, height: 100 }; }
  append(...children: NodeStub[]) { for (const child of children) { child.remove(); child.parent = this; this.children.push(child); } }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = undefined;
  }
  contains(node: NodeStub): boolean { return node === this || this.children.some((child) => child.contains(node)); }
  find(name: string): NodeStub | undefined {
    if (this.classList.contains(name)) return this;
    for (const c of this.children) {
      const child = c.find(name);
      if (child) return child;
    }
  }
  querySelector(name: string) { return this.find(name); }
  emit(type: string, fields: Record<string, unknown> = {}) {
    const { target, ...rest } = fields;
    const ev = Object.assign(new Event(type, { cancelable: true }), rest);
    if ("target" in fields) Object.defineProperty(ev, "target", { value: target, configurable: true });
    this.dispatchEvent(ev);
  }
}

function readerFixture(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const head = new NodeStub(null), page = new NodeStub(null), placeholder = new NodeStub(null);
  const chromeRoot = new NodeStub(null);
  const chatPanel = Object.assign(new NodeStub(null), {
    hidden: false,
    getBoundingClientRect: () => ({ left: 200, top: 0, right: 600, bottom: 400, width: 400, height: 400 }),
  });
  const mainDoc = Object.assign(new NodeStub(null), {
    documentElement: chromeRoot,
    defaultView: null as any,
    getElementById: (id: string) => (id === "zmc-panel" ? chatPanel : null),
    createElementNS: (_ns: string, name: string) => new NodeStub(mainDoc, name),
  });
  chromeRoot.ownerDocument = mainDoc;
  const mainWin = Object.assign(new EventTarget(), { document: mainDoc });
  const selectionState = { isCollapsed: true, removed: 0, removeAllRanges() { this.removed++; this.isCollapsed = true; } };
  const doc = Object.assign(new NodeStub(null), {
    head,
    defaultView: null as any,
    querySelectorAll: () => [page, placeholder],
    querySelector: () => page,
    createElement: (name: string): any => name === "canvas" ? {
      getContext: () => ({ fillRect() {} }), toDataURL: () => "data:image/png;base64,cG5n",
    } : new NodeStub(doc, name),
    createElementNS: (_ns: string, name: string): any => new NodeStub(doc, name),
  });
  for (const node of [doc, head, page, placeholder]) node.ownerDocument = doc;
  doc.append(page);
  doc.append(placeholder);
  doc.append(head);
  page.dataset = { pageNumber: "2", loaded: "true" };
  placeholder.dataset.pageNumber = "1";
  const handlers = new Map<string, (event: any) => void>(), observers = new Map<string, () => void>();
  const bus = {
    on(name: string, cb: (event: any) => void) { assert(!handlers.has(name)); handlers.set(name, cb); },
    off(name: string, cb: (event: any) => void) { assert.equal(handlers.get(name), cb); handlers.delete(name); },
  };
  const pdf = {
    numPages: 2,
    getPage: async () => ({
      imageCoordinates: [],
      getViewport: () => ({ width: 100, height: 100, transform: [1, 0, 0, -1, 0, 100] }),
      getTextContent: async () => ({ items: [] }),
      render: () => ({ promise: Promise.resolve() }),
    }),
  };
  const frame = {
    document: doc,
    frameElement: { getBoundingClientRect: () => ({ left: 0, top: 0 }), ownerDocument: mainDoc },
    getSelection: () => selectionState,
    PDFViewerApplication: { pdfDocument: pdf, eventBus: bus },
  };
  doc.defaultView = frame;
  mainDoc.defaultView = mainWin;
  const view = {
    _iframeWindow: { wrappedJSObject: frame },
    _pageLabels: ["i", "ii"],
    action: null as { type: string } | null,
    pointerDownPosition: null as { pageIndex: number } | null,
    _pointerDownTriggered: false,
    _pointerDownTap: null as unknown,
    _autoScroll: { disabled: 0, disable() { this.disabled++; } },
    _nativeTextSelection: { cleared: 0, up: 0, clear() { this.cleared++; }, handlePointerUp() { this.up++; } },
    clearCalls: 0,
    setSelectionCalls: 0,
    renderCalls: 0,
    _clearPointerAction() {
      this.clearCalls++;
      this.action = null;
      this.pointerDownPosition = null;
      this._pointerDownTriggered = false;
      this._pointerDownTap = null;
      this._autoScroll.disable();
    },
    setSelection() { this.setSelectionCalls++; },
    _render() { this.renderCalls++; },
  };
  const tool = { type: "pointer" };
  const readerState = { tool, selectedAnnotationIDs: [] as string[] };
  const reader = {
    _window: mainWin, _isTabClosed: false,
    _item: { libraryID: 1, key: "ATTACH12", parentItem: { key: "PAPER123" }, isPDFAttachment: () => true },
    _internalReader: { _lastView: view, _state: readerState },
  };
  const scans: number[] = [];
  const zotero = {
    Reader: { _readers: [reader], registerEventListener() {} },
    Notifier: {
      registerObserver(observer: any, _: string[], name: string) { observers.set(name, observer.notify); return name; },
      unregisterObserver(name: string) { observers.delete(name); },
    },
    SDT: { getReader: async () => ({ getPageBlocks: async (n: number) => {
      scans.push(n);
      return [
        { type: "image", anchor: { pageRects: [[1, 25, 50, 75, 75]] } },
        { type: "caption", text: "Figure 2. Map", anchor: { pageRects: [[1, 25, 40, 75, 45]] } },
      ];
    } }) },
    logError: assert.fail, debug: assert.fail,
  };
  Object.assign(globalThis, { Zotero: zotero });
  return { doc, head, page, reader, view, readerState, selectionState, chromeRoot, chatPanel, handlers, observers, scans, tool, zotero };
}

function install(t: TestContext) {
  const fixture = readerFixture(t);
  const shown: unknown[] = [], chips: ContextChip[] = [], drags: (DraggedFigure | null)[] = [];
  const selections: ({ origin: { key: string }; crop: Crop } | null)[] = [];
  const hovers: boolean[] = [];
  const exports: { ref: ZoteroRef; label: string; action: string }[] = [];
  let active = true;
  const dispose = installPdfFigureOverlays({
    allowed: () => active, show: (win) => shown.push(win), setDragged: (fig) => drags.push(fig),
    attach: ({ paperKey, chip }) => { assert.equal(paperKey, "1:PAPER123"); chips.push(chip); },
    select: (sel) => selections.push(sel),
    exportFigure: async (_win, ref, label, action) => {
      exports.push({ ref, label, action });
      return action === "copy" ? "Copied" : null;
    },
    setDropHover: (h) => hovers.push(h),
  });
  t.after(() => { dispose(); Reflect.deleteProperty(globalThis, "Zotero"); });
  return { ...fixture, shown, chips, drags, selections, hovers, exports, dispose, deactivate: () => { active = false; } };
}

test("rendered pages mount once, survive a zoom, yield to the tool, and clean up on tab close and shutdown", async (t) => {
  const f = install(t);
  f.handlers.get("pagesloaded")!({});
  f.handlers.get("pagerendered")!({ pageNumber: 2 });
  await tick();
  assert.deepEqual(f.scans, [1]);
  assert.equal(f.head.children[0]?.id, "za-fig-overlay-style");
  const layer = f.page.find("za-fig-layer")!, box = layer.find("za-fig-box")!;
  assert.equal(layer.dataset.zaPage, "2");
  assert.equal(layer.children.length, 1);
  assert.deepEqual(box.style, { left: "25%", top: "25%", width: "50%", height: "25%" });
  f.page.emit("mousemove", { clientX: 50, clientY: 40 });
  assert(box.classList.contains("za-fig-box--hover"));
  f.page.emit("mousemove", { clientX: 80, clientY: 40 });
  assert(!box.classList.contains("za-fig-box--hover"));
  layer.remove();
  f.handlers.get("pagerendered")!({ pageNumber: 2 });
  await tick();
  assert.deepEqual(f.page.children, [layer]);
  assert.deepEqual(f.scans, [1]);
  f.tool.type = "highlight";
  t.mock.timers.tick(500);
  assert(layer.classList.contains("za-fig-layer--tool"));
  layer.find("za-fig-crop")!.emit("click");
  assert(!layer.find("za-fig-surface"));
  f.tool.type = "pointer";
  t.mock.timers.tick(500);
  assert(!layer.classList.contains("za-fig-layer--tool"));
  f.reader._isTabClosed = true;
  f.observers.get("za-pdf-figures")!();
  t.mock.timers.tick(500);
  assert(!layer.isConnected);
  assert.equal(f.head.children.length, 0);
  assert.equal(f.handlers.size, 0);
  f.reader._isTabClosed = false;
  f.observers.get("za-pdf-figures")!();
  t.mock.timers.tick(500);
  await tick();
  assert(f.page.find("za-fig-layer"));
  f.deactivate();
  t.mock.timers.tick(500);
  assert.equal(f.observers.size, 0);
  assert.equal(f.handlers.size, 0);
  assert.equal(f.head.children.length, 0);
  assert.equal(f.page.children.length, 0);
});

test("disposal while detection is pending never mounts a late layer", async (t) => {
  const f = install(t);
  f.dispose();
  await tick();
  assert.equal(f.page.children.length, 0);
  assert.equal(f.head.children.length, 0);
  assert.equal(f.handlers.size, 0);
  assert.equal(f.observers.size, 0);
});

test("closing a tab during rendering prevents delivery into another panel", async (t) => {
  const f = install(t);
  await tick();
  f.page.find("za-fig-drag")!.emit("click");
  f.reader._isTabClosed = true;
  await tick();
  assert.equal(f.shown.length, 1);
  assert.equal(f.chips.length, 0);
});

test("a figure handle attaches once, supports both drag formats and expires unclaimed drags", async (t) => {
  const f = install(t);
  await tick();
  const handle = f.page.find("za-fig-drag")!;
  assert.equal(handle.textContent, "Fig 2");
  assert.equal(handle.title, "Add Figure 2 to chat");
  const crop = f.page.find("za-fig-crop")!;
  assert.equal(crop.textContent, "");
  assert.equal(crop.title, "Crop subfigure (or hold C)");
  const svg = crop.children[0]!;
  assert.equal(svg.tag, "svg");
  assert.deepEqual(
    svg.children.map((p) => [p.tag, p.attrs.d]),
    [["path", "M4.6 1.8v9.6h9.6"], ["path", "M1.8 4.6h9.6v9.6"]],
  );
  handle.emit("click");
  await tick();
  assert.deepEqual(f.shown, [f.reader._window]);
  assert.deepEqual(f.chips[0]?.ref.rect, [0.25, 0.25, 0.5, 0.25]);
  const values = new Map<string, string>();
  const dataTransfer = { effectAllowed: "", setData: (type: string, data: string) => values.set(type, data) };
  handle.emit("dragstart", { dataTransfer });
  const payload = {
    pageIndex: 1, pageLabel: "ii", label: "Figure 2", caption: "Figure 2. Map", rect: [0.25, 0.25, 0.5, 0.25],
  };
  assert.deepEqual(JSON.parse(values.get("application/x-zotero-figure")!), payload);
  assert.equal(values.get("text/plain"), "zotero-figure-drag");
  assert.equal(dataTransfer.effectAllowed, "copy");
  assert.deepEqual(f.drags.at(-1), { paperKey: "1:PAPER123", ...payload });
  handle.emit("dragend");
  assert.equal(f.drags.at(-1), null);
  handle.emit("dragstart", { dataTransfer });
  t.mock.timers.tick(10_000);
  assert.equal(f.drags.at(-1), null);
  assert.equal(f.drags.length, 4);
});

test("click highlights a figure mildly, ignores text/annotation/links, and Esc or outside click clears", async (t) => {
  const f = install(t);
  await tick();
  const box = f.page.find("za-fig-box")!;

  // Ignored when a native Zotero annotation is selected
  f.readerState.selectedAnnotationIDs = ["ANN1"];
  f.page.emit("pointerdown", { button: 0, clientX: 50, clientY: 40 });
  f.page.emit("pointerup", { button: 0, detail: 1, clientX: 50, clientY: 40 });
  assert(!box.classList.contains("za-fig-box--selected"));
  f.readerState.selectedAnnotationIDs = [];

  // Ignored when text selection is not collapsed
  f.selectionState.isCollapsed = false;
  f.page.emit("pointerdown", { button: 0, clientX: 50, clientY: 40 });
  f.page.emit("pointerup", { button: 0, detail: 1, clientX: 50, clientY: 40 });
  assert(!box.classList.contains("za-fig-box--selected"));
  f.selectionState.isCollapsed = true;

  // Ignored on drag (> 5px)
  f.page.emit("pointerdown", { button: 0, clientX: 50, clientY: 40 });
  f.page.emit("pointerup", { button: 0, detail: 1, clientX: 60, clientY: 40 });
  assert(!box.classList.contains("za-fig-box--selected"));

  // Ignored on link/control target
  const linkTarget = { closest: (sel: string) => sel.includes("a") };
  f.page.emit("pointerdown", { button: 0, clientX: 50, clientY: 40, target: linkTarget });
  f.page.emit("pointerup", { button: 0, detail: 1, clientX: 50, clientY: 40 });
  assert(!box.classList.contains("za-fig-box--selected"));

  // Clean click highlights figure and notifies select
  f.page.emit("pointerdown", { button: 0, clientX: 50, clientY: 40 });
  f.page.emit("pointerup", { button: 0, detail: 1, clientX: 50, clientY: 40 });
  assert(box.classList.contains("za-fig-box--selected"));
  assert.equal(f.selections.at(-1)?.crop.label, "Figure 2");

  // Click outside clears highlight
  f.page.emit("pointerdown", { button: 0, clientX: 5, clientY: 5 });
  f.page.emit("pointerup", { button: 0, detail: 1, clientX: 5, clientY: 5 });
  assert(!box.classList.contains("za-fig-box--selected"));
  assert.equal(f.selections.at(-1), null);

  // Re-select then Escape clears highlight
  f.page.emit("pointerdown", { button: 0, clientX: 50, clientY: 40 });
  f.page.emit("pointerup", { button: 0, detail: 1, clientX: 50, clientY: 40 });
  assert(box.classList.contains("za-fig-box--selected"));
  f.doc.emit("keydown", { key: "Escape" });
  assert(!box.classList.contains("za-fig-box--selected"));
  assert.equal(f.selections.at(-1), null);
});

test("highlighted figure supports cross-iframe pointer drag to #zmc-panel and Escape cancel", async (t) => {
  const f = install(t);
  await tick();
  const box = f.page.find("za-fig-box")!;
  f.page.emit("pointerdown", { button: 0, clientX: 50, clientY: 40 });
  f.page.emit("pointerup", { button: 0, detail: 1, clientX: 50, clientY: 40 });
  assert(box.classList.contains("za-fig-box--selected"));

  // Drag into chat panel attaches on release
  const down = new Event("pointerdown", { cancelable: true });
  Object.assign(down, { pointerId: 9, button: 0, clientX: 50, clientY: 40 });
  box.dispatchEvent(down);
  assert.equal(down.defaultPrevented, true, "pointerdown prevents compatibility mousedown");
  assert.equal(box.capture, 9);
  box.emit("pointermove", { pointerId: 9, clientX: 120, clientY: 40 });
  assert(box.classList.contains("za-fig-box--dragging"));
  assert(f.chromeRoot.find("za-fig-ghost"));
  assert.deepEqual(f.hovers, []);
  box.emit("pointermove", { pointerId: 9, clientX: 260, clientY: 80 });
  assert.deepEqual(f.hovers, [true]);
  box.emit("pointerup", { pointerId: 9, clientX: 260, clientY: 80 });
  await tick();
  assert(!box.classList.contains("za-fig-box--dragging"));
  assert(!f.chromeRoot.find("za-fig-ghost"));
  assert.equal(f.hovers.at(-1), false);
  assert.equal(f.chips.length, 1);
  assert.deepEqual(f.chips[0]?.ref.rect, [0.25, 0.25, 0.5, 0.25]);

  // Drag over panel then press Escape cancels without attaching
  box.emit("pointerdown", { pointerId: 10, button: 0, clientX: 50, clientY: 40 });
  box.emit("pointermove", { pointerId: 10, clientX: 260, clientY: 80 });
  assert(f.chromeRoot.find("za-fig-ghost"));
  f.doc.emit("keydown", { key: "Escape" });
  box.emit("pointerup", { pointerId: 10, clientX: 260, clientY: 80 });
  await tick();
  assert(!f.chromeRoot.find("za-fig-ghost"));
  assert.equal(f.hovers.at(-1), false);
  assert.equal(f.chips.length, 1);
});

test("reader exports the whole figure or the final crop without attaching or opening chat", async t => {
  const f = install(t);
  await tick();
  const box = f.page.find("za-fig-box")!;
  box.find("za-fig-copy")!.emit("click");
  await tick();
  assert.deepEqual(f.exports[0], { action: "copy", label: "Figure 2", ref: {
    libraryID: 1, itemKey: "PAPER123", attachmentKey: "ATTACH12", pageIndex: 1, pageLabel: "ii", rect: [0.25, 0.25, 0.5, 0.25],
  } });
  assert.equal(box.find("za-fig-result")!.textContent, "Copied");
  box.find("za-fig-crop")!.emit("click");
  const surface = f.page.find("za-fig-surface")!;
  surface.emit("pointerdown", { pointerId: 4, button: 0, clientX: 10, clientY: 20 });
  surface.emit("pointerup", { pointerId: 4, clientX: 60, clientY: 70 });
  const ready = f.page.find("za-fig-crop-ready")!;
  assert.equal(box.hidden, true, "show only the crop's export controls");
  ready.find("za-fig-save")!.emit("click");
  await tick();
  assert.equal(f.exports[1]?.action, "save");
  assert.deepEqual(f.exports[1]?.ref.rect, f.selections.at(-1)?.crop.rect);
  assert.notDeepEqual(f.exports[1]?.ref.rect, f.exports[0]?.ref.rect);
  assert.equal(ready.find("za-fig-result")!.textContent, "");
  ready.find("za-fig-clear")!.emit("click");
  assert.equal(box.hidden, false);
  f.deactivate();
  box.find("za-fig-copy")!.emit("click");
  assert.equal(f.exports.length, 2);
  assert.equal(f.shown.length + f.chips.length, 0);
});

test("button crop auto-finalizes on draw, re-adjust supports 8-handle resize, move, Done/Enter, drag-to-chat, and Cancel/Escape", async (t) => {
  const f = install(t);
  await tick();
  const outer = paddedFigureRect([0.25, 0.25, 0.5, 0.25], 0.03);
  const pct = (s: Record<string, string>) =>
    Object.fromEntries(Object.entries(s).map(([k, v]) => [k, Number(parseFloat(v).toFixed(4))]));

  const cropBtn = f.page.find("za-fig-crop")!;
  cropBtn.emit("click");
  const layer = f.page.find("za-fig-layer")!;
  const surface = layer.find("za-fig-surface")!;
  const strip = layer.find("za-fig-strip")!;
  assert.equal(strip.parent, layer, "strip must be a sibling of surface so overflow:hidden never clips it");
  assert(surface.classList.contains("za-fig-surface--draw"));

  // Draw initial marquee: [0.1, 0.2] -> [0.6, 0.7] (w=0.5, h=0.5 inside outer) -> auto-finalizes!
  surface.emit("pointerdown", { pointerId: 4, button: 0, clientX: 10, clientY: 20 });
  assert.equal(surface.capture, 4);
  surface.emit("pointermove", { pointerId: 4, clientX: 60, clientY: 70 });
  surface.emit("pointerup", { pointerId: 4, clientX: 60, clientY: 70 });
  assert(!surface.isConnected, "button crop auto-finalizes immediately after drawing");

  const ready = layer.find("za-fig-crop-ready")!;
  assert(ready);
  const initialRect = rounded(subCropToPageRect({ x: 0.1, y: 0.2, w: 0.5, h: 0.5 }, outer));
  assert.deepEqual(rounded(f.selections.at(-1)?.crop.rect), initialRect);

  // Clicking crop on the finalized crop re-opens 8-handle adjust mode
  const reCrop = ready.find("za-fig-crop")!;
  assert.equal(reCrop.title, "Adjust crop (or hold C)");
  reCrop.emit("click");
  const editSurface = layer.find("za-fig-surface")!;
  assert(editSurface.isConnected);
  const cropBox = editSurface.find("za-fig-crop-box")!;
  assert(cropBox);
  for (const h of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
    assert(cropBox.find(`za-fig-h--${h}`), `missing handle ${h}`);
  }

  // Resize SE handle by (+10, +10) -> [0.1, 0.2, 0.6, 0.6]
  const se = cropBox.find("za-fig-h--se")!;
  editSurface.emit("pointerdown", { pointerId: 5, button: 0, clientX: 60, clientY: 70, target: se });
  editSurface.emit("pointermove", { pointerId: 5, clientX: 70, clientY: 80 });
  editSurface.emit("pointerup", { pointerId: 5, clientX: 70, clientY: 80 });
  assert.deepEqual(pct(cropBox.style), { left: 10, top: 20, width: 60, height: 60 });

  // Move interior by (+10, -10) -> [0.2, 0.1, 0.6, 0.6]
  editSurface.emit("pointerdown", { pointerId: 6, button: 0, clientX: 40, clientY: 40, target: cropBox });
  editSurface.emit("pointermove", { pointerId: 6, clientX: 50, clientY: 30 });
  editSurface.emit("pointerup", { pointerId: 6, clientX: 50, clientY: 30 });
  assert.deepEqual(pct(cropBox.style), { left: 20, top: 10, width: 60, height: 60 });

  // Confirm with Enter -> creates highlighted draggable crop & calls select
  f.doc.emit("keydown", { key: "Enter" });
  assert(!editSurface.isConnected);
  const ready2 = layer.find("za-fig-crop-ready")!;
  assert(ready2);
  const expectedRect = rounded(subCropToPageRect({ x: 0.2, y: 0.1, w: 0.6, h: 0.6 }, outer));
  assert.deepEqual(rounded(f.selections.at(-1)?.crop.rect), expectedRect);

  // Drag ready crop to #zmc-panel attaches exact adjusted rect
  ready2.emit("pointerdown", { pointerId: 7, button: 0, clientX: 40, clientY: 40 });
  ready2.emit("pointermove", { pointerId: 7, clientX: 250, clientY: 60 });
  ready2.emit("pointerup", { pointerId: 7, clientX: 250, clientY: 60 });
  await tick();
  assert.equal(f.chips.length, 1);
  assert.deepEqual(rounded(f.chips[0]?.ref.rect), expectedRect);
  assert.equal(f.chips[0]?.label, "Figure 2 (crop) · p.ii");

  // Re-edit crop -> pre-populates existing rect, Cancel/Escape restores prior crop
  ready2.find("za-fig-crop")!.emit("click");
  const editSurface2 = layer.find("za-fig-surface")!;
  const editBox2 = editSurface2.find("za-fig-crop-box")!;
  assert.equal(Number(parseFloat(editBox2.style.left!).toFixed(4)), 20);
  assert.equal(Number(parseFloat(editBox2.style.width!).toFixed(4)), 60);
  f.doc.emit("keydown", { key: "Escape" });
  assert(!editSurface2.isConnected);
  assert(layer.find("za-fig-crop-ready"));
  assert.deepEqual(rounded(f.selections.at(-1)?.crop.rect), expectedRect);
});

test("holding C enters crop/resize mode, finalizes on keyup or blur, and ignores modifiers/repeat/inputs", async (t) => {
  const f = install(t);
  await tick();
  const outer = paddedFigureRect([0.25, 0.25, 0.5, 0.25], 0.03);
  const layer = f.page.find("za-fig-layer")!;
  const box = layer.find("za-fig-box")!;

  // Select figure first
  f.page.emit("pointerdown", { button: 0, clientX: 50, clientY: 40 });
  f.page.emit("pointerup", { button: 0, detail: 1, clientX: 50, clientY: 40 });
  assert(box.classList.contains("za-fig-box--selected"));

  // Ignore modifiers, repeat, editable inputs, and #zmc-panel
  const inputTarget = { closest: (sel: string) => sel.includes("input") };
  const panelTarget = { closest: (sel: string) => sel.includes("#zmc-panel") };
  for (const ev of [
    { key: "c", metaKey: true },
    { key: "c", ctrlKey: true },
    { key: "c", altKey: true },
    { key: "c", repeat: true },
    { key: "c", target: inputTarget },
    { key: "c", target: panelTarget },
    { key: "c", target: { isContentEditable: true } },
  ]) {
    f.doc.emit("keydown", ev);
    assert(!layer.find("za-fig-surface"), `should ignore ${JSON.stringify(ev)}`);
  }

  // Tapping C without drawing cancels cleanly back to the selected figure
  f.doc.emit("keydown", { key: "c" });
  assert(layer.find("za-fig-surface"));
  f.doc.emit("keyup", { key: "c" });
  assert(!layer.find("za-fig-surface"));
  assert(!layer.find("za-fig-crop-ready"));
  assert(box.classList.contains("za-fig-box--selected"));

  // Hold C on selected figure: draw stays open until keyup('c'), then finalizes into draggable crop
  f.doc.emit("keydown", { key: "c" });
  const surface = layer.find("za-fig-surface")!;
  assert.match(layer.find("za-fig-strip")!.children[0]!.textContent, /release C/i);
  surface.emit("pointerdown", { pointerId: 11, button: 0, clientX: 10, clientY: 20 });
  surface.emit("pointermove", { pointerId: 11, clientX: 60, clientY: 70 });
  surface.emit("pointerup", { pointerId: 11, clientX: 60, clientY: 70 });
  assert(surface.isConnected, "hold-C stays open while C is held");
  const se = surface.find("za-fig-h--se")!;
  surface.emit("pointerdown", { pointerId: 12, button: 0, clientX: 60, clientY: 70, target: se });
  surface.emit("pointermove", { pointerId: 12, clientX: 70, clientY: 80 });
  surface.emit("pointerup", { pointerId: 12, clientX: 70, clientY: 80 });
  assert(surface.isConnected);
  f.reader._window.dispatchEvent(Object.assign(new Event("keyup", { cancelable: true }), { key: "C" }));
  assert(!surface.isConnected, "releasing C finalizes crop");
  const ready = layer.find("za-fig-crop-ready")!;
  assert(ready);
  const firstRect = rounded(subCropToPageRect({ x: 0.1, y: 0.2, w: 0.6, h: 0.6 }, outer));
  assert.deepEqual(rounded(f.selections.at(-1)?.crop.rect), firstRect);

  // Hold C again on finalized crop -> pre-populates existing rect, resize, finalize on window blur
  f.reader._window.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "c" }));
  const editSurface = layer.find("za-fig-surface")!;
  const editBox = editSurface.find("za-fig-crop-box")!;
  assert.equal(Number(parseFloat(editBox.style.width!).toFixed(4)), 60);
  const nw = editBox.find("za-fig-h--nw")!;
  editSurface.emit("pointerdown", { pointerId: 13, button: 0, clientX: 10, clientY: 20, target: nw });
  editSurface.emit("pointermove", { pointerId: 13, clientX: 20, clientY: 30 });
  editSurface.emit("pointerup", { pointerId: 13, clientX: 20, clientY: 30 });
  f.reader._window.dispatchEvent(new Event("blur"));
  assert(!editSurface.isConnected, "blur while holding C finalizes crop cleanly");
  const updatedRect = rounded(subCropToPageRect({ x: 0.2, y: 0.3, w: 0.5, h: 0.5 }, outer));
  assert.deepEqual(rounded(f.selections.at(-1)?.crop.rect), updatedRect);
});

test("the shared Reader owns overlays, with one Add command and a single-use drag across T3 and stock windows", async (t) => {
  const f = readerFixture(t);
  const prefs: Record<string, unknown> = {
    "extensions.zotero-chat.settings": JSON.stringify({ t3: { ...PIN, enabled: true } }),
    "httpServer.port": PIN.port, useDataDir: true, dataDir: PIN.dataDir,
    "httpServer.enabled": true, "httpServer.localAPI.enabled": true,
  };
  Object.assign(f.zotero, {
    Profile: { dir: PIN.profileDir }, DataDirectory: { dir: prefs.dataDir },
    Prefs: { get: (k: string) => prefs[k] },
  });
  // Validation reads only these in-memory file and process doubles.
  const wrapper = cliWrapper(PIN);
  const lines = ["42\n", ""];
  const fake = {
    Services: { appinfo: { processID: 42, OS: "Darwin" } }, Ci: {},
    Cc: { "@mozilla.org/file/local;1": { createInstance: () => ({
      initWithPath() {}, exists: () => false, isExecutable: () => true,
    }) } },
    IOUtils: { exists: async () => false, readUTF8: async () => wrapper },
    ChromeUtils: { importESModule: () => ({ Subprocess: { call: async () => ({
      pid: 12, wait: async () => ({ exitCode: 0 }),
      stdout: { readString: async () => lines.shift() }, stderr: { readString: async () => "" },
    }) } }) },
  };
  Object.assign(globalThis, fake);
  const spawner = { spawn: assert.fail, run: assert.fail, baseEnv: assert.fail };
  const owners: NonNullable<ReturnType<typeof createT3Host>>[] = [];
  t.after(async () => {
    for (const host of owners) host.dispose();
    await waitForTrialClose();
    await waitForReadingClose();
    for (const name of ["Zotero", ...Object.keys(fake)]) Reflect.deleteProperty(globalThis, name);
  });
  const menus: ((event: any) => void)[] = [];
  Object.assign(f.zotero.Reader, {
    registerEventListener(type: string, cb: (event: any) => void) {
      if (type === "createAnnotationContextMenu") menus.push(cb);
    },
  });
  registerReading("test", assert.fail, () => true);
  registerReading("test", assert.fail, () => true);
  await registerDiscussions("test", assert.fail, () => true);
  const commands: string[] = [];
  assert.equal(menus.length, PIN.profile === "trial" ? 1 : 2); // raw Node tests have no compiled Trial binding
  for (const menu of menus) menu({
    reader: f.reader, params: { ids: ["ABC12345"] }, append: (cmd: any) => commands.push(cmd.label),
  });
  assert.deepEqual(commands, ["Add to chat in Zotero Agent"]);
  await tick();
  const drag = () => f.page.find("za-fig-drag")!.emit("dragstart");
  drag(); // even before the first panel exists
  const first = createT3Host(PIN, DATA, spawner)!, second = createT3Host(PIN, DATA, spawner)!;
  owners.push(first, second);
  assert.equal(first.port.consumeDraggedFigure?.()?.paperKey, "1:PAPER123");
  assert.equal(second.port.consumeDraggedFigure?.(), null);
  drag();
  t.mock.timers.setTime(10_001);
  assert.equal(second.port.consumeDraggedFigure?.(), null);
  drag();
  first.dispose();
  assert.equal(second.port.consumeDraggedFigure?.()?.label, "Figure 2");
  drag();
  second.dispose();
  assert.equal(second.port.consumeDraggedFigure?.(), null);
  assert.equal(consumeDraggedFigure()?.label, "Figure 2");
  assert.equal(consumeDraggedFigure(), null);
  assert(f.handlers.size > 0);
  await waitForReadingClose();
  assert.equal(f.handlers.size, 0);
  assert.equal(f.head.children.length, 0);
  assert.equal(f.observers.size, 0);
});

test("overlay capture mousedown and figure/crop interactions always clear Zotero stuck pointer state", async (t) => {
  const f = install(t);
  await tick();
  const layer = f.page.find("za-fig-layer")!;
  const box = layer.find("za-fig-box")!;
  const stick = () => {
    f.view.action = { type: "selectText" };
    f.view.pointerDownPosition = { pageIndex: 1 };
    f.view._pointerDownTriggered = true;
    f.view._pointerDownTap = { x: 50, y: 40 };
  };
  const assertCleared = (label: string) => {
    assert.equal(f.view.action, null, `${label}: action`);
    assert.equal(f.view.pointerDownPosition, null, `${label}: pointerDownPosition`);
    assert.equal(f.view._pointerDownTriggered, false, `${label}: _pointerDownTriggered`);
    assert.equal(f.view._pointerDownTap, null, `${label}: _pointerDownTap`);
  };

  // Normal non-overlay PDF text selection on page is left untouched
  stick();
  f.page.emit("mousedown", { button: 0, clientX: 5, clientY: 5 });
  assert.deepEqual(f.view.action, { type: "selectText" });

  // Capture mousedown on layer clears Zotero pointer state immediately
  layer.emit("mousedown", { button: 0, clientX: 50, clientY: 40 });
  assertCleared("layer capture mousedown");
  assert(f.view.clearCalls >= 1);
  assert(f.view._autoScroll.disabled >= 1);
  assert(f.view._nativeTextSelection.cleared >= 1);
  assert(f.view._nativeTextSelection.up >= 1);
  assert(f.view.setSelectionCalls >= 1);
  assert(f.view.renderCalls >= 1);
  assert(f.selectionState.removed >= 1);

  // Clicking a figure clears stuck state
  stick();
  f.page.emit("pointerdown", { button: 0, clientX: 50, clientY: 40 });
  f.page.emit("pointerup", { button: 0, detail: 1, clientX: 50, clientY: 40 });
  assert(box.classList.contains("za-fig-box--selected"));
  assertCleared("selectFigure");

  // Pressing & dragging highlighted figure clears stuck state
  stick();
  box.emit("pointerdown", { pointerId: 21, button: 0, clientX: 50, clientY: 40 });
  assertCleared("highlighted box pointerdown");
  stick();
  box.emit("pointerup", { pointerId: 21, clientX: 60, clientY: 40 });
  assertCleared("highlighted box pointerup");

  // Entering crop mode, drawing, resizing, and confirming clears stuck state
  stick();
  layer.find("za-fig-crop")!.emit("click");
  assertCleared("openCrop");
  const surface = layer.find("za-fig-surface")!;
  stick();
  surface.emit("pointerdown", { pointerId: 22, button: 0, clientX: 10, clientY: 20 });
  assertCleared("crop surface pointerdown");
  stick();
  surface.emit("pointerup", { pointerId: 22, clientX: 60, clientY: 70 });
  assertCleared("crop surface pointerup (auto-finalized)");

  // Re-opening crop to adjust and confirming with Enter also clears stuck state
  const ready = layer.find("za-fig-crop-ready")!;
  ready.find("za-fig-crop")!.emit("click");
  stick();
  f.doc.emit("keydown", { key: "Enter" });
  assertCleared("crop confirm Enter");

  // Pressing & dragging finished crop clears stuck state
  const ready2 = layer.find("za-fig-crop-ready")!;
  stick();
  ready2.emit("pointerdown", { pointerId: 23, button: 0, clientX: 30, clientY: 30 });
  assertCleared("ready crop pointerdown");
  stick();
  ready2.emit("pointerup", { pointerId: 23, clientX: 40, clientY: 30 });
  assertCleared("ready crop pointerup");
});


test("stock overlays honor legacy and current auto-attach settings without a T3 host", async (t) => {
  const f = readerFixture(t);
  let settings: object = {};
  let changed: (() => void) | undefined;
  Object.assign(f.zotero, { Prefs: {
    get: () => JSON.stringify(settings),
    registerObserver(_: string, cb: () => void) { changed = cb; return "observer"; },
    unregisterObserver() { changed = undefined; },
  } });
  t.after(async () => { await waitForReadingClose(); Reflect.deleteProperty(globalThis, "Zotero"); });
  registerReading("stock", assert.fail, () => true);
  const chips: (ContextChip | null)[] = [];
  onLiveFigure((ev) => chips.push(ev?.chip ?? null));
  await tick();
  f.page.emit("pointerdown", { button: 0, clientX: 50, clientY: 40 });
  f.page.emit("pointerup", { button: 0, detail: 1, clientX: 50, clientY: 40 });
  await tick();
  assert.equal(chips.at(-1), null);
  settings = { t3AutoAttach: true };
  changed!();
  await tick();
  assert.equal(chips.at(-1)?.auto, true);
  assert.equal(chips.at(-1)?.image?.data, "cG5n");
  settings = { autoAttach: false, t3AutoAttach: true };
  changed!();
  assert.equal(chips.at(-1), null);
  await waitForReadingClose();
  assert.equal(changed, undefined);
  assert.equal(f.handlers.size, 0);
});
