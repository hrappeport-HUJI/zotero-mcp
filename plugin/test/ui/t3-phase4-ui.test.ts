// Phase 4 UI unit tests: Margin Lens, Bidirectional Navigation, Correction Pairing, Orphan Recovery & Agent Marks.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { ChatEvent, ContextChip, PanelHost, ZoteroRef } from "../../src/types.ts";
import type {
  AgentMark,
  Anchor,
  Answer,
  Correction,
  Draft,
  Intent,
  MarkResult,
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
import { AgentMarksPopover, D1_HONEST_NOTE, formatMarkResult } from "../../src/ui/agent-marks.ts";
import { anchorLensRowKeys, computeAnchorStats, selectedAnnotationKeyFromChips } from "../../src/ui/margin-lens.ts";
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
  setProperty(k: string, v: string) { this.map.set(k, v); }
  getPropertyValue(k: string) { return this.map.get(k) ?? ""; }
  get height() { return this.map.get("height") ?? ""; }
  set height(v: string) { this.map.set("height", v); }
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
  detail: unknown;
  key = "";
  code = "";
  altKey = false;
  ctrlKey = false;
  metaKey = false;
  shiftKey = false;
  isComposing = false;
  keyCode = 0;
  deltaY = 0;
  private path: FakeNode[] = [];
  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type;
    this.bubbles = !!init.bubbles;
    this.composed = !!init.composed;
    this.detail = init.detail;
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
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }
  get children(): FakeEl[] { return this.childNodes.filter((n): n is FakeEl => n instanceof FakeEl); }
  get textContent(): string { return this.childNodes.map((n) => n.textContent).join(""); }
  set textContent(v: string) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    if (v) this.appendChild(this.ownerDocument.createTextNode(v));
  }
  appendChild(node: FakeNode): FakeNode {
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }
  append(...nodes: (FakeNode | string)[]) {
    for (const n of nodes) this.appendChild(typeof n === "string" ? this.ownerDocument.createTextNode(n) : n);
  }
  insertBefore(node: FakeNode, ref: FakeNode | null): FakeNode {
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    if (!ref) this.childNodes.push(node);
    else {
      const i = this.childNodes.indexOf(ref);
      if (i < 0) this.childNodes.push(node);
      else this.childNodes.splice(i, 0, node);
    }
    return node;
  }
  removeChild(node: FakeNode): FakeNode {
    const i = this.childNodes.indexOf(node);
    if (i >= 0) {
      this.childNodes.splice(i, 1);
      node.parentNode = null;
    }
    return node;
  }
  replaceChildren(...nodes: (FakeNode | string)[]) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  remove() { this.parentNode?.removeChild(this); }
  replaceWith(next: FakeNode) {
    if (!this.parentNode) return;
    this.parentNode.insertBefore(next, this);
    this.remove();
  }
  contains(target: unknown): boolean {
    if (target === this) return true;
    return this.childNodes.some((c) => c instanceof FakeEl ? c.contains(target) : c === target);
  }
}

class FakeText extends FakeNode {
  private _text: string;
  constructor(text: string, doc: FakeDocument) {
    super(3, doc);
    this._text = text;
  }
  override get textContent() { return this._text; }
  override set textContent(v: string) { this._text = v; }
}

function camelToKebab(s: string): string {
  return s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

class FakeEl extends FakeNode {
  tagName: string;
  attrs = new Map<string, string>();
  classList: FakeClassList;
  style = new FakeStyle();
  dataset: Record<string, string>;
  value = "";
  hidden = false;
  disabled = false;
  scrollTop = 0;
  clientHeight = 300;
  clientWidth = 380;
  offsetWidth = 312;
  scrolledIntoView = 0;
  private listeners = new Map<string, ((e: FakeEvent) => void)[]>();

  constructor(tag: string, doc: FakeDocument) {
    super(1, doc);
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList(this);
    const dataBacking: Record<string, string> = {};
    this.dataset = new Proxy(dataBacking, {
      set: (target, prop: string, val: string) => {
        target[prop] = val;
        this.attrs.set(`data-${camelToKebab(prop)}`, String(val));
        return true;
      },
      deleteProperty: (target, prop: string) => {
        delete target[prop];
        this.attrs.delete(`data-${camelToKebab(prop)}`);
        return true;
      },
    });
  }
  get scrollHeight(): number { return this.children.length * 100; }
  get className() { return this.attrs.get("class") ?? ""; }
  set className(v: string) {
    this.attrs.set("class", v);
    this.classList.syncFromAttr(v);
  }
  get title() { return this.attrs.get("title") ?? ""; }
  set title(v: string) { this.attrs.set("title", v); }
  get placeholder() { return this.attrs.get("placeholder") ?? ""; }
  set placeholder(v: string) { this.attrs.set("placeholder", v); }

  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
    if (k === "class") this.classList.syncFromAttr(v);
    if (k === "hidden") this.hidden = true;
    if (k === "disabled") this.disabled = true;
    if (k === "value") this.value = v;
  }
  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
  removeAttribute(k: string) {
    this.attrs.delete(k);
    if (k === "hidden") this.hidden = false;
    if (k === "disabled") this.disabled = false;
  }
  addEventListener(type: string, fn: (e: FakeEvent) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (e: FakeEvent) => void) {
    const list = this.listeners.get(type);
    if (!list) return;
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  dispatchEvent(ev: FakeEvent): boolean {
    const path: FakeNode[] = [];
    let cur: FakeNode | null = this;
    while (cur) { path.push(cur); cur = cur.parentNode; }
    ev.target = this;
    ev._setPath(path);
    for (const node of path) {
      if (node instanceof FakeEl) {
        ev.currentTarget = node;
        for (const fn of [...(node.listeners.get(ev.type) ?? [])]) fn(ev);
        if (ev.stopped) break;
      }
    }
    return !ev.defaultPrevented;
  }
  click() {
    if (this.disabled) return;
    this.dispatchEvent(new FakeEvent("click", { bubbles: true }));
  }
  get isConnected(): boolean {
    let cur: FakeNode | null = this;
    while (cur.parentNode) cur = cur.parentNode;
    return cur === this.ownerDocument.root || cur === this.ownerDocument.body;
  }
  focus() {
    if (!this.isConnected) return;
    this.ownerDocument.activeElement = this;
  }
  scrollIntoView() { this.scrolledIntoView++; }
  scrollTo(opts: { top?: number }) { if (opts.top !== undefined) this.scrollTop = opts.top; }
  getBoundingClientRect() {
    return { top: 200, left: 0, width: this.clientWidth, height: this.clientHeight, right: this.clientWidth, bottom: 500 };
  }
  getRootNode() { return this.ownerDocument.root; }
  closest(sel: string): FakeEl | null {
    let cur: FakeNode | null = this;
    while (cur) {
      if (cur instanceof FakeEl && matches(cur, sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelector(sel: string): FakeEl | null { return this.querySelectorAll(sel)[0] ?? null; }
  querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (n: FakeNode) => {
      for (const c of n.childNodes) {
        if (c instanceof FakeEl) {
          if (matches(c, sel)) out.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }
}

function matchesSingle(el: FakeEl, sel: string): boolean {
  const s = sel.trim();
  if (!s) return false;
  let rest = s;
  const tagMatch = /^[a-zA-Z0-9-]+/.exec(rest);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  const attrMatches = [...rest.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
  for (const m of attrMatches) {
    const key = m[1]!;
    const val = m[2];
    if (val === undefined) {
      if (!el.attrs.has(key) && !(key === "hidden" && el.hidden) && !(key === "disabled" && el.disabled)) return false;
    } else if (el.attrs.get(key) !== val) {
      return false;
    }
  }
  rest = rest.replace(/\[[^\]]+\]/g, "");
  const notMatches = [...rest.matchAll(/:not\(([^)]+)\)/g)];
  for (const m of notMatches) {
    if (matchesSingle(el, m[1]!)) return false;
  }
  rest = rest.replace(/:not\([^)]+\)/g, "");
  const clsMatches = [...rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)];
  for (const m of clsMatches) {
    if (!el.classList.contains(m[1]!)) return false;
  }
  return true;
}

function matches(el: FakeEl, selector: string): boolean {
  return selector.split(",").some((part) => matchesSingle(el, part));
}

class FakeDocument {
  defaultView: unknown;
  activeElement: FakeEl | null = null;
  root: FakeShadowRoot | null = null;
  body: FakeEl;
  private docListeners = new Map<string, ((e: FakeEvent) => void)[]>();
  constructor() {
    this.body = new FakeEl("body", this);
    const timers = new Map<number, ReturnType<typeof setTimeout>>();
    let tid = 0;
    this.defaultView = {
      CustomEvent: FakeEvent,
      navigator: { platform: "MacIntel", clipboard: { writeText: async () => {} } },
      matchMedia: () => ({ matches: false }),
      setTimeout: (fn: () => void, ms: number) => {
        const id = ++tid;
        const h = setTimeout(fn, ms);
        h.unref?.();
        timers.set(id, h);
        return id;
      },
      clearTimeout: (id: number) => {
        const t = timers.get(id);
        if (t) { clearTimeout(t); timers.delete(id); }
      },
      setInterval: (fn: () => void, ms: number) => {
        const id = ++tid;
        const h = setInterval(fn, ms);
        h.unref?.();
        timers.set(id, h as unknown as ReturnType<typeof setTimeout>);
        return id;
      },
      clearInterval: (id: number) => {
        const t = timers.get(id);
        if (t) { clearInterval(t as unknown as ReturnType<typeof setInterval>); timers.delete(id); }
      },
      requestAnimationFrame: (fn: () => void) => { const h = setTimeout(fn, 0); h.unref?.(); return 1; },
    };
  }
  createElementNS(_ns: string, tag: string) { return new FakeEl(tag, this); }
  createElement(tag: string) { return new FakeEl(tag, this); }
  createTextNode(t: string) { return new FakeText(t, this); }
  addEventListener(type: string, fn: (e: FakeEvent) => void) {
    const list = this.docListeners.get(type) ?? [];
    list.push(fn);
    this.docListeners.set(type, list);
  }
  removeEventListener(type: string, fn: (e: FakeEvent) => void) {
    const list = this.docListeners.get(type);
    if (!list) return;
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
}

class FakeShadowRoot extends FakeNode {
  host: FakeEl;
  constructor(doc: FakeDocument) {
    super(11, doc);
    this.host = new FakeEl("div", doc);
    doc.root = this;
  }
  get activeElement() { return this.ownerDocument.activeElement; }
  querySelector(sel: string) { return this.host.querySelector.call(this as unknown as FakeEl, sel); }
  querySelectorAll(sel: string) { return this.host.querySelectorAll.call(this as unknown as FakeEl, sel); }
}

// ───────────────────────────── Fixtures & Harness ─────────────────────────────

const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const PROVIDERS: readonly ProviderChoice[] = [
  {
    instanceId: "inst-codex",
    driver: "codex",
    label: "Codex (T3)",
    available: true,
    models: [{ slug: "gpt-6.3-astra", name: "Astra", isDefault: true }],
  },
  {
    instanceId: "inst-claude",
    driver: "claudeAgent",
    label: "Claude",
    available: true,
    models: [{ slug: "claude-opus-5.5", name: "Opus 5.5", isDefault: true }],
  },
];

function makeBaseView(overrides: Partial<ReadingView> = {}): ReadingView {
  return {
    paperKey: "1:BELL24",
    paperTitle: "Bell et al. 2024 — Normalization",
    threadId: "t-bell",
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
    agentFilter: "unsupported",
    ...overrides,
  };
}

interface Calls {
  open: (string | ZoteroRef)[];
  openPaper: PaperKey[];
  send: Intent[];
  relink: { anchorId: string; annotationKey: string | null }[];
  correct: { edge: { originalKey: RowKey; revisionKey: RowKey }; on: boolean }[];
  marks: { action: "accept" | "dismiss" | "undo" | "flash"; ids: readonly string[] }[];
  agentFilter: boolean[];
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 10));
}

async function mountPhase4(
  viewsByPaper: Record<PaperKey, ReadingView>,
  initialPaper: PaperKey,
  opts: {
    chips?: ContextChip[];
    markResult?: (action: "accept" | "dismiss" | "undo" | "flash", ids: readonly string[]) => MarkResult;
  } = {},
) {
  const doc = new FakeDocument();
  const root = new FakeShadowRoot(doc);
  let chips: ContextChip[] = opts.chips ?? [
    {
      id: "reader-1",
      kind: "reader",
      label: "Bell et al. 2024 · p.6",
      auto: true,
      pinned: false,
      ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 5, pageLabel: "6" },
    },
  ];
  const ctxListeners = new Set<() => void>();
  const revealListeners = new Set<(r: { paperKey: PaperKey; anchorId: string }) => void>();
  const watchers = new Map<PaperKey, Set<(v: ReadingView) => void>>();
  const currentViews = { ...viewsByPaper };
  const calls: Calls = {
    open: [],
    openPaper: [],
    send: [],
    relink: [],
    correct: [],
    marks: [],
    agentFilter: [],
  };

  function makeHandle(paperKey: PaperKey): PaperHandle {
    return {
      paperKey,
      watch(cb) {
        let s = watchers.get(paperKey);
        if (!s) { s = new Set(); watchers.set(paperKey, s); }
        s.add(cb);
        cb(currentViews[paperKey]!);
        return () => s?.delete(cb);
      },
      draft(_next: Draft) {},
      async compose(intent: Intent) { return { text: intent.text, chips: [] }; },
      async send(intent: Intent) {
        calls.send.push(intent);
        return { messageId: `m-${calls.send.length}`, threadId: currentViews[paperKey]!.threadId ?? "t-new" };
      },
      async retryDelivery() {},
      async abandon() {},
      async select(_t: Target) {},
      async interrupt() {},
      async respond(_r: string, _a: Answer) {},
      async earlier() {},
      async reconnect() {},
      async openT3() {},
      async reattach() {},
      async dismissHandoff() {},
      async relink(anchorId, annotationKey) { calls.relink.push({ anchorId, annotationKey }); },
      async correct(edge, on) { calls.correct.push({ edge, on }); },
      async marks(action, ids) {
        calls.marks.push({ action, ids });
        return opts.markResult ? opts.markResult(action, ids) : { done: [...ids], skipped: [] };
      },
      async agentFilter(on) { calls.agentFilter.push(on); },
      release() {},
    };
  }

  const port: ReadingPort = {
    async acquire(origin) {
      const pk = `${origin.libraryID}:${origin.itemKey}` as PaperKey;
      return makeHandle(pk);
    },
    background() { return () => {}; },
    async openPaper(paperKey) {
      calls.openPaper.push(paperKey);
      const itemKey = paperKey.split(":")[1]!;
      const libID = Number(paperKey.split(":")[0]!);
      chips = [
        {
          id: `reader-${itemKey}`,
          kind: "reader",
          label: itemKey,
          auto: true,
          pinned: false,
          ref: { libraryID: libID, itemKey, attachmentKey: `PDF-${itemKey}`, pageIndex: 0, pageLabel: "1" },
        },
      ];
      for (const fn of ctxListeners) fn();
    },
    onReveal(cb) {
      revealListeners.add(cb);
      return () => revealListeners.delete(cb);
    },
  };

  const settings = withDefaults({ uiLanguage: "en" });
  const host = {
    currentContext: () => chips,
    onContextChange: (cb: () => void) => { ctxListeners.add(cb); return () => ctxListeners.delete(cb); },
    search: async () => [],
    open: async (target: string | ZoteroRef) => { calls.open.push(target); },
    saveFile: async () => null,
    saveNote: async () => ({ noteKey: "NOTE1", itemKey: "BELL24", uri: "zotero://note/1" }),
    theme: () => "light" as const,
    onThemeChange: () => () => {},
    getSettings: () => settings,
    onSettingsChange: () => () => {},
    locale: () => "en-US",
    paperTitle: () => null,
    t3: port,
  } as unknown as PanelHost;

  const mounted = mountReading(root as unknown as ShadowRoot, host, port);
  cleanups.push(() => mounted.dispose());
  await flush();

  return {
    root,
    doc,
    calls,
    setChips(next: ContextChip[]) {
      chips = next;
      for (const fn of ctxListeners) fn();
    },
    emitView(paperKey: PaperKey, next: ReadingView) {
      currentViews[paperKey] = next;
      for (const fn of watchers.get(paperKey) ?? []) fn(next);
    },
    reveal(paperKey: PaperKey, anchorId: string) {
      for (const fn of revealListeners) fn({ paperKey, anchorId });
    },
    initialPaper,
  };
}

function fig3BFixture(overrides: Partial<ReadingView> = {}) {
  const rkU1: RowKey = '["env","t-bell","t-bell","u1"]';
  const rkA1: RowKey = '["env","t-bell","t-bell","a1"]';
  const rkUOther: RowKey = '["env","t-bell","t-bell","u-other"]';
  const rkAOther: RowKey = '["env","t-bell","t-bell","a-other"]';
  const rkA2: RowKey = '["env","t-bell","t-bell","a2"]';

  const anchor: Anchor = {
    id: "anc-fig3b",
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 5, pageLabel: "6", annotationKey: "ANNFIG3B" },
    kind: "area",
    label: "Fig 3B · p.6",
    color: "#ffd400",
    readerComment: "Check if baseline shift is real",
    image: { mime: "image/png", data: TINY_PNG },
    rowKeys: [rkU1, rkA1],
    state: "linked",
  };

  const events: ChatEvent[] = [
    { t: "user", id: "u1", text: "Does normalization explain Fig 3B?", chips: [] },
    { t: "turn_start", turn: "t1" },
    { t: "text", turn: "t1", delta: "Yes, median scaling explains most of the shift [Methods p.4](zotero://open-pdf/library/items/PDF00001?page=4&annotation=ANNORPH1)." },
    { t: "turn_end", turn: "t1", stop: "end_turn" },
    { t: "user", id: "u-other", text: "Summarize the introduction.", chips: [] },
    { t: "turn_start", turn: "t-other" },
    { t: "text", turn: "t-other", delta: "The introduction surveys baseline drift across labs." },
    { t: "turn_end", turn: "t-other", stop: "end_turn" },
    { t: "turn_start", turn: "t2" },
    { t: "text", turn: "t2", delta: "Correction: Table S2 actually uses raw counts, not log-normalized values." },
    { t: "turn_end", turn: "t2", stop: "end_turn" },
  ];

  const meta = new Map<string, RowMeta>([
    ["u1", { key: rkU1, at: "2026-12-19T10:00:00Z", origin: "zotero", anchorIds: ["anc-fig3b"] }],
    ["t1", {
      key: rkA1,
      at: "2026-12-19T10:01:00Z",
      origin: "zotero",
      attribution: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", effort: "medium", basis: "reported" },
      anchorIds: ["anc-fig3b"],
      revisedBy: [rkA2],
    }],
    ["u-other", { key: rkUOther, at: "2026-12-19T10:05:00Z", origin: "zotero", anchorIds: [] }],
    ["t-other", {
      key: rkAOther,
      at: "2026-12-19T10:06:00Z",
      origin: "zotero",
      attribution: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", basis: "reported" },
      anchorIds: [],
    }],
    ["t2", {
      key: rkA2,
      at: "2026-12-19T10:21:00Z",
      origin: "elsewhere",
      attribution: { instanceId: "inst-claude", driver: "claudeAgent", model: "claude-opus-5.5", effort: "high", basis: "reported" },
      anchorIds: ["anc-fig3b"],
      revises: rkA1,
    }],
  ]);

  const corrections: Correction[] = [
    { originalKey: rkA1, revisionKey: rkA2, anchorId: "anc-fig3b", by: "reference" },
  ];

  return {
    rkU1, rkA1, rkUOther, rkAOther, rkA2, anchor,
    view: makeBaseView({ events, meta, anchors: [anchor], corrections, ...overrides }),
  };
}

// ───────────────────────────── Tests ─────────────────────────────


test("D1 wording audit: zero 'Hide agent marks' or Auto-follow anywhere in header popover or inline cards", async () => {
  const rk = '["env","t-bell","t-bell","t1"]';
  const marks: AgentMark[] = [
    {
      id: "m1", batchId: "b1", rowKey: rk, kind: "highlight",
      ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4" },
      quote: "All values were log2-normalized",
      comment: "Normalization step",
      by: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", basis: "reported" },
      state: "proposed",
    },
    {
      id: "m2", batchId: "b0", rowKey: "rk0", kind: "area",
      ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 5, pageLabel: "6", annotationKey: "ANN2" },
      comment: "Fig 3B box",
      by: { instanceId: "inst-claude", driver: "claudeAgent", model: "claude-opus-5.5", basis: "reported" },
      state: "written",
    },
  ];
  const events: ChatEvent[] = [
    { t: "turn_start", turn: "t1" },
    { t: "text", turn: "t1", delta: "See normalization." },
    { t: "turn_end", turn: "t1", stop: "end_turn" },
  ];
  const meta = new Map<string, RowMeta>([
    ["t1", { key: rk, at: "2026-12-19T10:00:00Z", origin: "zotero", anchorIds: [] }],
  ]);

  for (const agentFilter of ["unsupported", "off", "on"] as const) {
    const view = makeBaseView({ marks, events, meta, agentFilter });
    const ctx = await mountPhase4({ "1:BELL24": view }, "1:BELL24");
    ctx.root.querySelector(".hd__more")!.click();
    ctx.root.querySelector(".hd__menu-marks")!.click();
    const allText = ctx.root.textContent.toLowerCase();
    assert.ok(!allText.includes("hide agent marks"), `Found forbidden 'hide agent marks' for agentFilter=${agentFilter}`);
    assert.ok(!allText.includes("auto-follow"), "Found forbidden Auto-follow control");
    assert.ok(ctx.root.textContent.includes(D1_HONEST_NOTE), "D1 honest note shown in Agent marks popover");
    assert.ok(!ctx.root.querySelector(".amarks-pop")?.textContent.includes("Hide"));
  }
});

test("legacy ScopeBar, MarkHint, OrphanCard, AgentMarksBar, and manual correction pairing are completely removed", async () => {
  const { view, anchor } = fig3BFixture();
  const ctx = await mountPhase4({ "1:BELL24": view }, "1:BELL24", {
    chips: [
      { id: "r", kind: "reader", label: "Bell 2024 · p.6", auto: true, pinned: false, ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001" } },
      { id: "a", kind: "annotation", label: "Fig 3B", auto: true, pinned: false, ref: anchor.ref },
    ],
  });
  assert.equal(ctx.root.querySelector(".scope"), null);
  assert.equal(ctx.root.querySelector(".mark-hint"), null);
  assert.equal(ctx.root.querySelector(".mark-header"), null);
  assert.equal(ctx.root.querySelector(".orphan-card"), null);
  assert.equal(ctx.root.querySelector(".amarks"), null);
  assert.equal(ctx.root.querySelector(".filter-bar")!.hidden, true, "nothing shown above feed when not filtering");
  assert.equal(ctx.root.querySelectorAll(".corr-link-btn").length, 0);
  assert.equal(ctx.root.querySelectorAll(".corr-tag").length, 0);
  assert.equal(ctx.root.querySelectorAll(".corr-pair").length, 0);
});

test("AgentMarksPopover handles flash/accept/dismiss/Add all/undo/Undo batch, partial skip copy, writing/conflict, and Agent marks only toggle", async () => {
  const marks: AgentMark[] = [
    {
      id: "p1", batchId: "b1", rowKey: "rk1", kind: "highlight",
      ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4" },
      quote: "First quote",
      by: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", basis: "reported" },
      state: "proposed",
    },
    {
      id: "p2", batchId: "b1", rowKey: "rk1", kind: "note",
      ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 4, pageLabel: "5" },
      comment: "Check Table 1",
      by: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", basis: "reported" },
      state: "proposed",
    },
    {
      id: "w1", batchId: "b0", rowKey: "rk0", kind: "highlight",
      ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 1, pageLabel: "2", annotationKey: "ANNW1" },
      quote: "Written mark 1",
      by: { instanceId: "inst-claude", driver: "claudeAgent", model: "claude-opus-5.5", basis: "reported" },
      state: "written",
    },
    {
      id: "w2", batchId: "b0", rowKey: "rk0", kind: "highlight",
      ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 1, pageLabel: "2", annotationKey: "ANNW2" },
      quote: "Written mark 2",
      by: { instanceId: "inst-claude", driver: "claudeAgent", model: "claude-opus-5.5", basis: "reported" },
      state: "written",
    },
  ];
  const ctx = await mountPhase4(
    { "1:BELL24": makeBaseView({ marks, agentFilter: "off" }) },
    "1:BELL24",
    {
      markResult: (action, ids) =>
        action === "undo"
          ? { done: [ids[0]!], skipped: [{ id: ids[1] ?? "x", reason: "edited" }] }
          : { done: [...ids], skipped: [] },
    },
  );
  ctx.root.querySelector(".hd__more")!.click();
  ctx.root.querySelector(".hd__menu-marks")!.click();

  const pop = ctx.root.querySelector(".amarks-pop")!;
  assert.equal(pop.hidden, false);

  // Agent marks only filter toggle
  const filterBtn = pop.querySelector(".amarks__filter")!;
  assert.equal(filterBtn.textContent, "Agent marks only");
  filterBtn.click();
  assert.deepEqual(ctx.calls.agentFilter, [true]);

  // Show, Add, Dismiss
  const p1Row = pop.querySelector('[data-mark-id="p1"]')!;
  p1Row.querySelectorAll("button").find((b) => b.textContent === "Show")!.click();
  p1Row.querySelectorAll("button").find((b) => b.textContent === "Add")!.click();
  p1Row.querySelectorAll("button").find((b) => b.textContent === "Dismiss")!.click();
  await flush();
  assert.equal(ctx.calls.marks[0]!.action, "flash");
  assert.equal(ctx.calls.marks[1]!.action, "accept");
  assert.equal(ctx.calls.marks[2]!.action, "dismiss");

  // Add all & Undo batch
  pop.querySelector(".amarks__add-all")!.click();
  await flush();
  pop.querySelector(".amarks__undo-batch")!.click();
  await flush();
  assert.match(pop.querySelector(".amarks__result")!.textContent, /Undid 1 · kept 1 you edited/);

  assert.equal(
    formatMarkResult("accept", { done: ["a"], skipped: [{ id: "b", reason: "missing" }] }),
    "Added 1 mark · skipped 1 missing from PDF",
  );
});

test("port.onReveal switches paper via openPaper and opens slim FilterBar", async () => {
  const bell = fig3BFixture();
  const kovacsAnchor: Anchor = {
    id: "anc-kov-1",
    ref: { libraryID: 1, itemKey: "KOVACS23", attachmentKey: "PDF-KOVACS23", pageIndex: 2, pageLabel: "3", annotationKey: "ANNK1" },
    kind: "highlight",
    label: "Eq 2 · p.3",
    quote: "Drift scales linearly with window size.",
    rowKeys: ['["env","t-kov","t-kov","uk1"]'],
    state: "linked",
  };
  const kovacsView = makeBaseView({
    paperKey: "1:KOVACS23",
    paperTitle: "Kovacs et al. 2023 — Drift",
    threadId: "t-kov",
    anchors: [kovacsAnchor],
    events: [{ t: "user", id: "uk1", text: "Explain Eq 2", chips: [] }],
    meta: new Map([["uk1", { key: '["env","t-kov","t-kov","uk1"]', at: "2026-12-19T12:00:00Z", origin: "zotero", anchorIds: ["anc-kov-1"] }]]),
  });

  const ctx = await mountPhase4(
    { "1:BELL24": bell.view, "1:KOVACS23": kovacsView },
    "1:BELL24",
  );

  ctx.reveal("1:KOVACS23", "anc-kov-1");
  await flush();

  assert.deepEqual(ctx.calls.openPaper, ["1:KOVACS23"]);
  const filterBar = ctx.root.querySelector(".filter-bar")!;
  assert.equal(filterBar.hidden, false);
  assert.equal(ctx.doc.activeElement, filterBar);
  assert.match(filterBar.textContent, /Filtering: Eq 2 · p\.3 \(1 turn\)/);
  assert.equal(ctx.root.querySelector(".feedwrap")?.getAttribute("data-lens"), "mark");

  // Jump to PDF & Show all
  filterBar.querySelector(".filter-bar__jump")!.click();
  assert.equal(ctx.calls.open.length, 1);
  filterBar.querySelector(".filter-bar__clear")!.click();
  assert.equal(filterBar.hidden, true);
  assert.equal(ctx.root.querySelector(".feedwrap")?.getAttribute("data-lens"), "paper");
});

test("Quiet Margin UI files contain zero innerHTML and T3_STYLES respects Gecko 140 perf rules", () => {
  const uiDir = join(import.meta.dirname, "../../src/ui");
  for (const file of ["margin-lens.ts", "agent-marks.ts", "t3-cards.ts", "t3-chat.ts", "t3-chrome.ts", "t3-context.ts", "t3-lightbox.ts", "t3-figures-ui.ts", "messages.ts"]) {
    const src = readFileSync(join(uiDir, file), "utf8");
    assert.ok(!src.includes("innerHTML"), `Forbidden innerHTML found in ${file}`);
  }
  const stripped = T3_STYLES.replace(/\/\*[\s\S]*?\*\//g, "");
  const blurRules = stripped.split("}").filter((b) => b.includes("backdrop-filter") && !b.includes("@supports"));
  for (const rule of blurRules) {
    for (const feedSel of [".imarks", ".uquote", ".uthumb", ".amarks__row", ".ask", ".perm"]) {
      assert.ok(!rule.includes(feedSel), `backdrop-filter must not apply to ${feedSel}`);
    }
  }
});

test("Regression B1: selectedAnnotationKeyFromChips accepts kind: 'area' (Figure 3B)", () => {
  const { anchor } = fig3BFixture();
  const areaChip: ContextChip = {
    id: "area-fig3b", kind: "area", label: "Fig 3B", auto: true, pinned: false,
    ref: anchor.ref,
  };
  assert.equal(selectedAnnotationKeyFromChips([areaChip]), "ANNFIG3B");
});

test("Regression B2: conflict rows in AgentMarksPopover never render Dismiss or call backend dismiss", async () => {
  const marks: AgentMark[] = [
    {
      id: "cf-with-key", batchId: "b1", rowKey: "rk-1", kind: "highlight",
      ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4", annotationKey: "ANNCF001" },
      quote: "Edited text",
      by: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", basis: "reported" },
      state: "conflict",
      reason: "Reader modified this annotation",
    },
    {
      id: "cf-no-key", batchId: "b1", rowKey: "rk-2", kind: "highlight",
      ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 4, pageLabel: "5" },
      quote: "Missing quote",
      by: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", basis: "reported" },
      state: "conflict",
      reason: "Quote not found on p.5",
    },
  ];
  const ctx = await mountPhase4({ "1:BELL24": makeBaseView({ marks }) }, "1:BELL24");
  ctx.root.querySelector(".hd__more")!.click();
  ctx.root.querySelector(".hd__menu-marks")!.click();

  const rowWithKey = ctx.root.querySelector('[data-mark-id="cf-with-key"]')!;
  const btnsWithKey = rowWithKey.querySelectorAll("button");
  assert.deepEqual(btnsWithKey.map((b) => b.textContent), ["Jump"]);
  assert.ok(rowWithKey.textContent.includes("Reader modified this annotation"));
  btnsWithKey[0]!.click();
  assert.equal(ctx.calls.open.length, 1);

  const rowNoKey = ctx.root.querySelector('[data-mark-id="cf-no-key"]')!;
  assert.equal(rowNoKey.querySelectorAll("button").length, 0);
  assert.ok(rowNoKey.textContent.includes("Quote not found on p.5"));
  assert.equal(ctx.calls.marks.filter((c) => c.action === "dismiss").length, 0);
});

test("Regression B3: anchorLensRowKeys/computeAnchorStats ignore tool/reasoning/checkpoint meta rows", () => {
  const rkU1: RowKey = '["env","t","t","u1"]';
  const rkA1: RowKey = '["env","t","t","a1"]';
  const anchor: Anchor = {
    id: "anc-1",
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", annotationKey: "ANNA0001" },
    kind: "highlight",
    label: "Claim · p.2",
    rowKeys: [rkU1],
    state: "linked",
  };
  const meta = new Map<string, RowMeta>([
    ["u1", { key: rkU1, at: "2026-12-19T10:00:00Z", origin: "zotero", anchorIds: ["anc-1"] }],
    ["a1", { key: rkA1, at: "2026-12-19T10:01:00Z", origin: "zotero", anchorIds: ["anc-1"] }],
    ["tool-1", { key: '["env","t","t","tool-1"]', at: "2026-12-19T10:00:10Z", origin: "zotero", anchorIds: ["anc-1"] }],
    ["notice-1", { key: '["env","t","t","notice-1"]', at: "2026-12-19T10:00:40Z", origin: "zotero", anchorIds: ["anc-1"] }],
  ]);
  const messages = [
    { id: "u1", role: "user" },
    { id: "a1", role: "assistant" },
    { id: "notice-1", role: "notice" },
  ];
  const keys = anchorLensRowKeys(anchor, meta, messages);
  assert.deepEqual([...keys].sort(), [rkA1, rkU1].sort());
  const stats = computeAnchorStats(anchor, meta, messages);
  assert.equal(stats.exchangeCount, 2);
  assert.deepEqual([...anchorLensRowKeys(anchor, meta)], [rkU1]);
});

test("Regression B6 + I6: clicking orphaned zotero:// pill opens FilterBar with inline Relink, and restores origTitle when un-orphaned", async () => {
  const { view, anchor } = fig3BFixture();
  const orphanAnc: Anchor = {
    ...anchor, id: "anc-orph", state: "orphaned",
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4", annotationKey: "ANNORPH1" },
  };
  const ctx = await mountPhase4({ "1:BELL24": { ...view, anchors: [anchor, orphanAnc] } }, "1:BELL24");

  const citeBtn = ctx.root.querySelector("button.cite")!;
  assert.ok(citeBtn.classList.contains("cite--orphan"));
  assert.ok(citeBtn.dataset.origTitle);

  citeBtn.click();
  assert.equal(ctx.calls.open.length, 0);
  const filterBar = ctx.root.querySelector(".filter-bar")!;
  assert.equal(filterBar.hidden, false);
  assert.match(filterBar.textContent, /missing in PDF/);
  const relinkBtn = filterBar.querySelector(".filter-bar__relink")!;
  assert.equal(relinkBtn.disabled, true);

  // Select a PDF annotation and click inline Relink (re-query after FilterBar updates)
  ctx.setChips([
    { id: "r", kind: "reader", label: "Bell", auto: true, pinned: false, ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001" } },
    { id: "sel", kind: "annotation", label: "New mark", auto: true, pinned: false, ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", annotationKey: "ANNNEW99" } },
  ]);
  const activeRelinkBtn = filterBar.querySelector(".filter-bar__relink")!;
  assert.equal(activeRelinkBtn.disabled, false);
  activeRelinkBtn.click();
  assert.deepEqual(ctx.calls.relink, [{ anchorId: "anc-orph", annotationKey: "ANNNEW99" }]);

  ctx.emitView("1:BELL24", { ...view, anchors: [anchor, { ...orphanAnc, state: "linked" }] });
  const restored = ctx.root.querySelector("button.cite")!;
  assert.ok(!restored.classList.contains("cite--orphan"));
  assert.equal(restored.querySelector(".cite__unlink"), null);
  assert.equal(restored.dataset.origTitle, undefined);
});

test("Regression I1: cold onReveal for already-selected paper sets pendingReveal without calling openPaper", async () => {
  const bell = fig3BFixture();
  const doc = new FakeDocument();
  const root = new FakeShadowRoot(doc);
  let resolveAcquire!: (h: PaperHandle) => void;
  let revealCb!: (r: { paperKey: PaperKey; anchorId: string }) => void;
  let openPaperCalls = 0;
  const chips: ContextChip[] = [
    { id: "r1", kind: "reader", label: "Bell", auto: true, pinned: false, ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001" } },
  ];
  const port: ReadingPort = {
    acquire: () => new Promise<PaperHandle>((res) => { resolveAcquire = res; }),
    background: () => () => {},
    openPaper: async () => { openPaperCalls++; },
    onReveal: (cb) => { revealCb = cb; return () => {}; },
  };
  const host = {
    currentContext: () => chips,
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
    paperTitle: () => null,
    t3: port,
  } as unknown as PanelHost;
  const mounted = mountReading(root as unknown as ShadowRoot, host, port);
  cleanups.push(() => mounted.dispose());

  revealCb({ paperKey: "1:BELL24", anchorId: "anc-fig3b" });
  assert.equal(openPaperCalls, 0);

  resolveAcquire({
    paperKey: "1:BELL24",
    watch: (cb) => { cb(bell.view); return () => {}; },
    draft() {},
    async compose() { return { text: "", chips: [] }; },
    async send() { return { messageId: "m1", threadId: "t-bell" }; },
    async retryDelivery() {},
    async abandon() {},
    async select() {},
    async interrupt() {},
    async respond() {},
    async earlier() {},
    async reconnect() {},
    async openT3() {},
    async reattach() {},
    async dismissHandoff() {},
    async relink() {},
    async correct() {},
    async marks() { return { done: [], skipped: [] }; },
    async agentFilter() {},
    release() {},
  });
  await flush();
  assert.equal(openPaperCalls, 0);
  assert.equal(root.querySelector(".filter-bar")!.hidden, false);
});

test("Regression I5: AgentMarksPopover.reset() drops stale in-flight completions and hides el", async () => {
  let resolveAction!: (r: MarkResult) => void;
  const pop = new AgentMarksPopover({
    onAction: () => new Promise<MarkResult>((res) => { resolveAction = res; }),
    onJump: () => {},
    onAgentFilter: () => {},
  });
  const doc = new FakeDocument();
  const anchorBtn = doc.createElementNS("http://www.w3.org/1999/xhtml", "button") as unknown as HTMLElement;
  pop.update([
    {
      id: "m-inflight", batchId: "b1", rowKey: "rk1", kind: "highlight",
      ref: { libraryID: 1, itemKey: "BELL24", pageLabel: "4" },
      quote: "In flight quote",
      by: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", basis: "reported" },
      state: "proposed",
    },
  ], "off");
  pop.show(anchorBtn);
  ([...pop.el.querySelectorAll("button")].find((b) => b.textContent === "Add") as HTMLElement).click();
  pop.reset();
  resolveAction({ done: ["m-inflight"], skipped: [] });
  await flush();
  assert.equal(pop.el.hidden, true);
  assert.equal(pop.isOpen, false);
  pop.dispose();
});

test("AgentMarksPopover omits Undo batch for a single added mark and dot/hyphen model slugs normalize cleanly", async () => {
  const rk1 = '["env","t1","t1","a1"]';
  const rk2 = '["env","t1","t1","a2"]';
  const singleAdded: AgentMark[] = [
    {
      id: "only-added",
      batchId: "b-single",
      rowKey: rk1,
      kind: "note",
      ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 4, pageLabel: "5", annotationKey: "NOTE1" },
      comment: "Single agent note",
      by: { instanceId: "inst-claude", driver: "claudeAgent", model: "claude-sonnet-5-5", basis: "reported" },
      state: "written",
    },
  ];
  const providersWithSonnet: readonly ProviderChoice[] = [
    {
      instanceId: "inst-claude",
      driver: "claudeAgent",
      label: "Claude",
      available: true,
      models: [{ slug: "claude-sonnet-5.5", name: "Claude Sonnet 5.5" }],
    },
  ];
  const view = makeBaseView({
    threadId: "t1",
    sync: "synced",
    providers: providersWithSonnet,
    selected: { instanceId: "inst-claude", model: "claude-sonnet-5.5" },
    marks: singleAdded,
    agentFilter: "off",
    events: [
      { t: "turn_start", turn: "a1" },
      { t: "text", turn: "a1", delta: "First completed answer" },
      { t: "turn_end", turn: "a1", stop: "end_turn" },
      { t: "turn_start", turn: "a2" },
      { t: "text", turn: "a2", delta: "Stopped mid-sentence" },
      { t: "turn_end", turn: "a2", stop: "cancelled" },
    ],
    meta: new Map([
      ["a1", { key: rk1, at: "2026-12-19T12:00:00Z", origin: "zotero", anchorIds: [], attribution: { instanceId: "inst-claude", driver: "claudeAgent", model: "claude-sonnet-5-5", effort: "medium", basis: "reported" } }],
      ["a2", { key: rk2, at: "2026-12-19T12:01:00Z", origin: "zotero", anchorIds: [], attribution: { instanceId: "inst-claude", driver: "claudeAgent", model: "claude-sonnet-5-5", effort: "medium", basis: "reported" } }],
    ]),
  });
  const ctx = await mountPhase4({ "1:BELL24": view }, "1:BELL24");
  assert.match(ctx.root.querySelectorAll(".attr-pill")[0]!.textContent, /Claude Sonnet 5\.5 · Med/);
  assert.match(ctx.root.querySelector(".stopnote--quiet")!.textContent, /· Stopped before finishing/);
  assert.equal(ctx.root.querySelectorAll(".corr-link-btn").length, 0);

  ctx.root.querySelector(".hd__more")!.click();
  ctx.root.querySelector(".hd__menu-marks")!.click();
  assert.equal(ctx.root.querySelector(".amarks__undo-batch"), null);
});
