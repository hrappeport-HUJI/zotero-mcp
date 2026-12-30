// Phase 3 T3 Shadow DOM UI unit tests against a minimal Node fake DOM and fake ReadingPort/PaperHandle.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { ChatEvent, ContextChip, PanelHost } from "../../src/types.ts";
import type {
  Answer,
  BackgroundRow,
  Draft,
  Intent,
  OmittedAttachment,
  PaperHandle,
  PaperKey,
  ProviderChoice,
  ReadingPort,
  ReadingView,
  RequestCard,
  RowMeta,
  Target,
} from "../../src/t3/contracts.ts";
import { withDefaults } from "../../src/zotero/defaults.ts";
import { mountReading } from "../../src/ui/t3-chat.ts";
import { T3_STYLES } from "../../src/ui/styles-t3.ts";
import { STYLES } from "../../src/ui/styles.ts";

// ───────────────────────────── Minimal Fake DOM ─────────────────────────────

class FakeClassList {
  private set = new Set<string>();
  private el: FakeEl;
  constructor(el: FakeEl) { this.el = el; }
  private sync() { this.el.attrs.set("class", [...this.set].join(" ")); }
  syncFromAttr(v: string) {
    this.set = new Set(v.split(/\s+/).filter(Boolean));
  }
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
  set cssText(v: string) {
    this.map.clear();
    for (const part of v.split(";")) {
      const i = part.indexOf(":");
      if (i > 0) this.map.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
    }
  }
}

class FakeEvent {
  type: string;
  bubbles: boolean;
  composed: boolean;
  defaultPrevented = false;
  target: unknown = null;
  currentTarget: unknown = null;
  detail: unknown;
  key = "";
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
  stopPropagation() {}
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
  get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join("");
  }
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
    for (const n of nodes) {
      this.appendChild(typeof n === "string" ? this.ownerDocument.createTextNode(n) : n);
    }
  }
  insertBefore(node: FakeNode, ref: FakeNode | null): FakeNode {
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    if (!ref) {
      this.childNodes.push(node);
    } else {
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
  remove() {
    this.parentNode?.removeChild(this);
  }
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

class FakeEl extends FakeNode {
  tagName: string;
  attrs = new Map<string, string>();
  classList: FakeClassList;
  style = new FakeStyle();
  dataset: Record<string, string> = {};
  value = "";
  hidden = false;
  disabled = false;
  checked = false;
  scrollTop = 0;
  clientHeight = 300;
  offsetTop = 0;
  offsetHeight = 300;
  offsetLeft = 0;
  clientWidth = 380;
  offsetWidth = 312;
  private _scrollHeight: number | null = null;
  private listeners = new Map<string, ((e: FakeEvent) => void)[]>();
  private _onScrollHeight?: () => number;

  constructor(tag: string, doc: FakeDocument) {
    super(1, doc);
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList(this);
  }
  get scrollHeight(): number {
    if (this._onScrollHeight) return this._onScrollHeight();
    return this._scrollHeight ?? this.children.length * 100;
  }
  set scrollHeight(v: number) { this._scrollHeight = v; }
  setScrollHeightFn(fn: () => number) { this._onScrollHeight = fn; }

  get className() { return this.attrs.get("class") ?? ""; }
  set className(v: string) {
    this.attrs.set("class", v);
    this.classList.syncFromAttr(v);
  }
  get title() { return this.attrs.get("title") ?? ""; }
  set title(v: string) { this.attrs.set("title", v); }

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
  scrollTo(opts: { top?: number }) {
    if (opts.top !== undefined) this.scrollTop = opts.top;
  }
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
        timers.set(id, setTimeout(fn, ms));
        return id;
      },
      clearTimeout: (id: number) => {
        const t = timers.get(id);
        if (t) { clearTimeout(t); timers.delete(id); }
      },
      setInterval: (fn: () => void, ms: number) => {
        const id = ++tid;
        const handle = setInterval(fn, ms);
        handle.unref?.();
        timers.set(id, handle as unknown as ReturnType<typeof setTimeout>);
        return id;
      },
      clearInterval: (id: number) => {
        const t = timers.get(id);
        if (t) { clearInterval(t as unknown as ReturnType<typeof setInterval>); timers.delete(id); }
      },
      requestAnimationFrame: (fn: () => void) => { setTimeout(fn, 0); return 1; },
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

// ───────────────────────────── Fake ReadingPort / Harness ─────────────────────────────

const PROVIDERS: readonly ProviderChoice[] = [
  {
    instanceId: "inst-codex",
    driver: "codex",
    label: "Codex (T3)",
    available: true,
    models: [
      {
        slug: "gpt-6.3-astra",
        name: "Astra",
        isDefault: true,
        effort: {
          id: "reasoningEffort",
          default: "medium",
          choices: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
        },
      },
      { slug: "gpt-6.3-mini", name: "Codex Mini" },
    ],
  },
  {
    instanceId: "inst-claude",
    driver: "claudeAgent",
    label: "Claude",
    available: true,
    models: [
      {
        slug: "claude-opus-5.5",
        name: "Opus 5.5",
        isDefault: true,
        effort: {
          id: "effort",
          default: "high",
          choices: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
            { id: "max", label: "Max" },
          ],
        },
      },
    ],
  },
  {
    instanceId: "inst-agy",
    driver: "antigravity",
    label: "Antigravity",
    available: false,
    unavailableReason: "Sign in required in T3",
    models: [{ slug: "gemini-neon", name: "Neon" }],
  },
];

function baseView(overrides: Partial<ReadingView> = {}): ReadingView {
  return {
    paperKey: "1:BELL24",
    paperTitle: "Bell et al. 2024 — Normalization",
    threadId: null,
    sync: "idle",
    reconciling: false,
    canSend: true,
    runtimeMode: "approval-required",
    draft: { revision: 0, text: "", chips: [] },
    events: [],
    meta: new Map(),
    hasMoreHistory: false,
    providers: PROVIDERS,
    selected: { instanceId: "inst-codex", model: "gpt-6.3-astra", options: [{ id: "reasoningEffort", value: "medium" }] },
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
  openPaper: PaperKey[];
  draft: Draft[];
  compose: Intent[];
  send: Intent[];
  select: Target[];
  retryDelivery: string[];
  abandon: string[];
  respond: { requestId: string; answer: Answer }[];
  earlier: number;
  reconnect: number;
  openT3: number;
  reattach: (readonly string[])[];
  dismissHandoff: string[];
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

async function mountTest(
  initial: ReadingView,
  opts: {
    chips?: ContextChip[];
    draftThrows?: boolean;
    composeText?: string;
    sendRejects?: boolean;
    earlierPromise?: Promise<void>;
    enterToSend?: boolean;
    t3AutoAttach?: boolean;
    paperTitle?: string | null;
    acquireFailCount?: number;
    acquireError?: unknown;
    loadVisual?: PaperHandle["loadVisual"];
    setRuntimeMode?: PaperHandle["setRuntimeMode"];
  } = {},
) {
  const doc = new FakeDocument();
  const root = new FakeShadowRoot(doc);
  let curView = initial;
  const watchers = new Set<(v: ReadingView) => void>();
  const bgWatchers = new Set<(rows: readonly BackgroundRow[]) => void>();
  const calls: Calls = {
    openPaper: [],
    draft: [],
    compose: [],
    send: [],
    select: [],
    retryDelivery: [],
    abandon: [],
    respond: [],
    earlier: 0,
    reconnect: 0,
    openT3: 0,
    reattach: [],
    dismissHandoff: [],
  };

  const handle: PaperHandle = {
    loadVisual: opts.loadVisual,
    setRuntimeMode: opts.setRuntimeMode,
    paperKey: initial.paperKey,
    watch(cb) {
      watchers.add(cb);
      cb(curView);
      return () => watchers.delete(cb);
    },
    draft(d) {
      if (opts.draftThrows) throw Object.assign(new Error("stale handle"), { code: "stale" });
      calls.draft.push(d);
    },
    async compose(intent) {
      calls.compose.push(intent);
      return { text: opts.composeText ?? `[PAPER 1:BELL24]\n${intent.text}`, chips: [] };
    },
    async send(intent) {
      calls.send.push(intent);
      if (opts.sendRejects) throw new Error("send failed");
      return { messageId: "m1", threadId: "t1" };
    },
    async retryDelivery(id) { calls.retryDelivery.push(id); },
    async abandon(id) { calls.abandon.push(id); },
    async select(target) { calls.select.push(target); },
    async interrupt() {},
    async respond(requestId, answer) { calls.respond.push({ requestId, answer }); },
    async earlier() {
      calls.earlier++;
      if (opts.earlierPromise) await opts.earlierPromise;
    },
    async reconnect() { calls.reconnect++; },
    async openT3() { calls.openT3++; },
    async reattach(ids) { calls.reattach.push(ids); },
    async dismissHandoff(hid) { calls.dismissHandoff.push(hid); },
    async relink() {},
    async correct() {},
    async marks() { return { done: [], skipped: [] }; },
    async agentFilter() {},
    release() {},
  };

  let acquireCalls = 0;
  const port: ReadingPort = {
    acquire: async () => {
      acquireCalls++;
      if (opts.acquireFailCount !== undefined && acquireCalls <= opts.acquireFailCount) {
        throw opts.acquireError ?? { code: "offline", message: "T3 disconnected", retryable: true };
      }
      return handle;
    },
    background(cb) {
      bgWatchers.add(cb);
      cb([]);
      return () => bgWatchers.delete(cb);
    },
    openPaper: async (pk) => { calls.openPaper.push(pk); },
    onReveal: () => () => {},
  };

  const paperChip: ContextChip = {
    id: "chip-paper",
    kind: "reader",
    label: "Bell et al. 2024",
    auto: true,
    pinned: false,
    ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF1", pageLabel: "6" },
  };
  let contextChips: ContextChip[] = opts.chips ?? [paperChip];
  const settings = withDefaults({
    ...(opts.enterToSend !== undefined ? { enterToSend: opts.enterToSend } : {}),
    ...(opts.t3AutoAttach !== undefined ? { t3AutoAttach: opts.t3AutoAttach } : {}),
  });
  const host = {
    t3: port,
    currentContext: () => contextChips,
    onContextChange: () => () => {},
    onThemeChange: () => () => {},
    onSettingsChange: () => () => {},
    theme: () => "light" as const,
    getSettings: () => settings,
    locale: () => "en-US",
    open: async () => {},
    saveFile: async () => null,
    saveNote: async () => ({ key: "N1", uri: "zotero://select/note/N1" }),
    paperTitle: () => opts.paperTitle ?? null,
  } as unknown as PanelHost;

  const mounted = mountReading(root as unknown as ShadowRoot, host, port);
  await new Promise((r) => setTimeout(r, 0));
  cleanups.push(() => mounted.dispose());

  const push = (next: ReadingView) => {
    curView = next;
    for (const cb of watchers) cb(next);
  };
  const pushBg = (rows: readonly BackgroundRow[]) => {
    for (const cb of bgWatchers) cb(rows);
  };

  return {
    root,
    doc,
    calls,
    push,
    pushBg,
    setChips: (c: ContextChip[]) => { contextChips = c; },
    getAcquireCalls: () => acquireCalls,
  };
}

// ───────────────────────────── Tests ─────────────────────────────

test("chat permissions follow T3 separately from automatic PDF attachments", async () => {
  const updates: string[] = [];
  const { root, push } = await mountTest(baseView({ runtimeMode: null, configuredRuntimeMode: "auto" }), {
    setRuntimeMode: async mode => { updates.push(mode); },
  });
  assert.equal(root.querySelector(".cauto__t")!.textContent, "Attach selections");
  const menu = root.querySelector(".chat-mode")!.querySelector("select")!;
  assert.equal(menu.value, "auto");
  menu.value = "approval-required";
  menu.dispatchEvent(new FakeEvent("change"));
  assert.deepEqual(updates, ["approval-required"]);
  assert.equal(menu.value, "auto", "wait for the server before showing changed permissions");
  push(baseView({ threadId: "t", sync: "synced", runtimeMode: "approval-required" }));
  assert.equal(root.querySelector(".chat-mode__value")!.textContent, "Ask");
  push(baseView({ threadId: "t", sync: "working", canSend: false, runtimeMode: "auto-accept-edits" }));
  assert.equal(menu.disabled, true);
  assert.equal(menu.value, "auto-accept-edits");
  assert.equal(root.querySelector(".cauto")!.getAttribute("aria-pressed"), "false");
});

test("a render stays interactive across text updates, pictures open inline, and missing files can retry", async () => {
  const base = { at: "2026-12-19T12:00:00Z", origin: "zotero" as const, anchorIds: [] };
  const meta = new Map<string, RowMeta>([
    ["chart", { ...base, key: "chart", visuals: [{ attachmentId: "chart-html", title: "Chart", height: 400 }] }],
    ["turn", { ...base, key: "answer", messageId: "m", visuals: [{ attachmentId: "photo", title: "Attached" }] }],
  ]);
  const events: ChatEvent[] = [
    { t: "turn_start", turn: "turn" },
    { t: "tool", turn: "turn", id: "chart", title: "Render", kind: "other", status: "done" },
    { t: "text", turn: "turn", delta: "![](</project/plot 1.png>)\n\n![missing](/project/gone.png) ![web](https://example.org/image.png)" },
  ];
  const initial = baseView({ events, meta, threadId: "t", sync: "synced" });
  let requests = 0, tries = 0;
  const { root, push } = await mountTest(initial, { loadVisual: async ref => {
    if ("attachmentId" in ref && ref.attachmentId === "chart-html") {
      requests++;
      return { mime: "text/html", data: "<script>draw()</script>" };
    }
    if ("path" in ref && ref.path === "/project/gone.png") { tries++; return null; }
    return { mime: "image/png", data: "aW1n" };
  } });
  const frame = root.querySelector("iframe")!;
  assert.equal(frame.getAttribute("sandbox"), "allow-scripts");
  assert.equal(frame.getAttribute("type"), "content");
  assert.match(frame.getAttribute("srcdoc")!, /default-src 'none'.*<script>draw\(\)<\/script>/);
  assert.equal(root.querySelectorAll(".t3visual__zoom").length, 2);
  assert.equal(root.querySelectorAll("script").length, 0);
  assert.equal(tries, 1);
  assert.match(root.textContent, /missing · Preview unavailable/);
  root.querySelectorAll(".t3visual").find(el => el.textContent.includes("missing"))!.querySelector("button")!.click();
  assert.equal(tries, 2);
  push({ ...initial, events: [...events, { t: "turn_end", turn: "turn", stop: "end_turn" }] });
  assert.equal(root.querySelector("iframe"), frame);
  assert.equal(requests, 1);
});

test("reading-only empty state, disabled Open in T3, slim 36px header with dot status and overflow menu", async () => {
  const { root, push } = await mountTest(baseView());
  const text = root.textContent;
  assert.match(text, /Reading Bell et al\. 2024/);
  assert.match(text, /No thread created until your first question/);

  const openBtn = root.querySelector(".hd__t3")!;
  assert.equal(openBtn.disabled, true);
  assert.equal(root.querySelector(".hd__title"), null, "no inline rename button in T3 mode");
  assert.equal(root.querySelector('[aria-label="History"]'), null, "no History button in T3 mode");
  assert.doesNotMatch(root.querySelector(".t3stat")!.textContent, /local/i);

  // Idle/synced status is a compact dot (not expanded pill)
  const statBtn = root.querySelector(".t3stat")!;
  assert.equal(statBtn.classList.contains("t3stat--dot"), true);
  assert.equal(statBtn.classList.contains("t3stat--pill"), false);
  assert.equal(root.querySelector(".hd__mode"), null, "no separate mode pill cluttering 36px header");

  // The thread's own mode is a plain note in the status tooltip and ⋯ overflow menu, never a warning
  push(baseView({ threadId: "t-1", sync: "synced", runtimeMode: "auto" }));
  assert.equal(openBtn.disabled, false);
  assert.match(statBtn.title, /This thread: auto/);
  root.querySelector(".hd__more")!.click();
  const menu = root.querySelector(".hd__menu")!;
  assert.equal(menu.hidden, false);
  assert.match(menu.textContent, /This thread: auto/);
  assert.equal(menu.querySelector(".menu__note--warn"), null);

  // Status dot expands to a pill ONLY for approval or offline
  push(baseView({ threadId: "t-1", sync: "approval", runtimeMode: "approval-required" }));
  assert.equal(statBtn.classList.contains("t3stat--pill"), true);
  assert.match(statBtn.textContent, /Approve/);
  push(baseView({ threadId: "t-1", sync: "offline", runtimeMode: "approval-required" }));
  assert.equal(statBtn.classList.contains("t3stat--pill"), true);
  assert.match(statBtn.textContent, /Offline/);
});

test("background rail prioritizes approval, opens paper, and handles multi-paper popover", async () => {
  const { root, calls, pushBg } = await mountTest(baseView({ paperKey: "1:BELL24" }));
  pushBg([
    { paperKey: "1:BELL24", title: "Bell 2024", threadId: "t0", state: "working" },
    { paperKey: "1:KOV23", title: "Kovacs 2023", threadId: "t1", state: "working" },
  ]);
  const rail = root.querySelector(".bg-rail")!;
  assert.equal(rail.hidden, false);
  assert.match(rail.textContent, /Kovacs 2023/);
  rail.querySelector(".bg-rail__act")!.click();
  assert.deepEqual(calls.openPaper, ["1:KOV23"]);

  // Approval outranks working; multi-paper opens list
  pushBg([
    { paperKey: "1:KOV23", title: "Kovacs 2023", threadId: "t1", state: "working" },
    { paperKey: "1:SMI21", title: "Smith 2021", threadId: "t2", state: "approval" },
  ]);
  assert.equal(rail.dataset.state, "approval");
  assert.match(rail.textContent, /Approval needed in Smith 2021/);
  assert.match(rail.textContent, /\+1 more/);
  rail.querySelector(".bg-rail__act")!.click();
  assert.equal(root.querySelector(".bg-rail__menu")!.hidden, false);
});

test("offline banner shows countdown, preserves draft, disables Send, and recovers uncertain rows", async () => {
  const meta = new Map<string, RowMeta>([
    ["u1", { key: "rk1", at: "2026-12-19T12:00:00Z", origin: "zotero", messageId: "msg-u1", anchorIds: [], pending: "uncertain" }],
  ]);
  const { root, calls } = await mountTest(
    baseView({
      threadId: "t1",
      sync: "offline",
      retryAt: Date.now() + 8000,
      canSend: false,
      blockedReason: "Offline — draft saved",
      draft: { revision: 1, text: "My saved question", chips: [] },
      events: [{ t: "user", id: "u1", text: "Earlier ask", chips: [] }],
      meta,
    }),
  );
  const banner = root.querySelector(".conn-banner")!;
  assert.equal(banner.hidden, false);
  assert.match(banner.textContent, /Retrying in \d+s/);
  assert.equal((root.querySelector(".cin") as FakeEl).value, "My saved question");
  assert.equal(root.querySelector(".send")!.disabled, true);

  banner.querySelector(".btn")!.click();
  assert.equal(calls.reconnect, 1);

  const pendingBar = root.querySelector(".pending-bar")!;
  const retryBtn = pendingBar.querySelectorAll(".btn").find((b) => b.textContent.includes("Retry delivery"))!;
  const abandonBtn = pendingBar.querySelectorAll(".btn").find((b) => b.textContent.includes("Abandon"))!;
  assert.equal(abandonBtn.disabled, true, "Abandon disabled while delivery is uncertain");
  assert.match(abandonBtn.title, /Wait for T3 check to finish/);
  retryBtn.click();
  abandonBtn.click();
  assert.deepEqual(calls.retryDelivery, ["msg-u1"]);
  assert.deepEqual(calls.abandon, []);

  // Once conclusively rejected, Abandon becomes enabled
  const { root: root2, calls: calls2 } = await mountTest(
    baseView({
      threadId: null,
      sync: "offline",
      canSend: false,
      blockedReason: "Delivery rejected",
      events: [{ t: "user", id: "u1", text: "Earlier ask", chips: [] }],
      meta,
    }),
  );
  const openInBanner = root2.querySelector(".conn-banner")!.querySelectorAll(".btn").find((b) => b.textContent === "Open T3")!;
  assert.equal(openInBanner.hidden, true, "Open T3 hidden in ConnBanner when no thread");
  const abandonBtn2 = root2.querySelector(".pending-bar")!.querySelectorAll(".btn").find((b) => b.textContent.includes("Abandon"))!;
  assert.equal(abandonBtn2.disabled, false);
  abandonBtn2.click();
  assert.deepEqual(calls2.abandon, ["msg-u1"]);
});

test("synchronous handle.draft throw never crashes input listener (Opus Minor #8)", async () => {
  const { root } = await mountTest(baseView(), { draftThrows: true });
  const input = root.querySelector(".cin")!;
  input.value = "Draft text";
  assert.doesNotThrow(() => input.dispatchEvent(new FakeEvent("input")));
  assert.match(root.querySelector(".inlineerr")!.textContent, /stale handle/);
});

test("unified T3 picker switches provider/model/effort on same thread with hint and no new-chat modal", async () => {
  const meta = new Map<string, RowMeta>([
    [
      "a1",
      {
        key: "rk-a1",
        at: "2026-12-19T12:00:00Z",
        origin: "zotero",
        anchorIds: [],
        attribution: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", effort: "medium", basis: "reported" },
      },
    ],
  ]);
  const { root, calls } = await mountTest(
    baseView({
      threadId: "t1",
      sync: "synced",
      events: [
        { t: "turn_start", turn: "a1" },
        { t: "text", turn: "a1", delta: "Initial answer" },
        { t: "turn_end", turn: "a1", stop: "end_turn" },
      ],
      meta,
    }),
  );

  const trigger = root.querySelector(".pick--model")!;
  trigger.click();
  const menu = root.querySelector(".mdd--t3")!;
  assert.equal(menu.hidden, false);

  // Switch tab to Claude → sees same-thread handoff hint
  const tabs = menu.querySelectorAll(".mdd__ptab");
  tabs.find((t) => t.textContent.includes("Claude"))!.click();
  assert.match(menu.querySelector(".mdd__handoff-hint")!.textContent, /Next turn switches to Claude in this same thread/);

  // Unavailable provider shows reason cleanly
  tabs.find((t) => t.textContent.includes("Antigravity"))!.click();
  assert.match(menu.textContent, /Sign in required in T3/);

  // Back to Claude, pick Opus 5.5
  tabs.find((t) => t.textContent.includes("Claude"))!.click();
  menu.querySelectorAll('[role="menuitemradio"]')[0]!.click();
  assert.equal(calls.select.length, 1);
  assert.deepEqual(calls.select[0], {
    instanceId: "inst-claude",
    model: "claude-opus-5.5",
    options: [{ id: "effort", value: "high" }],
  });
  assert.doesNotMatch(root.textContent, /Start a new chat/i);
});

test("long model catalog (>12) renders search filter inside T3 picker", async () => {
  const manyModels = Array.from({ length: 14 }, (_, i) => ({ slug: `m-${i}`, name: `Model ${i}` }));
  const { root } = await mountTest(
    baseView({
      providers: [{ instanceId: "p1", driver: "codex", label: "Codex", available: true, models: manyModels }],
      selected: { instanceId: "p1", model: "m-0" },
    }),
  );
  root.querySelector(".pick--model")!.click();
  const search = root.querySelector(".mdd__qi")!;
  assert.ok(search, "search box should render when > 12 models");
  search.value = "13";
  search.dispatchEvent(new FakeEvent("input"));
  assert.equal(root.querySelectorAll('[role="menuitemradio"]').length, 1);
});

test("attribution pills, via T3 origin, day divider, handoff divider, and handoff-warn banner", async () => {
  const omitted: readonly OmittedAttachment[] = [
    { id: "o1", handoffId: "h1", label: "Fig 3B", kind: "area", pageLabel: "6", fromLabel: "Codex", toLabel: "Claude Opus 5.5", state: "omitted" },
    { id: "o2", handoffId: "h1", label: "Table S2", kind: "image", pageLabel: "2", fromLabel: "Codex", toLabel: "Claude Opus 5.5", state: "omitted" },
  ];
  const meta = new Map<string, RowMeta>([
    [
      "a1",
      {
        key: "rk1",
        at: "2026-12-19T12:00:00Z",
        origin: "zotero",
        anchorIds: [],
        attribution: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", effort: "medium", basis: "reported" },
      },
    ],
    ["u2", { key: "rk2", at: "2026-12-21T12:00:00Z", origin: "elsewhere", anchorIds: [] }],
    [
      "a2",
      {
        key: "rk3",
        at: "2026-12-21T12:01:00Z",
        origin: "elsewhere",
        handoffId: "h1",
        anchorIds: [],
        attribution: { instanceId: "inst-claude", driver: "claudeAgent", model: "claude-opus-5.5", effort: "high", basis: "reported" },
      },
    ],
  ]);
  const events: ChatEvent[] = [
    { t: "turn_start", turn: "a1" },
    { t: "text", turn: "a1", delta: "First answer" },
    { t: "turn_end", turn: "a1", stop: "end_turn" },
    { t: "user", id: "u2", text: "From T3", chips: [] },
    { t: "turn_start", turn: "a2" },
    { t: "text", turn: "a2", delta: "Second answer" },
    { t: "turn_end", turn: "a2", stop: "end_turn" },
  ];
  const { root, calls } = await mountTest(baseView({ threadId: "t1", sync: "synced", events, meta, omitted }));

  assert.equal(root.querySelectorAll(".attr-pill").length, 2);
  assert.match(root.querySelectorAll(".attr-pill")[0]!.textContent, /Astra · Med/);
  assert.match(root.querySelectorAll(".attr-pill")[1]!.textContent, /Opus 5\.5 · High/);
  assert.equal(root.querySelector(".origin-pill"), null, "no verbose via T3 text pill");
  const asstOrigin = root.querySelectorAll(".msg--assistant")[1]!.querySelector(".origin-ic")!;
  assert.ok(asstOrigin, "tiny icon-only origin indicator shown on assistant");
  assert.equal(asstOrigin.getAttribute("aria-label"), "via T3");
  assert.ok(root.querySelector(".ubub__origin"), "tiny origin icon shown on user turn");
  assert.ok(root.querySelector(".day-div"), "day divider shown for >12h gap");
  assert.ok(root.querySelector(".handoff-div"), "inline handoff divider shown");
  assert.equal(root.querySelector(".handoff-warn"), null, "no permanent amber handoff banner in dock");
  assert.match(root.querySelector(".handoff-div__t")!.textContent, /2 figures omitted/);

  // Clicking inline Re-attach opens lightweight popover inside feed
  const omitBtn = root.querySelector(".handoff-div__omit")!;
  omitBtn.click();
  const pop = root.querySelector(".handoff-pop")!;
  assert.equal(pop.hidden, false);
  pop.querySelectorAll(".handoff-pop__item")[0]!.click();
  assert.deepEqual(calls.reattach[0], ["o1"]);

  // Reopen popover, Re-attach all, then Dismiss
  omitBtn.click();
  pop.querySelectorAll(".btn").find((b) => b.textContent.includes("Re-attach all"))!.click();
  assert.deepEqual(calls.reattach[1], ["o1", "o2"]);
  omitBtn.click();
  pop.querySelectorAll(".btn").find((b) => b.textContent.includes("Dismiss"))!.click();
  assert.deepEqual(calls.dismissHandoff, ["h1"]);
  assert.equal(pop.hidden, true);
});

test("approval card with directWrite warns and focuses Decline; multi-question ask card submits answers", async () => {
  const approval: RequestCard = {
    requestId: "req-dw",
    rowKey: "rk-t1",
    kind: "approval",
    status: "pending",
    actionable: true,
    title: "Run zotero-cli annotations create",
    detail: "zotero-cli annotations create --text 'log2'",
    directWrite: true,
    options: [
      { decision: "accept", label: "Allow once" },
      { decision: "decline", label: "Decline" },
    ],
    feedbackAllowed: false,
  };
  const ask: RequestCard = {
    requestId: "req-ask",
    rowKey: "rk-t2",
    kind: "question",
    status: "pending",
    actionable: true,
    dismissable: true,
    questions: [
      {
        id: "q1",
        header: "Scope",
        question: "Check supplement PDF?",
        options: [
          { label: "Yes, check Table S2", value: "yes" },
          { label: "Main text only", value: "no" },
        ],
        multiSelect: false,
        allowCustom: true,
        required: true,
      },
      {
        id: "q2",
        header: "Focus",
        question: "Which panels?",
        options: [
          { label: "Fig 3A", value: "3a" },
          { label: "Fig 3B", value: "3b" },
        ],
        multiSelect: true,
        allowCustom: false,
        required: true,
      },
    ],
  };
  const meta = new Map<string, RowMeta>([
    ["a1", { key: "rk-a1", at: "2026-12-19T12:00:00Z", origin: "zotero", anchorIds: [] }],
    ["req-dw", { key: "rk-t1", at: "2026-12-19T12:00:01Z", origin: "zotero", requestId: "req-dw", anchorIds: [] }],
    ["tool-2", { key: "rk-t2", at: "2026-12-19T12:00:02Z", origin: "zotero", requestId: "req-ask", anchorIds: [] }],
  ]);
  const events: ChatEvent[] = [
    { t: "turn_start", turn: "a1" },
    { t: "permission", turn: "a1", id: "req-dw", kind: "other", title: "Run zotero-cli annotations create", options: [] },
    { t: "tool", turn: "a1", id: "tool-2", title: "ask", kind: "other", status: "pending" },
  ];
  const { root, doc, calls, push } = await mountTest(
    baseView({ threadId: "t1", sync: "approval", events, meta, requests: [approval, ask] }),
  );

  // Direct-write warning & Decline has initial focus AFTER mount
  assert.match(root.querySelector(".perm__dw")!.textContent, /Direct library write: skips review and undo/);
  assert.equal(doc.activeElement?.textContent, "Decline");

  // Clicking approval option calls handle.respond(), NOT openT3()
  root.querySelector(".perm__opts")!.querySelectorAll(".btn").find((b) => b.textContent === "Allow once")!.click();
  assert.deepEqual(calls.respond, [{ requestId: "req-dw", answer: { decision: "accept" } }]);
  assert.equal(calls.openT3, 0);

  // Cross-app resolution collapses approval card to "Allowed once in T3"
  push(
    baseView({
      threadId: "t1",
      sync: "working",
      events,
      meta,
      requests: [{ ...approval, status: "resolved", actionable: false, resolvedDecision: "accept", resolvedWhere: "elsewhere" }, ask],
    }),
  );
  assert.ok(root.querySelector(".perm--done"), "resolved approval collapses");
  assert.match(root.querySelector(".perm--done")!.textContent, /Allowed once in T3/);

  // Multi-question ask card stepper + radiogroup + dedupe custom & multi-select
  const askEl = root.querySelector(".ask")!;
  assert.equal(askEl.querySelector(".ask__opts")!.getAttribute("role"), "radiogroup");
  assert.match(askEl.querySelector(".ask__step")!.textContent, /1 of 2/);
  askEl.querySelectorAll(".ask__opt")[0]!.click();
  askEl.querySelectorAll(".btn").find((b) => b.textContent === "Next")!.click();
  assert.match(askEl.querySelector(".ask__step")!.textContent, /2 of 2/);
  askEl.querySelectorAll(".ask__opt")[0]!.click();
  askEl.querySelectorAll(".ask__opt")[1]!.click();
  askEl.querySelectorAll(".btn").find((b) => b.textContent === "Submit answer")!.click();
  assert.deepEqual(calls.respond[1], {
    requestId: "req-ask",
    answer: { answers: { q1: "yes", q2: ["3a", "3b"] } },
  });

  // Resolved multi-question ask card shows all summaries + "(in T3)"
  push(
    baseView({
      threadId: "t1",
      sync: "synced",
      events,
      meta,
      requests: [
        { ...approval, status: "resolved", actionable: false, resolvedDecision: "accept", resolvedWhere: "elsewhere" },
        { ...ask, status: "resolved", actionable: false, resolvedWhere: "elsewhere", answers: { q1: ["yes"], q2: ["3a", "3b"] } },
      ],
    }),
  );
  const doneAsk = root.querySelector(".ask--done")!;
  assert.match(doneAsk.textContent, /Check supplement PDF\?/);
  assert.match(doneAsk.textContent, /yes \(in T3\)/);
  assert.match(doneAsk.textContent, /Which panels\?/);
  assert.match(doneAsk.textContent, /3a, 3b \(in T3\)/);
});

test("context strip shows active attachments only and Inspect exact outgoing message lives in header menu", async () => {
  const chips: ContextChip[] = [
    { id: "c1", kind: "reader", label: "Bell 2024 · p.6", auto: true, pinned: false, ref: { libraryID: 1, itemKey: "BELL24", pageLabel: "6" } },
    { id: "c2", kind: "item", label: "Smith 2021", auto: false, pinned: true, ref: { libraryID: 1, itemKey: "SMITH21" } },
    { id: "c3", kind: "selection", label: "Selection", auto: true, pinned: false, text: "log2-normalized counts", repeat: true, ref: { libraryID: 1, itemKey: "BELL24", pageLabel: "4" } },
    { id: "c4", kind: "area", label: "Fig 3B", auto: false, pinned: false, image: { mime: "image/png", data: "AAAA" }, ref: { libraryID: 1, itemKey: "BELL24", pageLabel: "6" } },
  ];
  const { root, calls } = await mountTest(baseView({ threadId: "t1", sync: "synced" }), {
    chips,
    t3AutoAttach: true,
    composeText: "[ROUTING 1:BELL24]\nContext: Fig 3B",
  });
  const strip = root.querySelector(".cstrip")!;
  assert.equal(strip.hidden, false);
  assert.match(strip.textContent, /Other: Smith 2021/);
  assert.doesNotMatch(strip.textContent, /Sending now/);
  assert.doesNotMatch(strip.textContent, /In thread/);
  assert.doesNotMatch(strip.textContent, /Preview exact message/);
  assert.ok(strip.querySelector(".thumb__pg"), "thumbnail page badge rendered");

  // Header ⋯ → Inspect exact outgoing message opens read-only modal
  root.querySelector(".hd__more")!.click();
  root.querySelector(".hd__menu-inspect")!.click();
  await new Promise((r) => setTimeout(r, 0));
  const modal = root.querySelector(".ro-modal")!;
  assert.ok(modal, "read-only modal opened");
  assert.match(modal.querySelector(".ro-modal__pre")!.textContent, /\[ROUTING 1:BELL24\]/);
  assert.equal(calls.compose.length, 1);
});

test("Load earlier preserves scroll position instead of snapping to bottom (Opus Minor #6)", async () => {
  const initialEvents: ChatEvent[] = [
    { t: "user", id: "u2", text: "Question 2", chips: [] },
    { t: "turn_start", turn: "a2" },
    { t: "text", turn: "a2", delta: "Answer 2" },
    { t: "turn_end", turn: "a2", stop: "end_turn" },
  ];
  const { root, push } = await mountTest(
    baseView({ threadId: "t1", sync: "synced", hasMoreHistory: true, events: initialEvents }),
  );
  const feedEl = root.querySelector(".feed")!;
  const inner = root.querySelector(".feed__inner")!;
  feedEl.setScrollHeightFn(() => inner.querySelectorAll(".msg").length * 200);
  // Reader scrolled up near top of current window
  feedEl.scrollTop = 120;
  feedEl.dispatchEvent(new FakeEvent("wheel", { deltaY: -50 }));

  const prepended: ChatEvent[] = [
    { t: "user", id: "u1", text: "Question 1", chips: [] },
    { t: "turn_start", turn: "a1" },
    { t: "text", turn: "a1", delta: "Answer 1" },
    { t: "turn_end", turn: "a1", stop: "end_turn" },
    ...initialEvents,
  ];
  push(baseView({ threadId: "t1", sync: "synced", hasMoreHistory: false, events: prepended }));
  // Added 2 messages (200px each = +400px height delta), scrollTop should move from 120 -> 520!
  assert.equal(feedEl.scrollTop, 520);
});

test("T3_STYLES respects Gecko 140 perf rules (no backdrop-filter on feed items, no local pill)", () => {
  assert.ok(STYLES.includes(T3_STYLES.slice(0, 60)), "T3_STYLES concatenated into STYLES");
  assert.doesNotMatch(T3_STYLES, /data-t3="local"/, "no local sync pill state");
  // backdrop-filter only allowed on floating menus (.hd__menu, .bg-rail__menu)
  const bfLines = T3_STYLES.split("\n").filter((l) => l.includes("backdrop-filter"));
  for (const line of bfLines) {
    assert.doesNotMatch(line, /\.(ask|perm|handoff-div|day-div)\b/);
  }
  // Verify no custom non-composited @keyframes added in T3_STYLES
  assert.doesNotMatch(T3_STYLES, /@keyframes\s+/);
});

test("streaming deltas do not recreate user bubbles, dividers, or active ask custom input", async () => {
  const ask: RequestCard = {
    requestId: "req-stream-ask",
    rowKey: "rk-t-ask",
    kind: "question",
    status: "pending",
    actionable: true,
    dismissable: false,
    questions: [
      {
        id: "q1",
        header: "Note",
        question: "Any extra details?",
        options: [{ label: "None", value: "none" }],
        multiSelect: true,
        allowCustom: true,
        required: true,
      },
    ],
  };
  const meta = new Map<string, RowMeta>([
    ["u1", { key: "rk-u1", at: "2026-12-19T12:00:00Z", origin: "zotero", anchorIds: [] }],
    [
      "a1",
      {
        key: "rk-a1",
        at: "2026-12-21T12:00:00Z",
        origin: "zotero",
        handoffId: "h1",
        anchorIds: [],
        attribution: { instanceId: "inst-claude", driver: "claudeAgent", model: "claude-opus-5.5", basis: "reported" },
      },
    ],
    ["tool-ask", { key: "rk-t-ask", at: "2026-12-21T12:00:01Z", origin: "zotero", requestId: "req-stream-ask", anchorIds: [] }],
  ]);
  const baseEvents: ChatEvent[] = [
    { t: "user", id: "u1", text: "Check Fig 2", chips: [] },
    { t: "turn_start", turn: "a1" },
    { t: "text", turn: "a1", delta: "Start" },
    { t: "tool", turn: "a1", id: "tool-ask", title: "ask", kind: "other", status: "pending" },
  ];
  const { root, doc, push } = await mountTest(
    baseView({ threadId: "t1", sync: "working", events: baseEvents, meta, requests: [ask] }),
  );
  const userEl = root.querySelector(".msg--user")!;
  const dayDiv = root.querySelector(".day-div")!;
  const handoffDiv = root.querySelector(".handoff-div")!;
  const customInput = root.querySelector(".ask__custom")!.querySelector(".input")!;
  customInput.value = "My partial answer";
  customInput.dispatchEvent(new FakeEvent("input"));
  customInput.focus();

  // Stream a sibling delta token
  push(
    baseView({
      threadId: "t1",
      sync: "working",
      events: [...baseEvents, { t: "text", turn: "a1", delta: " more text" }],
      meta,
      requests: [ask],
    }),
  );

  assert.strictEqual(root.querySelector(".msg--user"), userEl, "user bubble DOM node preserved");
  assert.strictEqual(root.querySelector(".day-div"), dayDiv, "day divider DOM node preserved");
  assert.strictEqual(root.querySelector(".handoff-div"), handoffDiv, "handoff divider DOM node preserved");
  assert.strictEqual(root.querySelector(".ask__custom")!.querySelector(".input"), customInput, "ask custom input DOM node preserved");
  assert.strictEqual(doc.activeElement, customInput, "focus preserved in ask custom input");
  assert.equal(customInput.value, "My partial answer", "draft text preserved in ask custom input");
});

test("handoff notice renders single handoff-div without Unknown model or duplicate notice box", async () => {
  const meta = new Map<string, RowMeta>([
    [
      "notice-1",
      {
        key: "rk-h1",
        at: "2026-12-20T10:00:00Z",
        origin: "zotero",
        handoffId: "h-null",
        anchorIds: [],
        attribution: { instanceId: "inst-codex", driver: "codex", model: null, basis: "unknown" },
      },
    ],
    [
      "rk-h1",
      {
        key: "rk-h1",
        at: "2026-12-20T10:00:00Z",
        origin: "zotero",
        handoffId: "h-null",
        anchorIds: [],
        attribution: { instanceId: "inst-codex", driver: "codex", model: null, basis: "unknown" },
      },
    ],
  ]);
  const events: ChatEvent[] = [
    { t: "notice", level: "info", message: "Switched to Codex" },
  ];
  const { root } = await mountTest(baseView({ threadId: "t1", sync: "synced", events, meta }));
  assert.equal(root.querySelectorAll(".handoff-div").length, 1, "only one handoff divider rendered");
  assert.equal(root.querySelector(".notice"), null, "no duplicate notice box rendered");
  assert.doesNotMatch(root.querySelector(".handoff-div")!.textContent, /Unknown model/i);
  assert.match(root.querySelector(".handoff-div")!.textContent, /Codex/);
});

test("approval feedbackAllowed sends feedback and acceptAlways opens T3 link instead of respond", async () => {
  const approval: RequestCard = {
    requestId: "req-fb",
    rowKey: "rk-fb",
    kind: "approval",
    status: "pending",
    actionable: true,
    title: "Write note",
    directWrite: false,
    feedbackAllowed: true,
    options: [
      { decision: "accept", label: "Allow once" },
      { decision: "acceptAlways", label: "Allow always" },
      { decision: "decline", label: "Decline" },
    ],
  };
  const meta = new Map<string, RowMeta>([
    ["a1", { key: "rk-a1", at: "2026-12-20T10:00:00Z", origin: "zotero", anchorIds: [] }],
    ["req-fb", { key: "rk-fb", at: "2026-12-20T10:00:01Z", origin: "zotero", requestId: "req-fb", anchorIds: [] }],
  ]);
  const events: ChatEvent[] = [
    { t: "turn_start", turn: "a1" },
    { t: "permission", turn: "a1", id: "req-fb", kind: "other", title: "Write note", options: [] },
  ];
  const { root, calls } = await mountTest(baseView({ threadId: "t1", sync: "approval", events, meta, requests: [approval] }));

  // acceptAlways renders quiet link calling openT3, never respond
  const alwaysLink = root.querySelector(".perm__always")!;
  assert.match(alwaysLink.textContent, /Set permanent rules in T3/);
  alwaysLink.click();
  assert.equal(calls.openT3, 1);
  assert.equal(calls.respond.length, 0);

  // Decline with feedback
  const fbInput = root.querySelector(".perm__feedback")!.querySelector(".input")!;
  fbInput.value = "Only edit page 4";
  fbInput.dispatchEvent(new FakeEvent("input"));
  root.querySelector(".perm__opts")!.querySelectorAll(".btn").find((b) => b.textContent === "Decline")!.click();
  assert.deepEqual(calls.respond, [{ requestId: "req-fb", answer: { decision: "decline", feedback: "Only edit page 4" } }]);
});

test("ask card deduplicates multi-select and custom answer values", async () => {
  const ask: RequestCard = {
    requestId: "req-dedupe",
    rowKey: "rk-d",
    kind: "question",
    status: "pending",
    actionable: true,
    dismissable: false,
    questions: [
      {
        id: "q1",
        header: "Panels",
        question: "Pick panels",
        options: [{ label: "Fig 3A", value: "3a" }],
        multiSelect: true,
        allowCustom: true,
        required: true,
      },
    ],
  };
  const meta = new Map<string, RowMeta>([
    ["a1", { key: "rk-a1", at: "2026-12-20T10:00:00Z", origin: "zotero", anchorIds: [] }],
    ["req-dedupe", { key: "rk-d", at: "2026-12-20T10:00:01Z", origin: "zotero", requestId: "req-dedupe", anchorIds: [] }],
  ]);
  const events: ChatEvent[] = [
    { t: "turn_start", turn: "a1" },
    { t: "tool", turn: "a1", id: "req-dedupe", title: "ask", kind: "other", status: "pending" },
  ];
  const { root, calls } = await mountTest(baseView({ threadId: "t1", sync: "approval", events, meta, requests: [ask] }));

  root.querySelector(".ask__opt")!.click();
  const custom = root.querySelector(".ask__custom")!.querySelector(".input")!;
  custom.value = "3a";
  custom.dispatchEvent(new FakeEvent("input"));
  root.querySelectorAll(".btn").find((b) => b.textContent === "Submit answer")!.click();
  assert.deepEqual(calls.respond, [{ requestId: "req-dedupe", answer: { answers: { q1: ["3a"] } } }]);
});

test("T3Picker guards Escape during IME composition and supports Arrow roving on tabs", async () => {
  const { root, doc } = await mountTest(baseView({ threadId: "t1", sync: "synced" }));
  root.querySelector(".pick--model")!.click();
  const menu = root.querySelector(".mdd--t3")!;
  assert.equal(menu.hidden, false);

  // Escape during IME composition does NOT close picker
  menu.dispatchEvent(new FakeEvent("keydown", { key: "Escape", isComposing: true }));
  assert.equal(menu.hidden, false);
  menu.dispatchEvent(new FakeEvent("keydown", { key: "Escape", keyCode: 229 }));
  assert.equal(menu.hidden, false);

  // ArrowRight switches tab and moves focus to Claude tab
  const firstTab = menu.querySelectorAll(".mdd__ptab")[0]!;
  firstTab.focus();
  firstTab.dispatchEvent(new FakeEvent("keydown", { key: "ArrowRight" }));
  assert.equal(doc.activeElement?.textContent, "Claude");
  assert.equal(doc.activeElement?.getAttribute("aria-selected"), "true");

  // Real Escape closes picker and restores focus to trigger button
  menu.dispatchEvent(new FakeEvent("keydown", { key: "Escape" }));
  assert.equal(menu.hidden, true);
  assert.equal(doc.activeElement, root.querySelector(".pick--model"));
});

test("BackgroundRail Escape closes multi-paper menu and restores focus", async () => {
  const { root, doc, pushBg } = await mountTest(baseView({ paperKey: "1:BELL24" }));
  pushBg([
    { paperKey: "1:KOV23", title: "Kovacs 2023", threadId: "t1", state: "working" },
    { paperKey: "1:SMI21", title: "Smith 2021", threadId: "t2", state: "approval" },
  ]);
  const rail = root.querySelector(".bg-rail")!;
  rail.querySelector(".bg-rail__act")!.click();
  assert.equal(root.querySelector(".bg-rail__menu")!.hidden, false);
  rail.dispatchEvent(new FakeEvent("keydown", { key: "Escape" }));
  assert.equal(root.querySelector(".bg-rail__menu")!.hidden, true);
  assert.equal(doc.activeElement, rail.querySelector(".bg-rail__act"));
});

test("Load earlier disables button with Loading… while in flight and enterToSend false requires mod+Enter", async () => {
  let resolveEarlier!: () => void;
  const earlierPromise = new Promise<void>((r) => { resolveEarlier = r; });
  const { root, calls } = await mountTest(
    baseView({ threadId: "t1", sync: "synced", hasMoreHistory: true }),
    { earlierPromise, enterToSend: false },
  );
  const btn = root.querySelector(".earlier-bar")!.querySelector(".btn")!;
  btn.click();
  btn.click();
  assert.equal(btn.disabled, true);
  assert.equal(btn.textContent, "Loading…");
  assert.equal(calls.earlier, 1, "double-click blocked while loading");
  resolveEarlier();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(btn.disabled, false);
  assert.equal(btn.textContent, "Load earlier messages");

  // Plain Enter does not send when enterToSend is false
  const input = root.querySelector(".cin")!;
  input.value = "Question";
  input.dispatchEvent(new FakeEvent("input"));
  input.dispatchEvent(new FakeEvent("keydown", { key: "Enter" }));
  assert.equal(calls.send.length, 0);
  input.dispatchEvent(new FakeEvent("keydown", { key: "Enter", metaKey: true }));
  assert.equal(calls.send.length, 1);
});

test("effectiveChips prefers live page label over stale draft chip and failed send preserves chip overrides", async () => {
  const readerChip: ContextChip = {
    id: "r-bell",
    kind: "reader",
    label: "Bell 2024 · p.9",
    auto: true,
    pinned: false,
    ref: { libraryID: 1, itemKey: "BELL24", pageLabel: "9" },
  };
  const staleDraftChip: ContextChip = {
    id: "c-live",
    kind: "selection",
    label: "Quote · p.2",
    text: "normalized values",
    auto: true,
    pinned: false,
    ref: { libraryID: 1, itemKey: "BELL24", pageLabel: "2" },
  };
  const liveChip: ContextChip = {
    id: "c-live",
    kind: "selection",
    label: "Quote · p.9",
    text: "normalized values",
    auto: true,
    pinned: false,
    ref: { libraryID: 1, itemKey: "BELL24", pageLabel: "9" },
  };
  const { root, calls } = await mountTest(
    baseView({
      threadId: "t1",
      sync: "synced",
      draft: { revision: 1, text: "Ask", chips: [staleDraftChip] },
    }),
    { chips: [readerChip, liveChip], t3AutoAttach: true, sendRejects: true },
  );
  assert.match(root.querySelector(".cstrip")!.textContent, /p\.9/, "live page label wins over stale draft chip");

  // Remove live chip, fail send -> chip remains removed (not cleared on rejected send)
  root.querySelector(".chip__x")!.click();
  const input = root.querySelector(".cin")!;
  input.value = "Ask";
  root.querySelector(".send")!.click();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.send.length, 1);
  assert.equal(calls.send[0]!.chips.some((c) => c.id === "c-live"), false, "removed chip excluded from failed send");
  assert.equal(root.querySelector(".cstrip")!.hidden, true, "removed chip stays removed after failed send");
});

test("acquire failure shows paper title and Offline status, and both Retry and header status retry acquire", async () => {
  // Center Retry button retries acquire
  const first = await mountTest(baseView(), {
    paperTitle: "Attention Is All You Need",
    acquireFailCount: 1,
    acquireError: { code: "offline", message: "T3 disconnected", retryable: true },
  });
  const statBtn1 = first.root.querySelector(".t3stat")!;
  assert.equal(first.getAcquireCalls(), 1);
  assert.equal(statBtn1.dataset.t3, "offline");
  assert.match(statBtn1.textContent, /Offline/);
  assert.doesNotMatch(statBtn1.textContent, /Ready/);
  assert.match(first.root.querySelector(".hd__paper")!.textContent, /Attention Is All You Need/);
  assert.match(first.root.querySelector(".empty__hint")!.textContent, /T3 disconnected/);

  const retryBtn = first.root.querySelector(".empty")!.querySelectorAll(".btn").find((b) => b.textContent === "Retry")!;
  retryBtn.click();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(first.getAcquireCalls(), 2);
  assert.equal(first.root.querySelector(".t3stat")!.dataset.t3, "idle");
  assert.match(first.root.textContent, /Reading Bell et al\. 2024/);

  // Header Offline status button also retries acquire
  const second = await mountTest(baseView(), {
    paperTitle: "Deep Residual Learning",
    acquireFailCount: 1,
    acquireError: { code: "offline", message: "T3 disconnected", retryable: true },
  });
  const statBtn2 = second.root.querySelector(".t3stat")!;
  assert.equal(second.getAcquireCalls(), 1);
  assert.equal(statBtn2.dataset.t3, "offline");
  assert.match(second.root.querySelector(".hd__paper")!.textContent, /Deep Residual Learning/);

  statBtn2.click();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(second.getAcquireCalls(), 2);
  assert.equal(second.root.querySelector(".t3stat")!.dataset.t3, "idle");
  assert.match(second.root.textContent, /Reading Bell et al\. 2024/);
});

test("inline handoff divider popover formats provider names and deduplicates page labels", async () => {
  const mixedOmitted: readonly OmittedAttachment[] = [
    {
      id: "o-unavail",
      handoffId: "h-mix",
      label: "Figure crop",
      kind: "area",
      fromLabel: "claudeAgent",
      toLabel: "codex",
      state: "unavailable",
    },
    {
      id: "o-dup",
      handoffId: "h-mix",
      label: "Figure 2 · right · p.4",
      kind: "area",
      pageLabel: "4",
      fromLabel: "claudeAgent",
      toLabel: "codex",
      state: "omitted",
    },
  ];
  const meta = new Map<string, RowMeta>([
    [
      "a1",
      {
        key: "rk-h-mix",
        at: "2026-12-20T12:00:00Z",
        origin: "zotero",
        handoffId: "h-mix",
        anchorIds: [],
        attribution: { instanceId: "inst-codex", driver: "codex", model: "gpt-6.3-astra", effort: "medium", basis: "reported" },
      },
    ],
  ]);
  const events: ChatEvent[] = [
    { t: "turn_start", turn: "a1" },
    { t: "text", turn: "a1", delta: "Switched" },
    { t: "turn_end", turn: "a1", stop: "end_turn" },
  ];
  const { root } = await mountTest(baseView({ threadId: "t1", sync: "synced", events, meta, omitted: mixedOmitted }));
  assert.equal(root.querySelector(".handoff-warn"), null, "no permanent dock banner");
  const div = root.querySelector(".handoff-div")!;
  assert.match(div.textContent, /Switched to .* · 1 figure omitted/);
  div.querySelector(".handoff-div__omit")!.click();
  const pop = div.querySelector(".handoff-pop")!;
  assert.equal(pop.hidden, false);
  assert.match(pop.textContent, /Not carried from Claude to Codex \(T3\)/);
  assert.doesNotMatch(pop.textContent, /claudeAgent/);
  assert.doesNotMatch(pop.textContent, /p\.4 · p\.4/);
  assert.match(pop.querySelectorAll(".handoff-pop__item")[0]!.textContent, /Figure crop/);
  assert.match(pop.querySelectorAll(".handoff-pop__item")[0]!.textContent, /Unavailable/);
  assert.match(pop.querySelectorAll(".handoff-pop__item")[1]!.textContent, /Figure 2 · right · p\.4/);
  const actionBtn = pop.querySelector(".handoff-pop__acts")!.querySelector(".btn")!;
  assert.equal(actionBtn.textContent, "Re-attach");
});
