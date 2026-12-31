// Quiet Reading Margin (0.18.0.8) comprehensive UI tests.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { ChatEvent, ContextChip, PanelHost, PanelSettings, ZoteroRef } from "../../src/types.ts";
import type {
  AgentMark,
  Anchor,
  AttachmentImage,
  Draft,
  DraggedFigure,
  FigureCandidate,
  Intent,
  MarkResult,
  OmittedAttachment,
  PaperHandle,
  PaperKey,
  ProviderChoice,
  ReadingPort,
  ReadingView,
  RowKey,
  RowMeta,
  Target,
} from "../../src/t3/contracts.ts";
import { withDefaults } from "../../src/zotero/defaults.ts";
import { mountReading } from "../../src/ui/t3-chat.ts";
import { initEnv } from "../../src/ui/dom.ts";
import { D1_HONEST_NOTE, InlineMarksCard } from "../../src/ui/agent-marks.ts";
import { hasGenuinePdfRef, openLightbox, openReadOnlyModal } from "../../src/ui/t3-lightbox.ts";
import { renderHandoffDivider } from "../../src/ui/t3-cards.ts";
import { T3_STYLES } from "../../src/ui/styles-t3.ts";

// ───────────────────────────── Minimal Fake DOM ─────────────────────────────

class FakeClassList {
  private set = new Set<string>();
  private el: FakeEl;
  constructor(el: FakeEl) { this.el = el; }
  private sync() { this.el.attrs.set("class", [...this.set].join(" ")); }
  syncFromAttr(v: string) { this.set = new Set(v.split(/\s+/).filter(Boolean)); }
  add(...names: string[]) { for (const n of names) if (n) this.set.add(n); this.sync(); }
  remove(...names: string[]) { for (const n of names) this.set.delete(n); this.sync(); }
  toggle(name: string, force?: boolean) {
    const on = force !== undefined ? force : !this.set.has(name);
    if (on) this.set.add(name); else this.set.delete(name);
    this.sync();
    return on;
  }
  contains(name: string) { return this.set.has(name); }
}

class FakeStyle {
  private map = new Map<string, string>();
  left = "";
  top = "";
  width = "";
  height = "";
  maxWidth = "";
  maxHeight = "";
  setProperty(k: string, v: string) { this.map.set(k, v); }
  getPropertyValue(k: string) { return this.map.get(k) ?? ""; }
  get cssText() { return [...this.map.entries()].map(([k, v]) => `${k}:${v}`).join(";"); }
}

class FakeEvent {
  type: string;
  bubbles: boolean;
  composed: boolean;
  defaultPrevented = false;
  stopped = false;
  target: unknown = null;
  currentTarget: unknown = null;
  key = "";
  code = "";
  button = 0;
  clientX = 0;
  clientY = 0;
  altKey = false;
  ctrlKey = false;
  metaKey = false;
  shiftKey = false;
  isComposing = false;
  keyCode = 0;
  private path: FakeNode[] = [];
  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type;
    this.bubbles = !!init.bubbles;
    this.composed = !!init.composed;
    Object.assign(this, init);
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
  composedPath() { return this.path; }
  _setPath(p: FakeNode[]) { this.path = p; }
}

class FakeNode {
  nodeType: number;
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  ownerDocument: FakeDocument;
  constructor(nodeType: number, doc: FakeDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = doc;
  }
  get firstChild(): FakeNode | null { return this.childNodes[0] ?? null; }
  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? this.parentNode.childNodes[i + 1] ?? null : null;
  }
  get isConnected(): boolean {
    let cur: FakeNode | null = this;
    while (cur) {
      if ((cur as FakeShadowRoot)._isRoot) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  append(...nodes: Array<FakeNode | string>) {
    for (const n of nodes) {
      this.appendChild(typeof n === "string" ? new FakeText(n, this.ownerDocument) : n);
    }
  }
  appendChild(n: FakeNode): FakeNode {
    if (n.parentNode) n.parentNode.removeChild(n);
    n.parentNode = this;
    this.childNodes.push(n);
    return n;
  }
  insertBefore(n: FakeNode, ref: FakeNode | null): FakeNode {
    if (n.parentNode) n.parentNode.removeChild(n);
    n.parentNode = this;
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i >= 0) this.childNodes.splice(i, 0, n);
    else this.childNodes.push(n);
    return n;
  }
  removeChild(n: FakeNode): FakeNode {
    const i = this.childNodes.indexOf(n);
    if (i >= 0) {
      this.childNodes.splice(i, 1);
      n.parentNode = null;
    }
    return n;
  }
  remove() { this.parentNode?.removeChild(this); }
  replaceChildren(...nodes: FakeNode[]) {
    for (const c of [...this.childNodes]) this.removeChild(c);
    for (const n of nodes) this.appendChild(n);
  }
  replaceWith(next: FakeNode) {
    if (!this.parentNode) return;
    this.parentNode.insertBefore(next, this);
    this.parentNode.removeChild(this);
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.replaceChildren();
    if (v) this.appendChild(new FakeText(String(v), this.ownerDocument));
  }
}

class FakeText extends FakeNode {
  data: string;
  constructor(data: string, doc: FakeDocument) {
    super(3, doc);
    this.data = data;
  }
  override get textContent() { return this.data; }
  override set textContent(v: string) { this.data = v; }
}

class FakeEl extends FakeNode {
  tagName: string;
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  style = new FakeStyle();
  classList: FakeClassList;
  listeners = new Map<string, Array<(e: FakeEvent) => void>>();
  value = "";
  scrollTop = 0;
  scrollHeight = 1000;
  clientHeight = 400;
  private rect = { left: 0, top: 0, width: 400, height: 600 };

  constructor(tag: string, doc: FakeDocument) {
    super(1, doc);
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList(this);
  }
  get className() { return this.attrs.get("class") ?? ""; }
  set className(v: string) {
    this.attrs.set("class", v);
    this.classList.syncFromAttr(v);
  }
  get hidden() { return this.attrs.has("hidden"); }
  set hidden(v: boolean) {
    if (v) this.attrs.set("hidden", "");
    else this.attrs.delete("hidden");
  }
  get disabled() { return this.attrs.has("disabled"); }
  set disabled(v: boolean) {
    if (v) this.attrs.set("disabled", "");
    else this.attrs.delete("disabled");
  }
  get title() { return this.attrs.get("title") ?? ""; }
  set title(v: string) { this.attrs.set("title", v); }
  get placeholder() { return this.attrs.get("placeholder") ?? ""; }
  set placeholder(v: string) { this.attrs.set("placeholder", v); }
  get children(): FakeEl[] { return this.childNodes.filter((c): c is FakeEl => c instanceof FakeEl); }
  get offsetWidth() { return this.rect.width; }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
    if (k === "class") this.classList.syncFromAttr(v);
    if (k.startsWith("data-")) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
  }
  getAttribute(k: string): string | null { return this.attrs.has(k) ? this.attrs.get(k)! : null; }
  removeAttribute(k: string) { this.attrs.delete(k); }
  hasAttribute(k: string) { return this.attrs.has(k); }
  addEventListener(type: string, cb: (e: FakeEvent) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, cb: (e: FakeEvent) => void) {
    const list = this.listeners.get(type);
    if (!list) return;
    const i = list.indexOf(cb);
    if (i >= 0) list.splice(i, 1);
  }
  dispatchEvent(ev: FakeEvent): boolean {
    ev.target = this;
    const path: FakeNode[] = [];
    let cur: FakeNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    ev._setPath(path);
    for (const node of path) {
      if (!(node instanceof FakeEl)) continue;
      ev.currentTarget = node;
      for (const fn of [...(node.listeners.get(ev.type) ?? [])]) fn(ev);
      if (ev.stopped || !ev.bubbles) break;
    }
    return !ev.defaultPrevented;
  }
  click() {
    if (this.disabled) return;
    this.dispatchEvent(new FakeEvent("click", { bubbles: true }));
  }
  focus() { this.ownerDocument.activeElement = this; }
  scrollTo(opts: { top: number }) { this.scrollTop = opts.top; }
  scrollIntoView() {}
  setRect(r: { left: number; top: number; width: number; height: number }) { this.rect = r; }
  getBoundingClientRect() { return this.rect; }
  matches(sel: string): boolean {
    return sel.split(",").map((s) => s.trim()).some((part) => this.matchSimple(part));
  }
  private matchSimple(part: string): boolean {
    let rem = part;
    const attrRe = /\[([^\]=]+)(?:="([^"]*)")?\]/g;
    let m: RegExpExecArray | null;
    const attrs: Array<[string, string | undefined]> = [];
    while ((m = attrRe.exec(part))) attrs.push([m[1]!, m[2]]);
    rem = rem.replace(attrRe, "");
    const classes: string[] = [];
    rem = rem.replace(/\.([a-zA-Z0-9_-]+)/g, (_, c) => { classes.push(c); return ""; });
    const tag = rem.trim().toUpperCase();
    if (tag && this.tagName !== tag) return false;
    for (const c of classes) if (!this.classList.contains(c)) return false;
    for (const [k, v] of attrs) {
      if (v === undefined) { if (!this.attrs.has(k)) return false; }
      else if (this.attrs.get(k) !== v) return false;
    }
    return true;
  }
  closest(sel: string): FakeEl | null {
    let cur: FakeNode | null = this;
    while (cur) {
      if (cur instanceof FakeEl && cur.matches(sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const groups = sel.split(",").map((s) => s.trim()).filter(Boolean);
    const matchesChain = (el: FakeEl, parts: string[]): boolean => {
      if (!el.matchSimple(parts[parts.length - 1]!)) return false;
      if (parts.length === 1) return true;
      let cur = el.parentNode;
      while (cur) {
        if (cur instanceof FakeEl && matchesChain(cur, parts.slice(0, -1))) return true;
        cur = cur.parentNode;
      }
      return false;
    };
    const walk = (node: FakeNode) => {
      for (const c of node.childNodes) {
        if (c instanceof FakeEl) {
          if (groups.some((g) => matchesChain(c, g.split(/\s+/)))) out.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): FakeEl | null { return this.querySelectorAll(sel)[0] ?? null; }
}

class FakeShadowRoot extends FakeEl {
  _isRoot = true;
  host: FakeEl;
  constructor(doc: FakeDocument) {
    super("shadow-root", doc);
    this.host = new FakeEl("zmc-host", doc);
  }
}

class FakeDocument {
  activeElement: FakeEl | null = null;
  body: FakeEl;
  defaultView: Record<string, unknown>;
  private listeners = new Map<string, Array<(e: FakeEvent) => void>>();
  constructor() {
    this.body = new FakeEl("body", this);
    this.defaultView = {
      CustomEvent: FakeEvent,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      matchMedia: () => ({ matches: true }),
      navigator: { clipboard: { writeText: async () => {} }, platform: "MacIntel" },
    };
  }
  createElementNS(_ns: string, tag: string) { return new FakeEl(tag, this); }
  createTextNode(text: string) { return new FakeText(text, this); }
  addEventListener(type: string, cb: (e: FakeEvent) => void, capture?: boolean) {
    const list = this.listeners.get(`${capture ? "cap:" : ""}${type}`) ?? [];
    list.push(cb);
    this.listeners.set(`${capture ? "cap:" : ""}${type}`, list);
  }
  removeEventListener(type: string, cb: (e: FakeEvent) => void, capture?: boolean) {
    const key = `${capture ? "cap:" : ""}${type}`;
    const list = this.listeners.get(key);
    if (!list) return;
    const i = list.indexOf(cb);
    if (i >= 0) list.splice(i, 1);
  }
  dispatchEvent(ev: FakeEvent, capture = false): boolean {
    const list = [...(this.listeners.get(`${capture ? "cap:" : ""}${ev.type}`) ?? [])];
    for (const fn of list) fn(ev);
    return !ev.defaultPrevented;
  }
  listenerCount(type: string, capture = false): number {
    return (this.listeners.get(`${capture ? "cap:" : ""}${type}`) ?? []).length;
  }
}

// ───────────────────────────── Fixtures ─────────────────────────────

const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const PROVIDERS: readonly ProviderChoice[] = [
  {
    instanceId: "inst-codex",
    driver: "codex",
    label: "Codex (T3)",
    available: true,
    models: [{ slug: "gpt-6.3-astra", name: "GPT-6.3-Astra", isDefault: true }],
  },
  {
    instanceId: "inst-claude",
    driver: "claudeAgent",
    label: "Claude",
    available: true,
    models: [{ slug: "claude-opus-5.5", name: "Opus 5.5", isDefault: true }],
  },
];

function makeView(overrides: Partial<ReadingView> = {}): ReadingView {
  return {
    paperKey: "1:BELL24",
    paperTitle: "Bell et al. 2024",
    threadId: "t1",
    sync: "synced",
    reconciling: false,
    canSend: true,
    runtimeMode: "approval-required",
    draft: { revision: 0, text: "", chips: [] },
    events: [],
    meta: new Map(),
    hasMoreHistory: false,
    providers: PROVIDERS,
    selected: { instanceId: "inst-codex", model: "gpt-6.3-astra" },
    activeRunId: null,
    requests: [],
    omitted: [],
    anchors: [],
    corrections: [],
    marks: [],
    agentFilter: "off",
    ...overrides,
  };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

async function flush() {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
}

async function mountQuiet(
  initial: ReadingView,
  opts: {
    chips?: ContextChip[];
    loadAttachment?: (ref: { messageId?: string; slot?: number; attachmentId?: string; annotationKey?: string }) => Promise<AttachmentImage | null>;
    listFigures?: (o?: { pageIndex?: number }) => Promise<readonly FigureCandidate[]>;
    renderFigure?: (c: { pageIndex: number; pageLabel: string; label: string; caption?: string; rect: readonly [number, number, number, number] }) => Promise<ContextChip>;
    composeText?: string;
    exportFigure?: NonNullable<PanelHost["reading"]>["exportFigure"];
    markResult?: (action: string, ids: readonly string[]) => MarkResult;
    t3AutoAttach?: boolean;
    dropChips?: (data: DataTransfer) => Promise<ContextChip[]>;
    consumeDraggedFigure?: () => DraggedFigure | null;
    onSwitchPaper?: (paperKey: PaperKey) => void;
    onCreateElement?: (tag: string, el: FakeEl) => void;
    rewind?: (messageId: string, mode: "edit" | "delete") => Promise<{ readonly text: string; readonly chips: readonly ContextChip[] } | void>;
  } = {},
) {
  const doc = new FakeDocument();
  if (opts.onCreateElement) {
    const origCreate = doc.createElementNS.bind(doc);
    doc.createElementNS = (ns: string, tag: string) => {
      const el = origCreate(ns, tag);
      opts.onCreateElement!(tag, el);
      return el;
    };
  }
  const root = new FakeShadowRoot(doc);
  let chips: ContextChip[] = opts.chips ?? [
    { id: "r1", kind: "reader", label: "Bell 2024 · p.4", auto: true, pinned: false, ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4" } },
  ];
  let settings: PanelSettings = withDefaults({
    uiLanguage: "en",
    ...(opts.t3AutoAttach !== undefined ? { t3AutoAttach: opts.t3AutoAttach } : {}),
  });
  let currentView = initial;
  const watchers = new Set<(v: ReadingView) => void>();
  const contextListeners = new Set<() => void>();
  const settingsListeners = new Set<() => void>();
  const attachListeners = new Set<(e: { paperKey: PaperKey; chip: ContextChip }) => void>();
  const liveFigureListeners = new Set<(e: { paperKey: PaperKey; chip: ContextChip } | null) => void>();
  const dragHoverListeners = new Set<(active: boolean) => void>();
  const calls = {
    open: [] as (string | ZoteroRef)[],
    acquire: [] as ZoteroRef[],
    draft: [] as Draft[],
    send: [] as Intent[],
    compose: [] as Intent[],
    loadAttachment: [] as Array<{ messageId?: string; slot?: number; attachmentId?: string; annotationKey?: string }>,
    listFigures: [] as Array<{ pageIndex?: number } | undefined>,
    renderFigure: [] as Array<{ pageIndex: number; pageLabel: string; label: string; caption?: string; rect: readonly [number, number, number, number] }>,
    marks: [] as Array<{ action: string; ids: readonly string[] }>,
    agentFilter: [] as boolean[],
    reattach: [] as (readonly string[])[],
    dismissHandoff: [] as string[],
    setSettings: [] as Partial<PanelSettings>[],
    dropChips: 0,
    consumeDraggedFigure: 0,
    rewind: [] as Array<{ messageId: string; mode: "edit" | "delete" }>,
  };

  const handle: PaperHandle = {
    paperKey: initial.paperKey,
    watch: (cb) => {
      watchers.add(cb);
      cb(currentView);
      return () => watchers.delete(cb);
    },
    draft: (d) => {
      calls.draft.push(d);
      currentView = { ...currentView, draft: d };
    },
    async compose(intent) {
      calls.compose.push(intent);
      return { text: opts.composeText ?? `[EXACT]\n${intent.text}`, chips: [] };
    },
    async send(intent) {
      calls.send.push(intent);
      return { messageId: "m-new", threadId: "t1" };
    },
    async retryDelivery() {},
    async abandon() {},
    async select() {},
    async interrupt() {},
    async respond() {},
    async earlier() {},
    async reconnect() {},
    async openT3() {},
    async reattach(ids) { calls.reattach.push(ids); },
    async dismissHandoff(hid) { calls.dismissHandoff.push(hid); },
    async relink() {},
    async correct() {},
    async marks(action, ids) {
      calls.marks.push({ action, ids });
      return opts.markResult ? opts.markResult(action, ids) : { done: [...ids], skipped: [] };
    },
    async agentFilter(on) { calls.agentFilter.push(on); },
    ...(opts.loadAttachment
      ? {
          loadAttachment: async (ref: { messageId?: string; slot?: number; attachmentId?: string; annotationKey?: string }) => {
            calls.loadAttachment.push(ref);
            return opts.loadAttachment!(ref);
          },
        }
      : {}),
    ...(opts.listFigures
      ? {
          listFigures: async (o?: { pageIndex?: number }) => {
            calls.listFigures.push(o);
            return opts.listFigures!(o);
          },
        }
      : {}),
    ...(opts.renderFigure
      ? {
          renderFigure: async (c: { pageIndex: number; pageLabel: string; label: string; caption?: string; rect: readonly [number, number, number, number] }) => {
            calls.renderFigure.push(c);
            return opts.renderFigure!(c);
          },
        }
      : {}),
    ...(opts.rewind
      ? {
          rewind: async (messageId: string, mode: "edit" | "delete") => {
            calls.rewind.push({ messageId, mode });
            return opts.rewind!(messageId, mode);
          },
        }
      : {}),
    release() {},
  };

  const port: ReadingPort = {
    acquire: async (ref) => {
      calls.acquire.push(ref);
      return handle;
    },
    background: () => () => {},
    openPaper: async (pk) => { opts.onSwitchPaper?.(pk); },
    onReveal: () => () => {},
    onAttachFigure: (cb) => {
      attachListeners.add(cb);
      return () => attachListeners.delete(cb);
    },
    onLiveFigure: (cb) => {
      liveFigureListeners.add(cb);
      return () => liveFigureListeners.delete(cb);
    },
    onFigureDragHover: (cb) => {
      dragHoverListeners.add(cb);
      return () => dragHoverListeners.delete(cb);
    },
    ...(opts.consumeDraggedFigure
      ? {
          consumeDraggedFigure: () => {
            calls.consumeDraggedFigure++;
            return opts.consumeDraggedFigure!();
          },
        }
      : {}),
  };

  const host = {
    reading: { exportFigure: opts.exportFigure },
    currentContext: () => chips,
    onContextChange: (cb: () => void) => {
      contextListeners.add(cb);
      return () => contextListeners.delete(cb);
    },
    dropChips: async (data: DataTransfer) => {
      calls.dropChips++;
      return opts.dropChips ? opts.dropChips(data) : [];
    },
    search: async () => [],
    open: async (t: string | ZoteroRef) => { calls.open.push(t); },
    saveFile: async () => null,
    saveNote: async () => ({ noteKey: "N1", itemKey: "BELL24", uri: "zotero://note/1" }),
    theme: () => "light" as const,
    onThemeChange: () => () => {},
    getSettings: () => settings,
    setSettings: async (patch: Partial<PanelSettings>) => {
      calls.setSettings.push(patch);
      settings = { ...settings, ...patch };
      for (const cb of settingsListeners) cb();
    },
    onSettingsChange: (cb: () => void) => {
      settingsListeners.add(cb);
      return () => settingsListeners.delete(cb);
    },
    locale: () => "en-US",
    paperTitle: () => "Bell et al. 2024",
    t3: port,
  } as unknown as PanelHost;

  const mounted = mountReading(root as unknown as ShadowRoot, host, port);
  cleanups.push(() => mounted.dispose());
  await flush();

  return {
    root,
    doc,
    calls,
    push(next: ReadingView) {
      currentView = next;
      for (const cb of watchers) cb(next);
    },
    setChips(next: ContextChip[]) {
      chips = next;
      for (const cb of contextListeners) cb();
    },
    emitAttachFigure(paperKey: PaperKey, chip: ContextChip) {
      for (const cb of attachListeners) cb({ paperKey, chip });
    },
    emitLiveFigure(ev: { paperKey: PaperKey; chip: ContextChip } | null) {
      for (const cb of liveFigureListeners) cb(ev);
    },
    emitDragHover(active: boolean) {
      for (const cb of dragHoverListeners) cb(active);
    },
  };
}

// ───────────────────────────── Tests ─────────────────────────────

test("sent-message thumbnails lazy load, open Lightbox without auto-jump, and only genuine PDF refs show Go to source", async () => {
  const events: ChatEvent[] = [
    {
      t: "user",
      id: "u1",
      text: "Compare these two images",
      chips: [
        { id: "r-skip", kind: "reader", label: "Bell 2024 · p.4", ref: { libraryID: 1, itemKey: "BELL24", pageLabel: "4" } },
        { id: "fig-1", kind: "area", label: "Fig 2", slot: 0, attachmentId: "att-1", ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4" } },
        { id: "img-paste", kind: "image", label: "Pasted screenshot", slot: 1, ref: { libraryID: 1 } },
      ],
    },
  ];
  const meta = new Map<string, RowMeta>([
    ["u1", { key: "rk-u1", messageId: "msg-u1", at: "2026-12-20T10:00:00Z", origin: "zotero", anchorIds: [] }],
  ]);

  const ctx = await mountQuiet(makeView({ events, meta }), {
    loadAttachment: async () => ({ mime: "image/png", data: TINY_PNG }),
  });

  // Redundant reader chip skipped in sent bubble
  assert.equal(ctx.root.querySelectorAll(".ubub__chips").length, 0);
  const thumbs = ctx.root.querySelectorAll(".uthumb");
  assert.equal(thumbs.length, 2);
  assert.equal(ctx.calls.loadAttachment.length, 2);
  assert.equal(ctx.calls.loadAttachment[0]!.attachmentId, "att-1");
  assert.equal(ctx.calls.loadAttachment[0]!.messageId, "msg-u1");

  // Click PDF figure thumbnail -> opens Lightbox WITHOUT calling actions.open
  thumbs[0]!.click();
  assert.equal(ctx.calls.open.length, 0);
  const lb1 = ctx.root.querySelector(".t3-lb")!;
  assert.ok(lb1);
  assert.equal(ctx.root.querySelector(".lb"), null, "Stock ACP .lb class must never be used by T3 Lightbox");
  const goBtn1 = lb1.querySelector(".t3-lb__go")!;
  assert.match(goBtn1.textContent, /Go to source \(p\.4\)/);

  // Explicit Go to source calls actions.open and closes lightbox
  goBtn1.click();
  assert.equal(ctx.calls.open.length, 1);
  assert.equal(ctx.root.querySelector(".t3-lb"), null);
  assert.equal(ctx.doc.activeElement, thumbs[0]);

  // Pasted image without PDF ref -> Lightbox hides Go to source button
  thumbs[1]!.click();
  assert.equal(ctx.calls.open.length, 1);
  const lb2 = ctx.root.querySelector(".t3-lb")!;
  assert.equal(lb2.querySelector(".t3-lb__go"), null, "pasted image without PDF ref has no Go to source button");
  // Toggle zoom Fit / 100%
  const zoomBtn = lb2.querySelector(".t3-lb__zoom")!;
  assert.equal(zoomBtn.textContent, "100%");
  zoomBtn.click();
  assert.equal(zoomBtn.textContent, "Fit");
  // Escape dismisses and restores focus
  lb2.dispatchEvent(new FakeEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(ctx.root.querySelector(".t3-lb"), null);
  assert.equal(ctx.doc.activeElement, thumbs[1]);
});

test("quote card expands in place without auto-jump and exposes explicit Go to source + Filter discussion", async () => {
  const anchor: Anchor = {
    id: "anc-q1",
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4", annotationKey: "ANNQ1" },
    kind: "highlight",
    label: "Claim · p.4",
    quote: "Long excerpt text that spans beyond two lines in the compact sidebar.",
    readerComment: "Check controls here",
    rowKeys: ["rk-u1"],
    state: "linked",
  };
  const events: ChatEvent[] = [
    {
      t: "user",
      id: "u1",
      text: "Is this accurate?",
      chips: [
        { id: "q-1", kind: "annotation", label: "Highlight", text: anchor.quote, ref: anchor.ref },
      ],
    },
  ];
  const meta = new Map<string, RowMeta>([
    ["u1", { key: "rk-u1", at: "2026-12-20T10:00:00Z", origin: "zotero", anchorIds: ["anc-q1"] }],
  ]);

  const ctx = await mountQuiet(makeView({ events, meta, anchors: [anchor] }));
  const quoteCard = ctx.root.querySelector(".uquote")!;
  assert.equal(quoteCard.classList.contains("uquote--open"), false);

  // Clicking quote card expands in place WITHOUT calling actions.open
  quoteCard.querySelector(".uquote__toggle")!.click();
  assert.equal(ctx.calls.open.length, 0);
  assert.equal(quoteCard.classList.contains("uquote--open"), true);
  assert.match(quoteCard.textContent, /Check controls here/);

  // Explicit Go to source calls actions.open
  quoteCard.querySelector(".uquote__go")!.click();
  assert.equal(ctx.calls.open.length, 1);

  // Filter discussion opens slim FilterBar
  quoteCard.querySelector(".uquote__filter")!.click();
  assert.equal(ctx.root.querySelector(".filter-bar")!.hidden, false);
});

test("Adjust crop in shared Lightbox emits normalized [x, y, w, h]", () => {
  const doc = new FakeDocument();
  const app = doc.createElementNS("http://www.w3.org/1999/xhtml", "div") as FakeEl;
  app.className = "zmc";
  app.setRect({ left: 0, top: 0, width: 400, height: 600 });

  let emitted: [number, number, number, number] | null = null;
  openLightbox({
    root: app as unknown as HTMLElement,
    src: `data:image/png;base64,${TINY_PNG}`,
    label: "Fig 2",
    pageLabel: "4",
    onAdjustCrop: (rect) => { emitted = rect; },
  });

  const img = app.querySelector(".t3-lb__img")!;
  img.setRect({ left: 100, top: 50, width: 200, height: 200 });

  // Enter Adjust crop mode
  app.querySelector(".t3-lb__crop-btn")!.click();
  const layer = app.querySelector(".t3-lb__crop-layer")!;
  assert.equal(layer.hidden, false);

  // Drag rectangle from (150, 75) to (250, 175) -> normalized [0.25, 0.125, 0.5, 0.5]
  layer.dispatchEvent(new FakeEvent("pointerdown", { button: 0, clientX: 150, clientY: 75 }));
  layer.dispatchEvent(new FakeEvent("pointermove", { button: 0, clientX: 250, clientY: 175 }));
  layer.dispatchEvent(new FakeEvent("pointerup", { button: 0, clientX: 250, clientY: 175 }));

  app.querySelector(".t3-lb__apply-crop")!.click();
  assert.deepEqual(emitted, [0.25, 0.125, 0.5, 0.5]);
  assert.equal(app.querySelector(".t3-lb"), null, "lightbox closes after applying crop");
});

test("preview export uses the pending page crop without applying it, and recovers from errors", async () => {
  const doc = new FakeDocument();
  const app = doc.createElementNS("http://www.w3.org/1999/xhtml", "div") as FakeEl;
  app.className = "zmc";
  const ref = { libraryID: 1, itemKey: "PAPER123", attachmentKey: "PDF00001", pageIndex: 0, rect: [0, 0, 1, 1] as const };
  const sent: unknown[] = [];
  const lb = openLightbox({
    root: app as unknown as HTMLElement, ref, label: "Fig 2", src: `data:image/png;base64,${TINY_PNG}`,
    startCropping: true, initialCrop: [0.1, 0.1, 0.5, 0.5], onAdjustCrop: () => assert.fail("unexpected attach"),
    exportFigure: async (selection, _, action) => {
      sent.push([action, selection.rect]);
      if (action === "save") throw new Error("Disk full");
      return "Copied 8192 × 4096 px";
    },
  });
  const run = async (button: string) => { app.querySelector(button)!.click(); await flush(); };
  await run(".t3-lb__save-image");
  assert.equal(app.querySelector(".t3-lb__result")!.textContent, "Disk full");
  app.querySelector(".t3-lb__img")!.setRect({ left: 0, top: 0, width: 400, height: 200 });
  const layer = app.querySelector(".t3-lb__crop-layer")!;
  layer.dispatchEvent(new FakeEvent("pointerdown", { button: 0, clientX: 300, clientY: 100 }));
  assert.equal(app.querySelector(".t3-lb__copy-image")!.disabled, true);
  layer.dispatchEvent(new FakeEvent("pointerup", { button: 0, clientX: 100, clientY: 50 }));
  await run(".t3-lb__copy-image");
  assert.deepEqual(sent, [["save", [0.1, 0.1, 0.5, 0.5]], ["copy", [0.25, 0.25, 0.5, 0.25]]]);
  assert.equal(app.querySelector(".t3-lb__result")!.textContent, "Copied 8192 × 4096 px");
  lb.close();
});

test("T3FiguresPopover lists On this page + Whole page + Other pages and attaches rendered figure", async () => {
  const candidates: FigureCandidate[] = [
    {
      id: "f-p4",
      label: "Fig 2",
      caption: "Dose-response curves",
      pageIndex: 3,
      pageLabel: "4",
      rect: [0.1, 0.2, 0.8, 0.4],
      source: "pdfjs",
      thumbnail: { mime: "image/png", data: TINY_PNG },
    },
    {
      id: "f-p7",
      label: "Table 1",
      pageIndex: 6,
      pageLabel: "7",
      rect: [0.05, 0.1, 0.9, 0.3],
      source: "sdt",
      thumbnail: { mime: "image/png", data: TINY_PNG },
    },
  ];
  const ctx = await mountQuiet(makeView(), {
    listFigures: async () => candidates,
    renderFigure: async (c) => ({
      id: `rendered-${c.label}`,
      kind: "area",
      label: c.label,
      auto: false,
      pinned: false,
      image: { mime: "image/png", data: TINY_PNG },
      ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: c.pageIndex, pageLabel: c.pageLabel },
    }),
  });

  const figBtn = ctx.root.querySelector(".fig-btn")!;
  assert.equal(figBtn.hidden, false);
  figBtn.click();
  await flush();

  const pop = ctx.root.querySelector(".fig-pop")!;
  assert.equal(pop.hidden, false);
  assert.match(pop.textContent, /On this page \(p\.4\)/);
  assert.match(pop.textContent, /Whole page \(p\.4\)/);
  assert.match(pop.textContent, /Other pages/);
  assert.match(pop.textContent, /Table 1/);

  // Click Fig 2 card to render & attach to composer draft
  const fig2Card = pop.querySelectorAll(".fig-card").find((el) => el.dataset.figureId === "f-p4")!;
  fig2Card.querySelector(".fig-card__main")!.click();
  await flush();
  assert.equal(ctx.calls.renderFigure.length, 1);
  assert.equal(ctx.calls.renderFigure[0]!.label, "Fig 2");
  assert.equal(pop.hidden, true);
  assert.equal(ctx.root.querySelector(".cstrip")!.hidden, false);
  assert.ok(ctx.calls.draft.some((d) => d.chips.some((c) => c.id === "rendered-Fig 2")));
});

test("InlineMarksCard renders streaming, pending, and collapsed resolved states with zero 'Hide agent marks'", async () => {
  const rk = "rk-a1";
  const events: ChatEvent[] = [
    { t: "turn_start", turn: "a1" },
    { t: "text", turn: "a1", delta: "Check these passages." },
    { t: "turn_end", turn: "a1", stop: "end_turn" },
  ];
  const baseMeta = (marksPendingStream: boolean) =>
    new Map<string, RowMeta>([
      ["a1", { key: rk, at: "2026-12-20T10:00:00Z", origin: "zotero", anchorIds: [], marksPendingStream }],
    ]);

  // 1. Streaming state
  const ctx = await mountQuiet(makeView({ events, meta: baseMeta(true) }));
  assert.match(ctx.root.querySelector(".imarks")!.textContent, /Preparing PDF marks…/);
  assert.ok(!ctx.root.textContent.toLowerCase().includes("hide agent marks"));

  // 2. Pending proposals (2 marks -> Add all / Dismiss all)
  const pendingMarks: AgentMark[] = [
    {
      id: "m1", batchId: rk, rowKey: rk, kind: "highlight",
      ref: { libraryID: 1, itemKey: "BELL24", pageLabel: "4" },
      quote: "First finding",
      by: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", basis: "reported" },
      state: "proposed",
    },
    {
      id: "m2", batchId: rk, rowKey: rk, kind: "highlight",
      ref: { libraryID: 1, itemKey: "BELL24", pageLabel: "5" },
      quote: "Second finding",
      by: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", basis: "reported" },
      state: "proposed",
    },
  ];
  ctx.push(makeView({ events, meta: baseMeta(false), marks: pendingMarks }));
  const pendingCard = ctx.root.querySelector(".imarks--pending")!;
  assert.ok(pendingCard);
  assert.match(pendingCard.textContent, /Suggested 2 PDF marks/);
  assert.ok(pendingCard.querySelector(".imarks__add-all"));
  assert.ok(pendingCard.querySelector(".imarks__dismiss-all"));
  pendingCard.querySelector(".imarks__add-all")!.click();
  await flush();
  assert.deepEqual(ctx.calls.marks[0], { action: "accept", ids: ["m1", "m2"] });

  // 3. Resolved state collapses to single quiet expandable line
  const resolvedMarks = pendingMarks.map((m) => ({ ...m, state: "written" as const, ref: { ...m.ref, annotationKey: `ANN-${m.id}` } }));
  ctx.push(makeView({ events, meta: baseMeta(false), marks: resolvedMarks }));
  const resolvedCard = ctx.root.querySelector(".imarks--resolved")!;
  assert.ok(resolvedCard);
  assert.match(resolvedCard.textContent, /2 marks added/);
  assert.ok(resolvedCard.querySelector(".imarks__undo"));
  assert.ok(!resolvedCard.textContent.toLowerCase().includes("hide agent marks"));

  // Single dismissed mark hides Undo button
  const doc = new FakeDocument();
  const single = new InlineMarksCard({ onAction: async () => ({ done: [], skipped: [] }), onJump: () => {} });
  single.update([
    {
      id: "m-d", batchId: "b", rowKey: "rk", kind: "note",
      ref: { libraryID: 1, itemKey: "BELL24", pageLabel: "2" },
      by: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", basis: "reported" },
      state: "dismissed",
    },
  ]);
  assert.match(single.el.textContent, /1 mark dismissed/);
  assert.equal(single.el.querySelector(".imarks__undo"), null);
  assert.equal(single.el.querySelector(".amarks__undo-batch"), null);
  assert.ok(doc);
  single.dispose();
});

test("View sent context action on user message opens read-only modal", async () => {
  const events: ChatEvent[] = [
    { t: "user", id: "u1", text: "Why does it diverge?", chips: [] },
  ];
  const meta = new Map<string, RowMeta>([
    ["u1", {
      key: "rk-u1",
      at: "2026-12-20T10:00:00Z",
      origin: "zotero",
      anchorIds: [],
      sentContext: "[PAPER 1:BELL24]\nMethods p.4: log2-normalized",
    }],
  ]);
  const ctx = await mountQuiet(makeView({ events, meta }));
  const btn = ctx.root.querySelector(".ubub__ctx-btn")!;
  assert.ok(btn);
  btn.click();
  const modal = ctx.root.querySelector(".ro-modal")!;
  assert.ok(modal);
  assert.match(modal.querySelector(".ro-modal__pre")!.textContent, /log2-normalized/);
  modal.dispatchEvent(new FakeEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(ctx.root.querySelector(".ro-modal"), null);
  assert.equal(ctx.doc.activeElement, btn);
});

test("port.onAttachFigure attaches chip to draft and focuses composer", async () => {
  const ctx = await mountQuiet(makeView());
  const chip: ContextChip = {
    id: "pdf-fig-2",
    kind: "area",
    label: "Fig 2 · p.4",
    auto: false,
    pinned: false,
    image: { mime: "image/png", data: TINY_PNG },
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4" },
  };
  ctx.emitAttachFigure("1:BELL24", chip);
  await flush();

  const strip = ctx.root.querySelector(".cstrip")!;
  assert.equal(strip.hidden, false);
  assert.ok(strip.querySelector(".thumb--mini"));
  assert.equal(ctx.doc.activeElement, ctx.root.querySelector(".cin"));
  assert.ok(ctx.calls.draft.some((d) => d.chips.some((c) => c.id === "pdf-fig-2")));
});

test("header menu contains Open in T3, Reconnect, Agent marks (N), and Inspect exact outgoing message", async () => {
  const marks: AgentMark[] = [
    {
      id: "m1", batchId: "b", rowKey: "rk", kind: "highlight",
      ref: { libraryID: 1, itemKey: "BELL24", pageLabel: "4" },
      quote: "q",
      by: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", basis: "reported" },
      state: "proposed",
    },
  ];
  const ctx = await mountQuiet(makeView({ marks, agentFilter: "off" }), {
    composeText: "[SYSTEM]\nExact payload text",
  });
  ctx.root.querySelector(".hd__more")!.click();
  const menu = ctx.root.querySelector(".hd__menu")!;
  assert.match(menu.textContent, /Open in T3/);
  assert.match(menu.textContent, /Reconnect/);
  assert.match(menu.textContent, /Agent marks \(1\)/);
  assert.match(menu.textContent, /Inspect exact outgoing message/);

  menu.querySelector(".hd__menu-inspect")!.click();
  await flush();
  assert.match(ctx.root.querySelector(".ro-modal__pre")!.textContent, /Exact payload text/);
  ctx.root.querySelector(".ro-modal")!.dispatchEvent(new FakeEvent("keydown", { key: "Escape", bubbles: true }));

  ctx.root.querySelector(".hd__more")!.click();
  menu.querySelector(".hd__menu-marks")!.click();
  const pop = ctx.root.querySelector(".amarks-pop")!;
  assert.equal(pop.hidden, false);
  assert.match(pop.textContent, /Agent marks only/);
  assert.ok(pop.textContent.includes(D1_HONEST_NOTE));
});

test("stopped assistant run renders calm muted inline line instead of bordered box", async () => {
  const events: ChatEvent[] = [
    { t: "turn_start", turn: "a1" },
    { t: "text", turn: "a1", delta: "Partial answer" },
    { t: "turn_end", turn: "a1", stop: "cancelled" },
  ];
  const meta = new Map<string, RowMeta>([
    ["a1", { key: "rk-a1", at: "2026-12-20T10:00:00Z", origin: "zotero", anchorIds: [] }],
  ]);
  const ctx = await mountQuiet(makeView({ events, meta }));
  const stop = ctx.root.querySelector(".stopnote--quiet")!;
  assert.ok(stop);
  assert.equal(stop.textContent, "· Stopped before finishing");
});

test("inline handoff divider popover replaces permanent amber dock banner", async () => {
  const omitted: OmittedAttachment[] = [
    {
      id: "o1", handoffId: "h1", label: "Fig 3B · p.6", kind: "area", pageLabel: "6",
      fromLabel: "claudeAgent", toLabel: "codex", state: "omitted",
    },
  ];
  const events: ChatEvent[] = [
    { t: "turn_start", turn: "a1" },
    { t: "text", turn: "a1", delta: "Switched" },
    { t: "turn_end", turn: "a1", stop: "end_turn" },
  ];
  const meta = new Map<string, RowMeta>([
    ["a1", {
      key: "rk-a1", at: "2026-12-20T10:00:00Z", origin: "zotero", handoffId: "h1", anchorIds: [],
      attribution: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", effort: "medium", basis: "reported" },
    }],
  ]);
  const ctx = await mountQuiet(makeView({ events, meta, omitted }));
  assert.equal(ctx.root.querySelector(".handoff-warn"), null);
  const div = ctx.root.querySelector(".handoff-div")!;
  assert.match(div.textContent, /1 figure omitted/);
  div.querySelector(".handoff-div__omit")!.click();
  const pop = div.querySelector(".handoff-pop")!;
  assert.equal(pop.hidden, false);
  assert.doesNotMatch(pop.textContent, /p\.6 · p\.6/);
  pop.querySelector(".handoff-pop__item")!.click();
  assert.deepEqual(ctx.calls.reattach, [["o1"]]);
});

// ───────────────────────────── Stage 4 Review Regression Tests ─────────────────────────────

test("B1/B2: standalone popover classes (no .menu collision) and namespaced .t3-lb styles", async () => {
  const ctx = await mountQuiet(makeView(), {
    listFigures: async () => [],
    renderFigure: async (c) => ({
      id: "r", kind: "area", label: c.label, auto: false, pinned: false,
      image: { mime: "image/png", data: TINY_PNG },
      ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: c.pageIndex, pageLabel: c.pageLabel },
    }),
  });
  ctx.root.querySelector(".hd__more")!.click();
  ctx.root.querySelector(".hd__menu-marks")!.click();
  const amarksPop = ctx.root.querySelector(".amarks-pop")!;
  assert.equal(amarksPop.classList.contains("menu"), false, "amarks-pop must not carry .menu class");

  ctx.root.querySelector(".fig-btn")!.click();
  await flush();
  const figPop = ctx.root.querySelector(".fig-pop")!;
  assert.equal(figPop.classList.contains("menu"), false, "fig-pop must not carry .menu class");

  assert.match(T3_STYLES, /\.amarks-pop\s*\{[^}]*bottom:\s*auto[^}]*left:\s*auto[^}]*padding:\s*0/);
  assert.match(T3_STYLES, /\.fig-pop\s*\{[^}]*left:\s*0;\s*right:\s*0;\s*width:\s*auto[^}]*padding:\s*0/);
  assert.doesNotMatch(T3_STYLES.replace(/\/\*[\s\S]*?\*\//g, ""), /\.lb(?:\b|__)/, "T3_STYLES must not target Stock ACP .lb* classes");
});

test("B3: fig-card__crop renders full page [0,0,1,1], caches per page, and opens directly in crop mode with initialCrop", async () => {
  const exports: ZoteroRef[] = [];
  const candidates: FigureCandidate[] = [
    {
      id: "f-p4", label: "Fig 2", pageIndex: 3, pageLabel: "4",
      rect: [0.1, 0.2, 0.5, 0.3], source: "pdfjs",
      thumbnail: { mime: "image/png", data: TINY_PNG },
    },
  ];
  const ctx = await mountQuiet(makeView(), {
    listFigures: async () => candidates,
    exportFigure: async (ref) => { exports.push(ref); return null; },
    renderFigure: async (c) => ({
      id: `fig-${c.rect.join(",")}`,
      kind: "area",
      label: c.label,
      auto: false,
      pinned: false,
      image: { mime: "image/png", data: TINY_PNG },
      ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: c.pageIndex, pageLabel: c.pageLabel },
    }),
  });

  ctx.root.querySelector(".fig-btn")!.click();
  await flush();
  const pop = ctx.root.querySelector(".fig-pop")!;
  pop.querySelector(".fig-card__crop")!.click();
  await flush();

  assert.equal(ctx.calls.renderFigure.length, 1);
  assert.deepEqual(ctx.calls.renderFigure[0]!.rect, [0, 0, 1, 1], "crop lightbox must render full page");

  const lb = ctx.root.querySelector(".t3-lb")!;
  assert.ok(lb, "lightbox opened");
  const layer = lb.querySelector(".t3-lb__crop-layer")!;
  assert.equal(layer.hidden, false, "opened directly in crop mode");
  const box = lb.querySelector(".t3-lb__crop-box")!;
  assert.equal(box.style.left, "10%");
  assert.equal(box.style.top, "20%");
  assert.equal(box.style.width, "50%");
  assert.equal(box.style.height, "30%");
  lb.querySelector(".t3-lb__save-image")!.click();
  await flush();
  assert.deepEqual(exports, [{ libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3,
    pageLabel: "4", rect: [0.1, 0.2, 0.5, 0.3] }]);

  // I4: pointerdown inside .t3-lb must NOT close T3FiguresPopover
  const ev = new FakeEvent("pointerdown", { bubbles: true });
  ev._setPath([layer, lb, ctx.root]);
  ctx.doc.dispatchEvent(ev, true);
  assert.equal(pop.hidden, false, "clicking inside .t3-lb keeps figures popover open");

  // Close lightbox and re-open crop for same page -> uses cached full page render
  lb.querySelector(".t3-lb__x")!.click();
  pop.querySelector(".fig-card__crop")!.click();
  await flush();
  assert.equal(ctx.calls.renderFigure.length, 1, "full page render cached while popover is open");
});

test("B3: composer figure chip Adjust crop renders full page; pasted image omits Adjust crop", async () => {
  const figChip: ContextChip = {
    id: "area-1", kind: "area", label: "Fig 1", auto: false, pinned: false,
    image: { mime: "image/png", data: TINY_PNG },
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 2, pageLabel: "3" },
  };
  const pastedChip: ContextChip = {
    id: "img-1", kind: "image", label: "Screenshot", auto: false, pinned: false,
    image: { mime: "image/png", data: TINY_PNG },
    ref: { libraryID: 1 },
  };
  const ctx = await mountQuiet(makeView({ draft: { revision: 1, text: "Look", chips: [figChip, pastedChip] } }), {
    renderFigure: async (c) => ({
      id: `recrop-${c.rect.join(",")}`, kind: "area", label: c.label, auto: false, pinned: false,
      image: { mime: "image/png", data: TINY_PNG },
      ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: c.pageIndex, pageLabel: c.pageLabel },
    }),
  });

  const thumbButtons = ctx.root.querySelectorAll(".thumb__main");
  assert.equal(thumbButtons.length, 2);

  // Pasted image has NO Adjust crop button
  thumbButtons[1]!.click();
  const pastedLb = ctx.root.querySelector(".t3-lb")!;
  assert.equal(pastedLb.querySelector(".t3-lb__crop-btn"), null);
  pastedLb.querySelector(".t3-lb__x")!.click();

  // Figure chip Adjust crop fetches full page [0,0,1,1] and opens crop mode directly
  thumbButtons[0]!.click();
  const figLb = ctx.root.querySelector(".t3-lb")!;
  figLb.querySelector(".t3-lb__crop-btn")!.click();
  await flush();
  assert.equal(ctx.calls.renderFigure.length, 1);
  assert.deepEqual(ctx.calls.renderFigure[0]!.rect, [0, 0, 1, 1]);
  assert.equal(ctx.root.querySelector(".t3-lb__crop-layer")!.hidden, false);
});

test("B4: cold port.onAttachFigure preserves draft text and survives re-entrant paint", async () => {
  const doc = new FakeDocument();
  const root = new FakeShadowRoot(doc);
  let watchCb: ((v: ReadingView) => void) | null = null;
  let attachCb: ((e: { paperKey: PaperKey; chip: ContextChip }) => void) | null = null;
  const savedDrafts: Draft[] = [];

  const handle: PaperHandle = {
    paperKey: "1:BELL24",
    watch: (cb) => { watchCb = cb; return () => { watchCb = null; }; },
    draft: (d) => {
      savedDrafts.push(d);
      // Re-entrant paint with the new draft!
      watchCb?.(makeView({ draft: d }));
    },
    async compose() { return { text: "", chips: [] }; },
    async send() { return { messageId: "m1", threadId: "t1" }; },
    async retryDelivery() {}, async abandon() {}, async select() {}, async interrupt() {},
    async respond() {}, async earlier() {}, async reconnect() {}, async openT3() {},
    async reattach() {}, async dismissHandoff() {}, async relink() {}, async correct() {},
    async marks() { return { done: [], skipped: [] }; }, async agentFilter() {},
    release() {},
  };
  const port: ReadingPort = {
    acquire: async () => handle,
    background: () => () => {},
    openPaper: async () => {},
    onReveal: () => () => {},
    onAttachFigure: (cb) => { attachCb = cb; return () => { attachCb = null; }; },
  };
  const host = {
    currentContext: () => [{ id: "r1", kind: "reader", label: "Bell 2024", auto: true, pinned: false, ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001" } }],
    onContextChange: () => () => {},
    search: async () => [],
    open: async () => {},
    saveFile: async () => null,
    saveNote: async () => ({ noteKey: "N1", itemKey: "BELL24", uri: "zotero://note/1" }),
    theme: () => "light" as const,
    onThemeChange: () => () => {},
    getSettings: () => withDefaults({ uiLanguage: "en" }),
    onSettingsChange: () => () => {},
    locale: () => "en-US",
    paperTitle: () => "Bell 2024",
    t3: port,
  } as unknown as PanelHost;

  const mounted = mountReading(root as unknown as ShadowRoot, host, port);
  cleanups.push(() => mounted.dispose());
  await flush();

  const figureChip: ContextChip = {
    id: "cold-fig", kind: "area", label: "Fig 4", auto: false, pinned: false,
    image: { mime: "image/png", data: TINY_PNG },
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 1, pageLabel: "2" },
  };
  // Fire attachFigure BEFORE first paint arrives
  attachCb!({ paperKey: "1:BELL24", chip: figureChip });
  // Now deliver first cold view WITH pre-existing draft text
  watchCb!(makeView({ draft: { revision: 3, text: "Saved question text", chips: [] } }));
  await flush();

  assert.equal(savedDrafts.length, 1);
  assert.equal(savedDrafts[0]!.text, "Saved question text", "cold attachFigure must not wipe draft text");
  assert.ok(savedDrafts[0]!.chips.some((c) => c.id === "cold-fig"));
  assert.equal(root.querySelector(".cin")!.value, "Saved question text");
});

test("I1/I2: crop preserves previous rect on tiny click, supports document pointerup, and Esc works via capture phase", () => {
  const doc = new FakeDocument();
  const root = new FakeShadowRoot(doc);
  initEnv(root as unknown as ShadowRoot);
  const app = doc.createElementNS("http://www.w3.org/1999/xhtml", "div") as FakeEl;
  app.className = "zmc";
  root.appendChild(app);
  let emitted: [number, number, number, number] | null = null;
  openLightbox({
    root: app as unknown as HTMLElement,
    src: `data:image/png;base64,${TINY_PNG}`,
    label: "Fig 2",
    initialCrop: [0.1, 0.2, 0.4, 0.3],
    startCropping: true,
    onAdjustCrop: (rect) => { emitted = rect; },
  });
  const img = app.querySelector(".t3-lb__img")!;
  img.setRect({ left: 0, top: 0, width: 200, height: 200 });
  const layer = app.querySelector(".t3-lb__crop-layer")!;
  assert.equal(layer.hidden, false);

  // Tiny accidental click (< 0.02) preserves previous [0.1, 0.2, 0.4, 0.3]
  layer.dispatchEvent(new FakeEvent("pointerdown", { button: 0, pointerId: 1, clientX: 50, clientY: 50 }));
  doc.dispatchEvent(new FakeEvent("pointerup", { button: 0, pointerId: 1, clientX: 52, clientY: 51 }));
  const box = app.querySelector(".t3-lb__crop-box")!;
  assert.equal(box.style.left, "10%");
  assert.equal(box.style.width, "40%");

  // Drag completed via document-level pointermove / pointerup
  layer.dispatchEvent(new FakeEvent("pointerdown", { button: 0, pointerId: 2, clientX: 20, clientY: 40 }));
  doc.dispatchEvent(new FakeEvent("pointermove", { button: 0, pointerId: 2, clientX: 180, clientY: 160 }));
  doc.dispatchEvent(new FakeEvent("pointerup", { button: 0, pointerId: 2, clientX: 180, clientY: 160 }));
  assert.equal(box.style.left, "10%");
  assert.equal(box.style.width, "80%");

  // IME composing Escape ignored
  doc.dispatchEvent(new FakeEvent("keydown", { key: "Escape", isComposing: true }), true);
  assert.equal(layer.hidden, false);

  // Capture-phase Escape exits crop mode, second Escape closes lightbox and removes listener
  assert.equal(doc.listenerCount("keydown", true), 1);
  doc.dispatchEvent(new FakeEvent("keydown", { key: "Escape" }), true);
  assert.equal(layer.hidden, true);
  doc.dispatchEvent(new FakeEvent("keydown", { key: "Escape" }), true);
  assert.equal(app.querySelector(".t3-lb"), null);
  assert.equal(doc.listenerCount("keydown", true), 0);

  // ReadOnlyModal also supports capture-phase Escape and cleans up listener
  openReadOnlyModal({ root: app as unknown as HTMLElement, title: "Out", text: "body" });
  assert.equal(doc.listenerCount("keydown", true), 1);
  doc.dispatchEvent(new FakeEvent("keydown", { key: "Escape" }), true);
  assert.equal(app.querySelector(".ro-modal"), null);
  assert.equal(doc.listenerCount("keydown", true), 0);
  assert.equal(emitted, null);
});

test("I3: resolved InlineMarksCard uses space-separated imarks--open class and restores focus on toggle", () => {
  const doc = new FakeDocument();
  const root = new FakeShadowRoot(doc);
  initEnv(root as unknown as ShadowRoot);
  const card = new InlineMarksCard({ onAction: async () => ({ done: [], skipped: [] }), onJump: () => {} });
  root.appendChild(card.el as unknown as FakeEl);
  card.update([
    {
      id: "m-w", batchId: "b", rowKey: "rk", kind: "highlight",
      ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageLabel: "2", annotationKey: "AW1" },
      by: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", basis: "reported" },
      state: "written",
    },
  ]);
  const summaryBtn = card.el.querySelector(".imarks__summary") as HTMLButtonElement;
  summaryBtn.click();
  assert.equal(card.el.classList.contains("imarks--open"), true);
  assert.equal(card.el.className.includes(".imarks--open"), false);
  assert.equal(doc.activeElement, card.el.querySelector(".imarks__summary"));
  card.dispose();
});

test("I5: rejected loadAttachment retries on click and on reconnect from offline", async () => {
  let attempt = 0;
  const events: ChatEvent[] = [
    {
      t: "user", id: "u1", text: "Check fig",
      chips: [{ id: "f1", kind: "area", label: "Fig 1", slot: 0, attachmentId: "a1", ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 0, pageLabel: "1" } }],
    },
  ];
  const meta = new Map<string, RowMeta>([
    ["u1", { key: "rk-u1", messageId: "msg-u1", at: "2026-12-20T10:00:00Z", origin: "zotero", anchorIds: [] }],
  ]);
  const ctx = await mountQuiet(makeView({ events, meta, sync: "offline" }), {
    loadAttachment: async () => {
      attempt++;
      if (attempt < 3) throw new Error("offline");
      return { mime: "image/png", data: TINY_PNG };
    },
  });
  const thumb = ctx.root.querySelector(".uthumb")!;
  assert.equal(attempt, 1);
  assert.equal(thumb.classList.contains("uthumb--missing"), true);

  // Clicking unavailable thumbnail retries
  thumb.click();
  await flush();
  assert.equal(attempt, 2);

  // Transitioning from offline -> synced retries automatically
  ctx.push(makeView({ events, meta, sync: "synced" }));
  await flush();
  assert.equal(attempt, 3);
  assert.ok(ctx.root.querySelector(".uthumb__img"));
});

test("Minors: hasGenuinePdfRef, handoff catalog model name, quote title toggle, bare item chip disabled", async () => {
  assert.equal(hasGenuinePdfRef({ libraryID: 1, pageLabel: "2" }), false, "pageLabel alone without item/attachment/annotation key is not genuine");
  assert.equal(hasGenuinePdfRef({ libraryID: 1, itemKey: "BELL24", pageLabel: "2" }), true);

  const div = renderHandoffDivider(
    {
      key: "rk-h", at: "2026-12-20T10:00:00Z", origin: "zotero", handoffId: "h1", anchorIds: [],
      attribution: { instanceId: "inst-claude", driver: "claudeAgent", model: "claude-opus-5.5", effort: "high", basis: "reported" },
    },
    0,
    undefined,
    { providers: PROVIDERS },
  );
  assert.match(div.textContent, /Opus 5\.5/);

  const events: ChatEvent[] = [
    {
      t: "user", id: "u1", text: "See",
      chips: [
        { id: "q1", kind: "selection", label: "Quote", text: "Excerpt", ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageLabel: "2" } },
        { id: "bare", kind: "item", label: "Bare T3 item", ref: { libraryID: 1 } },
      ],
    },
  ];
  const meta = new Map<string, RowMeta>([
    ["u1", { key: "rk-u1", at: "2026-12-20T10:00:00Z", origin: "zotero", anchorIds: [] }],
  ]);
  const ctx = await mountQuiet(makeView({ events, meta }));
  const bareBtn = ctx.root.querySelector(".ubub__chips .chip")!;
  assert.equal(bareBtn.disabled, true, "bare T3 item chip without itemKey/attachmentKey is disabled");
  const qToggle = ctx.root.querySelector(".uquote__toggle")!;
  assert.equal(qToggle.title, "Expand quote");
  qToggle.click();
  assert.equal(qToggle.title, "Collapse quote");
});

// ───────────────────────────── Stage 2B: Auto-attach + Drag/Drop/Paste ─────────────────────────────

function fakeDataTransfer(init: { data?: Record<string, string>; files?: File[] } = {}) {
  const store = new Map<string, string>(Object.entries(init.data ?? {}));
  return {
    files: init.files ?? [],
    effectAllowed: "",
    dropEffect: "",
    setData(type: string, value: string) { store.set(type, value); },
    getData(type: string) { return store.get(type) ?? ""; },
  };
}

test("Stage 2B: Auto toggle defaults Off, ignores live selection/annotation/area while keeping reader switching, and persists On", async () => {
  const readerBell: ContextChip = {
    id: "r-bell", kind: "reader", label: "Bell 2024 · p.4", auto: true, pinned: false,
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4" },
  };
  const liveSel: ContextChip = {
    id: "sel-live", kind: "selection", label: "Selection", text: "live selected text", auto: true, pinned: false,
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4" },
  };
  const liveAnn: ContextChip = {
    id: "ann-live", kind: "annotation", label: "Highlight · p.4", text: "highlighted claim", auto: true, pinned: false,
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4", annotationKey: "ANN1" },
  };
  const liveArea: ContextChip = {
    id: "area-live", kind: "area", label: "Area · p.4", auto: true, pinned: false,
    image: { mime: "image/png", data: TINY_PNG },
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4" },
  };

  const ctx = await mountQuiet(makeView(), { chips: [readerBell, liveSel, liveAnn, liveArea] });
  const autoBtn = ctx.root.querySelector(".cauto")!;
  assert.ok(autoBtn, "Auto toggle button rendered next to Figures");
  assert.equal(autoBtn.getAttribute("aria-pressed"), "false");
  assert.equal(autoBtn.title, "Auto-attach PDF selections & highlights: Off — drag or click Add to chat instead");

  const strip = ctx.root.querySelector(".cstrip")!;
  assert.equal(strip.hidden, true, "live selection/annotation/area chips ignored when Auto is Off");

  // Switching PDFs still acquires the new paper while Auto is Off
  const readerOther: ContextChip = {
    id: "r-kovacs", kind: "reader", label: "Kovacs 2023 · p.1", auto: true, pinned: false,
    ref: { libraryID: 1, itemKey: "KOVACS23", attachmentKey: "PDF00002", pageIndex: 0, pageLabel: "1" },
  };
  ctx.setChips([readerOther, liveSel]);
  await flush();
  assert.equal(ctx.calls.acquire.length, 2, "paper tab switch still acquires new paper when Auto is Off");
  assert.equal(ctx.calls.acquire[1]!.itemKey, "KOVACS23");

  // Restore Bell with live chips and toggle Auto On
  ctx.setChips([readerBell, liveSel, liveAnn, liveArea]);
  await flush();
  autoBtn.click();
  await flush();
  assert.deepEqual(ctx.calls.setSettings, [{ autoAttach: true, t3AutoAttach: true }]);
  assert.equal(autoBtn.getAttribute("aria-pressed"), "true");
  assert.equal(autoBtn.title, "Auto-attach PDF selections & highlights: On");
  assert.equal(strip.hidden, false, "live chips appear immediately when Auto is toggled On");
  assert.match(strip.textContent, /live selected text/);
  assert.match(strip.textContent, /Highlight · p\.4/);
  assert.ok(strip.querySelector(".thumb"), "live area chip appears when Auto is toggled On");

  // Toggle back Off -> live chips hide again
  autoBtn.click();
  await flush();
  assert.deepEqual(ctx.calls.setSettings, [{ autoAttach: true, t3AutoAttach: true }, { autoAttach: false, t3AutoAttach: false }]);
  assert.equal(autoBtn.getAttribute("aria-pressed"), "false");
  assert.equal(strip.hidden, true);
});

test("Stage 2B: Figure cards are draggable and emit application/x-zotero-figure on dragstart", async () => {
  const candidates: FigureCandidate[] = [
    {
      id: "f-p4", label: "Fig 2", caption: "Dose-response curve", pageIndex: 3, pageLabel: "4",
      rect: [0.1, 0.2, 0.8, 0.6], source: "pdfjs", thumbnail: { mime: "image/png", data: TINY_PNG },
    },
  ];
  const ctx = await mountQuiet(makeView(), { listFigures: async () => candidates });
  ctx.root.querySelector(".fig-btn")!.click();
  await flush();

  const card = ctx.root.querySelectorAll(".fig-card").find((el) => el.dataset.figureId === "f-p4")!;
  assert.ok(card);
  assert.equal(card.getAttribute("draggable"), "true");

  const dt = fakeDataTransfer();
  card.dispatchEvent(new FakeEvent("dragstart", { bubbles: true, dataTransfer: dt }));
  assert.equal(dt.effectAllowed, "copy");
  const parsed = JSON.parse(dt.getData("application/x-zotero-figure"));
  assert.deepEqual(parsed, {
    pageIndex: 3,
    pageLabel: "4",
    label: "Fig 2",
    caption: "Dose-response curve",
    rect: [0.1, 0.2, 0.8, 0.6],
  });
});

test("Stage 2B: Composer drag-and-drop and paste accumulate quotes, area crops, figures, text fallback, and images without clobbering", async () => {
  const dropQuote: ContextChip = {
    id: "drop-q1", kind: "annotation", label: "Highlight · p.4", text: "first dropped quote", auto: false, pinned: true,
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4", annotationKey: "ANNQ" },
  };
  const dropArea: ContextChip = {
    id: "drop-a1", kind: "area", label: "Area crop · p.4", auto: false, pinned: true,
    image: { mime: "image/png", data: TINY_PNG },
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4" },
  };
  let hostDropQueue: ContextChip[][] = [[dropQuote, dropArea]];

  const ctx = await mountQuiet(makeView(), {
    dropChips: async () => hostDropQueue.shift() ?? [],
    renderFigure: async (c) => ({
      id: `fig-rendered-${c.pageIndex}`,
      kind: "area",
      label: c.label,
      text: c.caption,
      auto: false,
      pinned: true,
      image: { mime: "image/png", data: TINY_PNG },
      ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: c.pageIndex, pageLabel: c.pageLabel },
    }),
    onCreateElement: (tag, el) => {
      if (tag === "canvas") {
        Object.assign(el, {
          width: 0,
          height: 0,
          getContext: () => ({ drawImage() {} }),
          toDataURL: () => `data:image/png;base64,${TINY_PNG}`,
        });
      }
    },
  });
  ctx.doc.defaultView.createImageBitmap = async () => ({ width: 100, height: 80, close() {} });

  const composer = ctx.root.querySelector(".composer")!;
  const veil = composer.querySelector(".dropveil")!;
  assert.ok(veil, "dropveil present inside composer");
  assert.match(veil.textContent, /Drop to attach/);

  // Nested dragenter / dragleave depth counter
  composer.dispatchEvent(new FakeEvent("dragenter", { bubbles: true }));
  composer.dispatchEvent(new FakeEvent("dragenter", { bubbles: true }));
  assert.equal(composer.classList.contains("composer--drop"), true);
  composer.dispatchEvent(new FakeEvent("dragleave", { bubbles: true }));
  assert.equal(composer.classList.contains("composer--drop"), true, "stays active while nested drag depth > 0");
  composer.dispatchEvent(new FakeEvent("dragleave", { bubbles: true }));
  assert.equal(composer.classList.contains("composer--drop"), false);

  // 1. Drop batch with quote + area crop (single draft save!)
  const draftsBefore = ctx.calls.draft.length;
  composer.dispatchEvent(new FakeEvent("dragenter", { bubbles: true }));
  composer.dispatchEvent(new FakeEvent("drop", { bubbles: true, dataTransfer: fakeDataTransfer() }));
  await flush();
  assert.equal(composer.classList.contains("composer--drop"), false);
  assert.equal(ctx.calls.draft.length, draftsBefore + 1, "batch drop saves draft once");
  assert.deepEqual(ctx.calls.draft.at(-1)!.chips.map((c) => c.id), ["r1", "drop-q1", "drop-a1"]);

  // 2. Drop custom application/x-zotero-figure card (does not call host.dropChips redundantly)
  const dropChipsCallsBefore = ctx.calls.dropChips;
  const figDt = fakeDataTransfer({
    data: {
      "application/x-zotero-figure": JSON.stringify({
        pageIndex: 5, pageLabel: "6", label: "Fig 3", caption: "Ablation", rect: [0.1, 0.1, 0.9, 0.5],
      }),
    },
  });
  composer.dispatchEvent(new FakeEvent("drop", { bubbles: true, dataTransfer: figDt }));
  await flush();
  assert.equal(ctx.calls.renderFigure.length, 1);
  assert.equal(ctx.calls.dropChips, dropChipsCallsBefore, "figure card drop does not call host.dropChips when rendered");
  assert.deepEqual(ctx.calls.draft.at(-1)!.chips.map((c) => c.id), ["r1", "drop-q1", "drop-a1", "fig-rendered-5"]);

  // 3. Drop plain text fallback -> quote chip with current reader page ref
  hostDropQueue = [[]];
  const textDt = fakeDataTransfer({ data: { "text/plain": "  plain dragged excerpt  " } });
  composer.dispatchEvent(new FakeEvent("drop", { bubbles: true, dataTransfer: textDt }));
  await flush();
  const afterText = ctx.calls.draft.at(-1)!.chips.filter((c) => c.kind !== "reader");
  assert.equal(afterText.length, 4);
  const fallbackChip = afterText[3]!;
  assert.match(fallbackChip.id, /^drop:sel:\d+:[a-z0-9]+$/);
  assert.equal(fallbackChip.kind, "selection");
  assert.equal(fallbackChip.text, "plain dragged excerpt");
  assert.equal(fallbackChip.auto, false);
  assert.equal(fallbackChip.pinned, true);
  assert.equal(fallbackChip.ref.pageLabel, "4");

  // 4. Paste image onto input -> prevents default and accumulates image chip
  const input = ctx.root.querySelector(".cin")!;
  const pasteFile = { name: "image.png", type: "image/png" } as File;
  const pasteEvent = new FakeEvent("paste", {
    bubbles: true,
    clipboardData: fakeDataTransfer({ files: [pasteFile] }),
  });
  input.dispatchEvent(pasteEvent);
  await flush();
  assert.equal(pasteEvent.defaultPrevented, true, "pasting image prevents default textarea insert");
  const afterPaste = ctx.calls.draft.at(-1)!.chips.filter((c) => c.kind !== "reader");
  assert.equal(afterPaste.length, 5);
  assert.equal(afterPaste[4]!.kind, "image");
  assert.deepEqual(afterPaste.slice(0, 3).map((c) => c.id), ["drop-q1", "drop-a1", "fig-rendered-5"]);
});

// ───────────────────────────── Stage 2B (0.18.0.10): Source flashing + cross-iframe figure drop ─────────────────────────────

test("0.18.0.10: Go to source on sent quote card passes quote only when annotationKey is absent", async () => {
  const events: ChatEvent[] = [
    {
      t: "user",
      id: "u1",
      text: "Check both quotes",
      chips: [
        {
          id: "q-no-ann",
          kind: "selection",
          label: "Quote · p.4",
          text: "Exact unannotated selection text",
          ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4" },
        },
        {
          id: "q-with-ann",
          kind: "annotation",
          label: "Highlight · p.5",
          text: "Annotated highlight text",
          ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 4, pageLabel: "5", annotationKey: "ANN99" },
        },
      ],
    },
  ];
  const meta = new Map<string, RowMeta>([
    ["u1", { key: "rk-u1", at: "2026-12-20T10:00:00Z", origin: "zotero", anchorIds: [] }],
  ]);

  const ctx = await mountQuiet(makeView({ events, meta }));
  const quoteCards = ctx.root.querySelectorAll(".uquote");
  assert.equal(quoteCards.length, 2);

  // Unannotated selection -> passes quote
  quoteCards[0]!.querySelector(".uquote__toggle")!.click();
  quoteCards[0]!.querySelector(".uquote__go")!.click();
  assert.equal(ctx.calls.open.length, 1);
  assert.deepEqual(ctx.calls.open[0], {
    libraryID: 1,
    itemKey: "BELL24",
    attachmentKey: "PDF00001",
    pageIndex: 3,
    pageLabel: "4",
    quote: "Exact unannotated selection text",
  });

  // Annotated highlight -> omits quote
  quoteCards[1]!.querySelector(".uquote__toggle")!.click();
  quoteCards[1]!.querySelector(".uquote__go")!.click();
  assert.equal(ctx.calls.open.length, 2);
  assert.deepEqual(ctx.calls.open[1], {
    libraryID: 1,
    itemKey: "BELL24",
    attachmentKey: "PDF00001",
    pageIndex: 4,
    pageLabel: "5",
    annotationKey: "ANN99",
  });
  assert.equal("quote" in (ctx.calls.open[1] as ZoteroRef), false);
});

test("0.18.0.10: Go to source on composer quote preview passes quote only when annotationKey is absent", async () => {
  const unannotatedChip: ContextChip = {
    id: "sel-c1",
    kind: "selection",
    label: "Quote · p.4",
    text: "Composer preview quote text",
    auto: false,
    pinned: true,
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4" },
  };
  const annotatedChip: ContextChip = {
    id: "ann-c2",
    kind: "annotation",
    label: "Highlight · p.5",
    text: "Composer annotated text",
    auto: false,
    pinned: true,
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 4, pageLabel: "5", annotationKey: "ANN42" },
  };

  const ctx = await mountQuiet(
    makeView({ draft: { revision: 1, text: "Explain", chips: [unannotatedChip, annotatedChip] } }),
  );
  const chipBtns = ctx.root.querySelectorAll(".cstrip__now .chip__main");
  assert.equal(chipBtns.length, 2);

  // Unannotated quote chip -> passes quote
  chipBtns[0]!.click();
  ctx.root.querySelector(".chip__preview .lnk")!.click();
  assert.equal(ctx.calls.open.length, 1);
  assert.deepEqual(ctx.calls.open[0], {
    libraryID: 1,
    itemKey: "BELL24",
    attachmentKey: "PDF00001",
    pageIndex: 3,
    pageLabel: "4",
    quote: "Composer preview quote text",
  });

  // Annotated highlight chip -> omits quote
  chipBtns[1]!.click();
  ctx.root.querySelector(".chip__preview .lnk")!.click();
  assert.equal(ctx.calls.open.length, 2);
  assert.deepEqual(ctx.calls.open[1], {
    libraryID: 1,
    itemKey: "BELL24",
    attachmentKey: "PDF00001",
    pageIndex: 4,
    pageLabel: "5",
    annotationKey: "ANN42",
  });
  assert.equal("quote" in (ctx.calls.open[1] as ZoteroRef), false);
});

test("0.18.0.10: Go to source in figure Lightbox preserves ref.rect and hasGenuinePdfRef accepts figure rect ref", async () => {
  const figRect: readonly [number, number, number, number] = [0.12, 0.34, 0.56, 0.28];
  const figOnlyRef: ZoteroRef = { libraryID: 1, attachmentKey: "PDF00001", pageIndex: 3, rect: figRect };
  assert.equal(hasGenuinePdfRef(figOnlyRef), true);

  const composerFig: ContextChip = {
    id: "c-fig",
    kind: "area",
    label: "Fig 3B",
    auto: false,
    pinned: true,
    image: { mime: "image/png", data: TINY_PNG },
    ref: { libraryID: 1, attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4", rect: figRect },
  };
  const events: ChatEvent[] = [
    {
      t: "user",
      id: "u1",
      text: "Inspect Fig 3B",
      chips: [
        {
          id: "s-fig",
          kind: "area",
          label: "Fig 3B",
          slot: 0,
          attachmentId: "att-3b",
          ref: { libraryID: 1, attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4", rect: figRect },
        },
      ],
    },
  ];
  const meta = new Map<string, RowMeta>([
    ["u1", { key: "rk-u1", messageId: "msg-u1", at: "2026-12-20T10:00:00Z", origin: "zotero", anchorIds: [] }],
  ]);

  const ctx = await mountQuiet(
    makeView({ events, meta, draft: { revision: 1, text: "", chips: [composerFig] } }),
    { loadAttachment: async () => ({ mime: "image/png", data: TINY_PNG }) },
  );

  // Sent-message figure thumbnail Lightbox preserves rect
  ctx.root.querySelector(".uthumb")!.click();
  ctx.root.querySelector(".t3-lb__go")!.click();
  assert.equal(ctx.calls.open.length, 1);
  assert.deepEqual((ctx.calls.open[0] as ZoteroRef).rect, figRect);

  // Composer figure thumbnail Lightbox preserves rect
  ctx.root.querySelector(".thumb__main")!.click();
  ctx.root.querySelector(".t3-lb__go")!.click();
  assert.equal(ctx.calls.open.length, 2);
  assert.deepEqual((ctx.calls.open[1] as ZoteroRef).rect, figRect);
});

test("0.18.0.10: cross-iframe drop with empty FIGURE_DRAG_MIME and zotero-figure-drag sentinel uses consumeDraggedFigure without bogus quote chip", async () => {
  let pendingDragged: DraggedFigure | null = {
    paperKey: "1:BELL24",
    pageIndex: 4,
    pageLabel: "5",
    label: "Fig 4",
    caption: "Cross-iframe drag caption",
    rect: [0.1, 0.25, 0.6, 0.4],
  };

  const ctx = await mountQuiet(makeView(), {
    consumeDraggedFigure: () => {
      const out = pendingDragged;
      pendingDragged = null;
      return out;
    },
    renderFigure: async (c) => ({
      id: `dragged-${c.label}`,
      kind: "area",
      label: c.label,
      text: c.caption,
      auto: false,
      pinned: true,
      image: { mime: "image/png", data: TINY_PNG },
      ref: {
        libraryID: 1,
        itemKey: "BELL24",
        attachmentKey: "PDF00001",
        pageIndex: c.pageIndex,
        pageLabel: c.pageLabel,
        rect: c.rect,
      },
    }),
  });

  const composer = ctx.root.querySelector(".composer")!;

  // dragenter / dragover must NOT invoke consumeDraggedFigure
  composer.dispatchEvent(new FakeEvent("dragenter", { bubbles: true }));
  composer.dispatchEvent(new FakeEvent("dragover", { bubbles: true, dataTransfer: fakeDataTransfer() }));
  assert.equal(ctx.calls.consumeDraggedFigure, 0, "consumeDraggedFigure must never run on dragenter/dragover");

  // Drop with empty FIGURE_DRAG_MIME + zotero-figure-drag sentinel
  const sentinelDt = fakeDataTransfer({ data: { "text/plain": "zotero-figure-drag" } });
  composer.dispatchEvent(new FakeEvent("drop", { bubbles: true, dataTransfer: sentinelDt }));
  await flush();

  assert.equal(ctx.calls.consumeDraggedFigure, 1);
  assert.equal(ctx.calls.dropChips, 0, "sentinel drop must not fall through to host.dropChips");
  assert.equal(ctx.calls.renderFigure.length, 1);
  assert.deepEqual(ctx.calls.renderFigure[0], {
    pageIndex: 4,
    pageLabel: "5",
    label: "Fig 4",
    caption: "Cross-iframe drag caption",
    rect: [0.1, 0.25, 0.6, 0.4],
  });

  const attached = ctx.calls.draft.at(-1)!.chips.filter((c) => c.kind !== "reader");
  assert.equal(attached.length, 1);
  assert.equal(attached[0]!.id, "dragged-Fig 4");
  assert.ok(!attached.some((c) => c.text === "zotero-figure-drag"), "must not create bogus text quote chip");

  // Verify crop rect was recorded by entering Adjust crop on the attached thumbnail
  ctx.root.querySelector(".thumb__main")!.click();
  ctx.root.querySelector(".t3-lb__crop-btn")!.click();
  await flush();
  const cropBox = ctx.root.querySelector(".t3-lb__crop-box")!;
  assert.equal(cropBox.style.left, "10%");
  assert.equal(cropBox.style.top, "25%");
  assert.equal(cropBox.style.width, "60%");
  assert.equal(cropBox.style.height, "40%");
  ctx.root.querySelector(".t3-lb__x")!.click();

  // Mismatched paperKey guard: does not render figure or create bogus quote chip
  const draftsBeforeMismatch = ctx.calls.draft.length;
  const rendersBeforeMismatch = ctx.calls.renderFigure.length;
  pendingDragged = {
    paperKey: "1:OTHER99",
    pageIndex: 1,
    pageLabel: "2",
    label: "Fig 1",
    rect: [0.2, 0.2, 0.5, 0.5],
  };
  composer.dispatchEvent(new FakeEvent("drop", { bubbles: true, dataTransfer: fakeDataTransfer({ data: { "text/plain": "zotero-figure-drag" } }) }));
  await flush();
  assert.equal(ctx.calls.consumeDraggedFigure, 2);
  assert.equal(ctx.calls.renderFigure.length, rendersBeforeMismatch, "mismatched paper must not call renderFigure");
  assert.equal(ctx.calls.draft.length, draftsBeforeMismatch, "mismatched paper must not attach any chip");

  // Null consumeDraggedFigure with sentinel: never becomes a bogus text quote chip
  composer.dispatchEvent(new FakeEvent("drop", { bubbles: true, dataTransfer: fakeDataTransfer({ data: { "text/plain": "zotero-figure-drag" } }) }));
  await flush();
  assert.equal(ctx.calls.consumeDraggedFigure, 3);
  assert.equal(ctx.calls.draft.length, draftsBeforeMismatch, "sentinel without dragged figure must not create a text quote chip");
});

test("onLiveFigure shows only when Auto is on, stays transient when typing, clears on null, and persists when attached", async () => {
  const ctx = await mountQuiet(makeView(), { t3AutoAttach: false });
  const liveChip: ContextChip = {
    id: "live-fig-2",
    kind: "area",
    label: "Figure 2 · p.4",
    auto: true,
    pinned: false,
    image: { mime: "image/png", data: TINY_PNG },
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4", rect: [0.1, 0.2, 0.5, 0.3] },
  };
  const strip = ctx.root.querySelector(".cstrip")!;

  // Auto Off -> live highlighted figure does not appear in context strip
  ctx.emitLiveFigure({ paperKey: "1:BELL24", chip: liveChip });
  assert.equal(strip.querySelectorAll(".thumb--mini").length, 0);

  // Turn Auto On -> appears immediately
  ctx.root.querySelector(".cauto")!.click();
  await flush();
  assert.equal(strip.querySelectorAll(".thumb--mini").length, 1);

  // Typing saves draft text WITHOUT persisting the transient live figure
  const input = ctx.root.querySelector(".cin")!;
  input.value = "What does this show?";
  input.dispatchEvent(new FakeEvent("input", { bubbles: true }));
  assert.ok(ctx.calls.draft.length > 0);
  assert.ok(!ctx.calls.draft.at(-1)!.chips.some((c) => c.id === "live-fig-2"));

  // Deselecting clears the transient live figure
  ctx.emitLiveFigure(null);
  assert.equal(strip.querySelectorAll(".thumb--mini").length, 0);

  // Re-highlighting and explicitly attaching persists it once with no duplicate
  ctx.emitLiveFigure({ paperKey: "1:BELL24", chip: liveChip });
  assert.equal(strip.querySelectorAll(".thumb--mini").length, 1);
  ctx.emitAttachFigure("1:BELL24", { ...liveChip, auto: false, pinned: true });
  assert.equal(strip.querySelectorAll(".thumb--mini").length, 1);
  assert.equal(ctx.calls.draft.at(-1)!.chips.filter((c) => c.id === "live-fig-2").length, 1);

  // Clearing live figure leaves the explicitly attached chip intact
  ctx.emitLiveFigure(null);
  assert.equal(strip.querySelectorAll(".thumb--mini").length, 1);
});

test("onFigureDragHover toggles composer drop veil independently of native drag depth", async () => {
  const ctx = await mountQuiet(makeView());
  const composer = ctx.root.querySelector(".composer")!;
  assert.equal(composer.classList.contains("composer--drop"), false);
  ctx.emitDragHover(true);
  assert.equal(composer.classList.contains("composer--drop"), true);
  composer.dispatchEvent(new FakeEvent("dragleave", { bubbles: true }));
  assert.equal(composer.classList.contains("composer--drop"), true, "dragleave must not hide active pointer-drag hover");
  ctx.emitDragHover(false);
  assert.equal(composer.classList.contains("composer--drop"), false);
});

test("0.18.0.14: Edit & Delete hover buttons, inline confirm with laterTurns/Escape, and visibility toggle", async () => {
  const events: ChatEvent[] = [
    { t: "user", id: "u1", text: "Old question", chips: [] },
    { t: "turn_start", turn: "a1" },
    { t: "text", turn: "a1", delta: "Answer" },
    { t: "turn_end", turn: "a1", stop: "end_turn" },
  ];
  const makeMeta = (rewind?: { laterTurns: number }) =>
    new Map<string, RowMeta>([
      ["u1", { key: "rk-u1", messageId: "u1", at: "2026-12-20T10:00:00Z", origin: "zotero", anchorIds: [], ...(rewind ? { rewind } : {}) }],
      ["a1", { key: "rk-a1", at: "2026-12-20T10:00:05Z", origin: "zotero", anchorIds: [] }],
    ]);
  const figRect: readonly [number, number, number, number] = [0.15, 0.2, 0.5, 0.35];
  const restoredChip: ContextChip = {
    id: "restored-fig",
    kind: "area",
    label: "Fig 1 · p.2",
    auto: false,
    pinned: true,
    image: { mime: "image/png", data: TINY_PNG },
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 1, pageLabel: "2", rect: figRect },
  };
  let ctx!: Awaited<ReturnType<typeof mountQuiet>>;
  ctx = await mountQuiet(
    makeView({ events, meta: makeMeta({ laterTurns: 2 }), draft: { revision: 1, text: "existing draft", chips: [] } }),
    {
      renderFigure: async (c) => ({
        id: "recrop", kind: "area", label: c.label, auto: false, pinned: true,
        image: { mime: "image/png", data: TINY_PNG },
        ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: c.pageIndex, pageLabel: c.pageLabel, rect: c.rect },
      }),
      rewind: async (messageId, mode) => {
        if (mode === "edit") {
          const next = makeView({
            events: [],
            meta: new Map(),
            draft: { revision: 2, text: "Old question", chips: [restoredChip] },
          });
          ctx.push(next);
          return { text: "Old question", chips: [restoredChip] };
        }
        return undefined;
      },
    },
  );

  // Hover action buttons appear when meta.rewind is present
  const editBtn = ctx.root.querySelector(".ubub__edit-btn")!;
  const delBtn = ctx.root.querySelector(".ubub__del-btn")!;
  assert.ok(editBtn);
  assert.ok(delBtn);

  // Open Edit confirm -> shows laterTurns AND draft replacement note
  editBtn.click();
  const confirm = ctx.root.querySelector(".ubub__confirm")!;
  assert.equal(confirm.hidden, false);
  assert.match(confirm.textContent, /2 later turns/);
  assert.match(confirm.textContent, /Replaces your current draft/);
  // Escape cancels and returns focus to Edit button
  confirm.dispatchEvent(new FakeEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(confirm.hidden, true);
  assert.equal(ctx.doc.activeElement, editBtn);

  // Open Delete confirm -> Cancel closes it
  delBtn.click();
  assert.match(confirm.textContent, /Delete this message, its reply, and 2 later turns\?/);
  confirm.querySelectorAll("button").find((b) => b.textContent === "Cancel")!.click();
  assert.equal(confirm.hidden, true);

  // When meta.rewind disappears (e.g. working), buttons disappear cleanly
  ctx.push(makeView({ events, meta: makeMeta(undefined), sync: "working", draft: { revision: 1, text: "existing draft", chips: [] } }));
  assert.equal(ctx.root.querySelector(".ubub__edit-btn"), null);
  assert.equal(ctx.root.querySelector(".ubub__del-btn"), null);

  // Restore meta.rewind, confirm Edit -> restores text, thumbnail, crop rect, and focuses composer
  ctx.push(makeView({ events, meta: makeMeta({ laterTurns: 2 }), draft: { revision: 1, text: "existing draft", chips: [] } }));
  ctx.root.querySelector(".ubub__edit-btn")!.click();
  ctx.root.querySelector(".ubub__confirm")!.querySelectorAll("button").find((b) => b.textContent === "Edit")!.click();
  await flush();
  assert.deepEqual(ctx.calls.rewind, [{ messageId: "u1", mode: "edit" }]);
  const input = ctx.root.querySelector(".cin")!;
  assert.equal(input.value, "Old question");
  assert.equal(ctx.doc.activeElement, input);
  assert.equal(ctx.root.querySelectorAll(".thumb--mini").length, 1);

  // Verify chipCropRects was seeded from restored chip.ref.rect
  ctx.root.querySelector(".thumb__main")!.click();
  ctx.root.querySelector(".t3-lb__crop-btn")!.click();
  await flush();
  const cropBox = ctx.root.querySelector(".t3-lb__crop-box")!;
  assert.equal(cropBox.style.left, "15%");
  assert.equal(cropBox.style.top, "20%");
  assert.equal(cropBox.style.width, "50%");
  assert.equal(cropBox.style.height, "35%");
});

test("0.18.0.14: Delete confirmation calls rewind(id, 'delete') without altering composer draft", async () => {
  const events: ChatEvent[] = [{ t: "user", id: "u1", text: "Bye", chips: [] }];
  const meta = new Map<string, RowMeta>([
    ["u1", { key: "rk-u1", messageId: "u1", at: "2026-12-20T10:00:00Z", origin: "zotero", anchorIds: [], rewind: { laterTurns: 0 } }],
  ]);
  const ctx = await mountQuiet(
    makeView({ events, meta, draft: { revision: 1, text: "keep me", chips: [] } }),
    { rewind: async () => undefined },
  );
  ctx.root.querySelector(".ubub__del-btn")!.click();
  const confirm = ctx.root.querySelector(".ubub__confirm")!;
  assert.match(confirm.textContent, /Delete this message and its reply\?/);
  confirm.querySelector(".ubub__confirm-del")!.click();
  await flush();
  assert.deepEqual(ctx.calls.rewind, [{ messageId: "u1", mode: "delete" }]);
  assert.equal(ctx.root.querySelector(".cin")!.value, "keep me");
});

test("Stage 3: typing saves only explicit attachments in the T3 draft, so Auto off leaves no live selection behind", async () => {
  const reader: ContextChip = {
    id: "r-bell", kind: "reader", label: "Bell 2024 · p.4", auto: true, pinned: false,
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4" },
  };
  const liveSel: ContextChip = {
    id: "sel-live", kind: "selection", label: "Selection", text: "live selected text", auto: true, pinned: false,
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4" },
  };
  const ctx = await mountQuiet(makeView(), { chips: [reader, liveSel], t3AutoAttach: true });
  const strip = ctx.root.querySelector(".cstrip")!;
  assert.match(strip.textContent, /live selected text/, "Auto on: the live selection is shown");
  const input = ctx.root.querySelector(".cin")!;
  input.value = "What does this mean?";
  input.dispatchEvent(new FakeEvent("input", { bubbles: true }));
  const saved = ctx.calls.draft.at(-1)!;
  assert.equal(saved.text, "What does this mean?");
  assert.deepEqual(saved.chips.map((c) => c.id), ["r-bell"], "the live selection is not written into the draft");

  ctx.root.querySelector(".cauto")!.click();
  await flush();
  assert.doesNotMatch(strip.textContent, /live selected text/, "Auto off: the live selection is gone, nothing stranded");
  input.value = "What does this mean? And why?";
  input.dispatchEvent(new FakeEvent("input", { bubbles: true }));
  assert.ok(!ctx.calls.draft.at(-1)!.chips.some((c) => c.id === "sel-live"));
});
