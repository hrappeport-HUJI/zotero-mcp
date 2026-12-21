// Notebook Margin (0.18.0.15) UI tests: NotebookEchoBar, InlineNoteCard, `⋯ → Draft vault note…`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ChatEvent, ContextChip, PanelHost, PanelSettings, ZoteroRef } from "../../src/types.ts";
import type {
  Draft,
  Intent,
  NotebookLookupResult,
  NotebookMatch,
  NotebookNoteProposal,
  NotebookSendResult,
  PaperHandle,
  ProviderChoice,
  ReadingPort,
  ReadingView,
  RowMeta,
} from "../../src/t3/contracts.ts";
import { withDefaults } from "../../src/zotero/defaults.ts";
import { mountReading } from "../../src/ui/t3-chat.ts";
import { initEnv } from "../../src/ui/dom.ts";
import { InlineNoteCard, NotebookEchoBar } from "../../src/ui/t3-notebook-ui.ts";
import { T3_STYLES } from "../../src/ui/styles-t3.ts";

// ───────────────────────────── Minimal Fake DOM (as in t3-redesign-ui.test.ts) ─────────────────────────────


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

// ───────────────────────────── Notebook fixtures ─────────────────────────────

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const READER_A: ContextChip = {
  id: "r1", kind: "reader", label: "Bell 2024 · p.4", auto: true, pinned: false,
  ref: { libraryID: 1, itemKey: "BELL24", attachmentKey: "PDF00001", pageIndex: 3, pageLabel: "4" },
};
const READER_B: ContextChip = {
  id: "r2", kind: "reader", label: "Other 2023 · p.1", auto: true, pinned: false,
  ref: { libraryID: 1, itemKey: "OTHER23", attachmentKey: "PDF00002", pageIndex: 0, pageLabel: "1" },
};

function makeMatch(over: Partial<NotebookMatch> & { title: string; relativePath: string }, log: string[] = []): NotebookMatch {
  return {
    schema: "literature",
    excerpt: "",
    links: [],
    matchedBy: "doi",
    open: () => log.push(`open:${over.relativePath}`),
    openLink: (t: string) => log.push(`link:${t}`),
    ...over,
  };
}

const PROPOSAL: NotebookNoteProposal = {
  schema: "literature_note_v1",
  title: "Persisters survive by dormancy, not resistance",
  epistemicStatus: "supported",
  targetDir: "Library/Literature",
  why: "The paper's Fig 2 separates the two mechanisms.",
  tags: ["persistence", "#dormancy"],
  links: ["Dormancy and tolerance", "Lag time"],
  body: "Line one of the draft.\nLine two of the draft.\nLine three is only visible when expanded.",
};

function sendResult(id: string, openCount: number, log: string[] = []): NotebookSendResult {
  return {
    id,
    filename: `${id}.md`,
    relativePath: `Review/${id}.md`,
    openReviewCount: openCount,
    open: () => log.push(`obsidian:${id}`),
  };
}

const ROW_KEY = "rk-a1";
const ASSIST_EVENTS: ChatEvent[] = [
  { t: "user", id: "u1", text: "Summarize", chips: [] },
  { t: "turn_start", turn: "a1" },
  { t: "text", turn: "a1", delta: "Here is a summary." },
  { t: "turn_end", turn: "a1", stop: "end_turn" },
];
function assistMeta(extra: Partial<RowMeta> = {}): Map<string, RowMeta> {
  return new Map<string, RowMeta>([
    ["u1", { key: "rk-u1", messageId: "u1", at: "2026-12-20T10:00:00Z", origin: "zotero", anchorIds: [] }],
    ["a1", { key: ROW_KEY, at: "2026-12-20T10:00:05Z", origin: "zotero", anchorIds: [], ...extra }],
  ]);
}

interface NbOpts {
  lookupNotebook?: (ref: ZoteroRef) => Promise<NotebookLookupResult | null>;
  sendNoteToReview?: (ref: ZoteroRef, p: NotebookNoteProposal) => Promise<NotebookSendResult>;
  formatNoteMarkdown?: (ref: ZoteroRef, p: NotebookNoteProposal) => Promise<string>;
}

async function mountNb(initial: ReadingView, opts: NbOpts = {}) {
  const doc = new FakeDocument();
  const copied: string[] = [];
  (doc.defaultView.navigator as { clipboard: { writeText(t: string): Promise<void> } }).clipboard.writeText = async (t: string) => {
    copied.push(t);
  };
  const root = new FakeShadowRoot(doc);
  let chips: ContextChip[] = [READER_A];
  const settings: PanelSettings = withDefaults({ uiLanguage: "en" });
  let currentView = initial;
  const watchers = new Set<(v: ReadingView) => void>();
  const contextListeners = new Set<() => void>();
  const calls = {
    draft: [] as Draft[],
    send: [] as Intent[],
    lookup: [] as ZoteroRef[],
    sendNote: [] as Array<{ ref: ZoteroRef; proposal: NotebookNoteProposal }>,
  };
  const handle = {
    paperKey: initial.paperKey,
    watch: (cb: (v: ReadingView) => void) => {
      watchers.add(cb);
      cb(currentView);
      return () => watchers.delete(cb);
    },
    draft: (d: Draft) => {
      calls.draft.push(d);
      currentView = { ...currentView, draft: d };
    },
    async send(intent: Intent) {
      calls.send.push(intent);
      return { messageId: "m-new", threadId: "t1" };
    },
    async compose(intent: Intent) { return { text: intent.text, chips: [] }; },
    async marks() { return { done: [], skipped: [] }; },
    release() {},
  } as unknown as PaperHandle;
  for (const k of ["retryDelivery", "abandon", "select", "interrupt", "respond", "earlier", "reconnect", "openT3", "reattach", "dismissHandoff", "relink", "correct", "agentFilter"]) {
    (handle as unknown as Record<string, unknown>)[k] = async () => {};
  }
  const port: ReadingPort = {
    acquire: async () => handle,
    background: () => () => {},
    openPaper: async () => {},
    onReveal: () => () => {},
    ...(opts.lookupNotebook
      ? { lookupNotebook: (ref: ZoteroRef) => { calls.lookup.push(ref); return opts.lookupNotebook!(ref); } }
      : {}),
    ...(opts.sendNoteToReview
      ? {
          sendNoteToReview: (ref: ZoteroRef, proposal: NotebookNoteProposal) => {
            calls.sendNote.push({ ref, proposal });
            return opts.sendNoteToReview!(ref, proposal);
          },
        }
      : {}),
    ...(opts.formatNoteMarkdown ? { formatNoteMarkdown: opts.formatNoteMarkdown } : {}),
  };
  const host = {
    currentContext: () => chips,
    onContextChange: (cb: () => void) => {
      contextListeners.add(cb);
      return () => contextListeners.delete(cb);
    },
    dropChips: async () => [],
    search: async () => [],
    open: async () => {},
    saveFile: async () => null,
    saveNote: async () => ({ noteKey: "N1", itemKey: "BELL24", uri: "zotero://note/1" }),
    theme: () => "light" as const,
    onThemeChange: () => () => {},
    getSettings: () => settings,
    setSettings: async () => {},
    onSettingsChange: () => () => {},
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
    copied,
    push(next: ReadingView) {
      currentView = next;
      for (const cb of watchers) cb(next);
    },
    setChips(next: ContextChip[]) {
      chips = next;
      for (const cb of contextListeners) cb();
    },
  };
}

const byText = (root: FakeEl, sel: string, text: string) =>
  root.querySelectorAll(sel).find((b) => b.textContent.includes(text)) ?? null;

// ───────────────────────────── Tests ─────────────────────────────

test("unconfigured (Trial): no lookupNotebook/sendNoteToReview → no echo bar, no Draft menu item, no Send button", async () => {
  const ctx = await mountNb(makeView({ events: ASSIST_EVENTS, meta: assistMeta({ noteProposal: PROPOSAL }) }));
  const echo = ctx.root.querySelector(".nb-echo")!;
  assert.ok(echo);
  assert.equal(echo.hidden, true);
  assert.equal(echo.textContent, "");
  ctx.root.querySelector(".hd__more")!.click();
  assert.equal(ctx.root.querySelector(".hd__menu-note"), null);
  assert.ok(!ctx.root.querySelector(".hd__menu")!.textContent.includes("Draft vault note"));
  // A proposal still renders (Copy Markdown works offline), but never offers Send to Review.
  const card = ctx.root.querySelector(".inote")!;
  assert.equal(card.hidden, false);
  assert.equal(ctx.root.querySelector(".inote__send"), null);
  assert.ok(ctx.root.querySelector(".inote__copy"));
  ctx.root.querySelector(".inote__copy")!.click();
  await flush();
  assert.deepEqual(ctx.copied, [`# ${PROPOSAL.title}\n\n${PROPOSAL.body}`]);
});

test("echo bar stays hidden for 0 matches and on lookup failure (vault offline)", async () => {
  const empty = await mountNb(makeView(), { lookupNotebook: async () => ({ matches: [], openReviewCount: 0 }) });
  assert.equal(empty.calls.lookup.length, 1);
  assert.equal(empty.root.querySelector(".nb-echo")!.hidden, true);

  const failing = await mountNb(makeView(), { lookupNotebook: async () => { throw new Error("ENOENT: vault missing"); } });
  assert.equal(failing.root.querySelector(".nb-echo")!.hidden, true);
  assert.equal(failing.root.querySelector(".inlineerr")!.hidden, true, "no alarming error banner");
  assert.ok(!failing.root.textContent.includes("ENOENT"));
});

test("echo bar expands with badge, title, excerpt, ≤4 wikilink chips, Open, and Discuss prefill (never sends)", async () => {
  const log: string[] = [];
  const matches = [
    makeMatch({
      title: "Persistence is <img src=x onerror=alert(1)> dormancy",
      relativePath: "Library/Literature/bell-2024.md",
      excerpt: "Tolerant cells are dormant, not resistant.",
      links: ["Dormancy", "Lag time", "Tolerance", "ppGpp", "Fifth link"],
    }, log),
    makeMatch({ title: "Idea: lag predicts survival", relativePath: "Library/Ideas/lag.md", schema: "idea" }, log),
  ];
  const ctx = await mountNb(makeView(), { lookupNotebook: async () => ({ matches, openReviewCount: 1 }) });
  const echo = ctx.root.querySelector(".nb-echo")!;
  assert.equal(echo.hidden, false);
  const toggle = echo.querySelector(".nb-echo__toggle")!;
  assert.match(toggle.textContent, /In your notebook/);
  assert.match(toggle.textContent, /2 notes/);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(echo.querySelector(".nb-echo__list"), null);

  toggle.click();
  const t2 = echo.querySelector(".nb-echo__toggle")!;
  assert.equal(t2.getAttribute("aria-expanded"), "true");
  const items = echo.querySelectorAll(".nb-echo__item");
  assert.equal(items.length, 2);
  assert.equal(items[0]!.querySelector(".nb-echo__badge")!.textContent, "Literature");
  assert.equal(items[1]!.querySelector(".nb-echo__badge")!.textContent, "Idea");
  // XSS: the title is a text node, never parsed markup
  assert.equal(items[0]!.querySelector(".nb-echo__title")!.textContent, matches[0]!.title);
  assert.equal(items[0]!.querySelector("img"), null);
  assert.equal(items[0]!.querySelector(".nb-echo__excerpt")!.textContent, "Tolerant cells are dormant, not resistant.");
  assert.equal(items[1]!.querySelector(".nb-echo__excerpt"), null, "empty excerpt omitted");
  const links = items[0]!.querySelectorAll(".nb-echo__link");
  assert.deepEqual(links.map((l) => l.textContent), ["[[Dormancy]]", "[[Lag time]]", "[[Tolerance]]", "[[ppGpp]]"]);
  links[1]!.click();
  items[0]!.querySelector(".nb-echo__open")!.click();
  assert.deepEqual(log, ["link:Lag time", "open:Library/Literature/bell-2024.md"]);

  // Discuss with note: prefill into empty composer, focus, save draft, no send
  const input = ctx.root.querySelector(".cin")!;
  items[1]!.querySelector(".nb-echo__discuss")!.click();
  assert.equal(
    input.value,
    'Regarding my note "Idea: lag predicts survival"\n\nHow does the evidence in this paper support, complicate, or leave this unresolved?',
  );
  assert.equal(ctx.doc.activeElement, input);
  assert.equal(ctx.calls.draft.at(-1)!.text, input.value);
  assert.equal(ctx.calls.send.length, 0);

  // With an existing draft: appended, user text preserved
  input.value = "My own question";
  echo.querySelectorAll(".nb-echo__item")[0]!.querySelector(".nb-echo__discuss")!.click();
  assert.ok(input.value.startsWith("My own question\n\nRegarding my note \"Persistence is"));
  assert.ok(input.value.includes(': "Tolerant cells are dormant, not resistant."'));
  assert.equal(ctx.calls.send.length, 0);
});

test("single match summary shows its title; new match set collapses the list", () => {
  const doc = new FakeDocument();
  initEnv(new FakeShadowRoot(doc) as unknown as ShadowRoot);
  const bar = new NotebookEchoBar({ onDiscuss: () => {} });
  const el = bar.el as unknown as FakeEl;
  bar.update([]);
  assert.equal(el.hidden, true);
  bar.update([makeMatch({ title: "Only note", relativePath: "a.md" })]);
  assert.match(el.querySelector(".nb-echo__sum")!.textContent, /^Only note$/);
  el.querySelector(".nb-echo__toggle")!.click();
  assert.ok(el.querySelector(".nb-echo__list"));
  bar.update([makeMatch({ title: "Only note", relativePath: "a.md" })]);
  assert.ok(el.querySelector(".nb-echo__list"), "same set keeps it open");
  bar.update([makeMatch({ title: "Other", relativePath: "b.md" })]);
  assert.equal(el.querySelector(".nb-echo__list"), null, "a different set collapses");
  bar.update([]);
  assert.equal(el.hidden, true);
});

test("rapid paper switch ignores a stale lookupNotebook resolution", async () => {
  const pending = new Map<string, ReturnType<typeof deferred<NotebookLookupResult | null>>>();
  const ctx = await mountNb(makeView(), {
    lookupNotebook: (ref) => {
      const d = deferred<NotebookLookupResult | null>();
      pending.set(ref.itemKey!, d);
      return d.promise;
    },
  });
  ctx.setChips([READER_B]);
  await flush();
  assert.deepEqual(ctx.calls.lookup.map((r) => r.itemKey), ["BELL24", "OTHER23"]);
  pending.get("OTHER23")!.resolve({ matches: [makeMatch({ title: "Note on Other", relativePath: "o.md" })], openReviewCount: 0 });
  await flush();
  pending.get("BELL24")!.resolve({ matches: [makeMatch({ title: "Stale Bell note", relativePath: "b.md" })], openReviewCount: 9 });
  await flush();
  const echo = ctx.root.querySelector(".nb-echo")!;
  assert.equal(echo.hidden, false);
  assert.match(echo.textContent, /Note on Other/);
  assert.ok(!echo.textContent.includes("Stale Bell note"));
});

test("InlineNoteCard in the feed: streaming → pending (badge, why, expand, 5-open hint) → send error → sent → Open in Obsidian; Copy Markdown", async () => {
  const log: string[] = [];
  let attempt = 0;
  const gate = deferred<void>();
  const ctx = await mountNb(makeView({ events: ASSIST_EVENTS, meta: assistMeta({ notePendingStream: true }) }), {
    lookupNotebook: async () => ({ matches: [], openReviewCount: 5 }),
    sendNoteToReview: async (_ref, p) => {
      attempt++;
      await gate.promise;
      if (attempt === 1) throw new Error("Review folder is read-only");
      return sendResult("P-0042", 6, log);
    },
    formatNoteMarkdown: async (_ref, p) => `---\nschema: ${p.schema}\n---\n# ${p.title}`,
  });
  const card = () => ctx.root.querySelector(".inote")!;
  assert.equal(card().hidden, false);
  assert.ok(card().classList.contains("inote--stream"));
  assert.match(card().textContent, /Drafting vault note…/);

  ctx.push(makeView({ events: ASSIST_EVENTS, meta: assistMeta({ noteProposal: PROPOSAL }) }));
  assert.ok(card().classList.contains("inote--pending"));
  assert.equal(card().querySelector(".inote__badge")!.textContent, "Literature");
  assert.equal(card().querySelector(".inote__title")!.textContent, PROPOSAL.title);
  assert.equal(card().querySelector(".inote__why")!.textContent, PROPOSAL.why);
  assert.equal(card().querySelector(".inote__hint")!.textContent, "Review has 5 open");
  assert.equal(card().querySelector(".inote__body")!.textContent, PROPOSAL.body);
  assert.match(card().querySelector(".inote__links")!.textContent, /\[\[Dormancy and tolerance\]\]/);
  assert.equal(card().querySelector(".inote__tags")!.textContent, "#persistence #dormancy");
  assert.equal(card().querySelector(".inote__err")!.hidden, true);

  const expand = card().querySelector(".inote__expand")!;
  assert.equal(expand.textContent, "Show full draft");
  assert.equal(expand.getAttribute("aria-expanded"), "false");
  expand.click();
  assert.equal(card().querySelector(".inote__expand")!.textContent, "Hide");
  assert.equal(card().querySelector(".inote__expand")!.getAttribute("aria-expanded"), "true");
  assert.ok(card().querySelector(".inote__body")!.classList.contains("inote__body--open"));

  // The 5-open hint is informational: Send stays enabled
  const send = card().querySelector(".inote__send")!;
  assert.equal(send.disabled, false);
  send.click();
  assert.equal(card().querySelector(".inote__send")!.disabled, true);
  assert.equal(card().querySelector(".inote__send")!.textContent, "Sending…");
  gate.resolve();
  await flush();
  const err = card().querySelector(".inote__err")!;
  assert.equal(err.hidden, false);
  assert.equal(err.getAttribute("role"), "alert");
  assert.match(err.textContent, /Review folder is read-only/);
  assert.equal(card().querySelector(".inote__send")!.disabled, false);
  assert.equal(card().querySelector(".inote__send")!.textContent, "Send to Review");

  card().querySelector(".inote__send")!.click();
  await flush();
  assert.equal(ctx.calls.sendNote.length, 2);
  assert.equal(ctx.calls.sendNote[1]!.ref.itemKey, "BELL24");
  assert.ok(card().classList.contains("inote--sent"));
  assert.match(card().textContent, /Sent to Review \(P-0042\)/);
  assert.equal(card().querySelector(".inote__send"), null);
  card().querySelector(".inote__open")!.click();
  assert.deepEqual(log, ["obsidian:P-0042"]);

  card().querySelector(".inote__copy")!.click();
  await flush();
  assert.deepEqual(ctx.copied, ["---\nschema: literature_note_v1\n---\n# " + PROPOSAL.title]);
  assert.equal(ctx.calls.send.length, 0, "nothing was sent to the agent");
});

test("InlineNoteCard unit: hidden when empty, idea badge, no hint under 5, copy failure shows inline error", async () => {
  const doc = new FakeDocument();
  initEnv(new FakeShadowRoot(doc) as unknown as ShadowRoot);
  const card = new InlineNoteCard({
    onSendToReview: async () => sendResult("P-1", 1),
    onCopyMarkdown: async () => { throw new Error("clipboard denied"); },
  });
  const el = card.el as unknown as FakeEl;
  card.update({});
  assert.equal(el.hidden, true);
  card.update({ proposal: { ...PROPOSAL, schema: "idea_v1", why: undefined, links: [], tags: [] }, openReviewCount: 4 });
  assert.equal(el.querySelector(".inote__badge")!.textContent, "Idea");
  assert.equal(el.querySelector(".inote__hint"), null);
  assert.equal(el.querySelector(".inote__why"), null);
  assert.equal(el.querySelector(".inote__meta"), null);
  el.querySelector(".inote__copy")!.click();
  await flush();
  assert.match(el.querySelector(".inote__err")!.textContent, /clipboard denied/);
  assert.equal(el.querySelector(".inote__err")!.hidden, false);
  card.update({ proposal: PROPOSAL, canSend: false });
  assert.equal(el.querySelector(".inote__send"), null, "canSend:false hides Send");
  assert.equal(el.querySelector(".inote__err")!.hidden, true, "new proposal clears the error");
  card.dispose();
});

test("⋯ → Draft vault note… only when configured; prefills composer without sending, preserving draft", async () => {
  const ctx = await mountNb(makeView({ draft: { revision: 1, text: "keep this", chips: [] } }), {
    sendNoteToReview: async () => sendResult("P-9", 1),
  });
  ctx.root.querySelector(".hd__more")!.click();
  const menu = ctx.root.querySelector(".hd__menu")!;
  const items = menu.querySelectorAll(".menu__item");
  const inspectIdx = items.findIndex((b) => b.classList.contains("hd__menu-inspect"));
  const noteIdx = items.findIndex((b) => b.classList.contains("hd__menu-note"));
  assert.ok(noteIdx > 0);
  assert.equal(noteIdx, inspectIdx + 1, "right below Inspect exact outgoing message");
  assert.match(items[noteIdx]!.textContent, /Draft vault note…/);
  // No extra header/composer buttons
  assert.equal(byText(ctx.root.querySelector(".hd")!, ".iconbtn", "Draft"), null);
  assert.equal(byText(ctx.root.querySelector(".ctools")!, "button", "Draft"), null);

  items[noteIdx]!.click();
  const input = ctx.root.querySelector(".cin")!;
  assert.equal(
    input.value,
    "keep this\n\nDraft a vault note for this paper (literature_note_v1 or idea_v1) grounded in our discussion and the paper's evidence, linking relevant existing notes in my vault.",
  );
  assert.equal(ctx.doc.activeElement, input);
  assert.equal(ctx.calls.send.length, 0);
  assert.equal(menu.hidden, true);
});

test("styles: notebook classes present, no backdrop-filter on .inote/.nb-echo, no .menu/.lb collisions", () => {
  for (const cls of [".nb-echo__toggle", ".nb-echo__item", ".nb-echo__link", ".inote--pending", ".inote--sent", ".inote__body--open"]) {
    assert.ok(T3_STYLES.includes(cls), cls);
  }
  for (const rule of T3_STYLES.replace(/\/\*[\s\S]*?\*\//g, "").split("}")) {
    if (/\.(inote|nb-echo)/.test(rule)) {
      assert.ok(!rule.includes("backdrop-filter"), `backdrop-filter in: ${rule.trim().slice(0, 80)}`);
      assert.ok(!/\.(menu|lb)[\s_.:-]/.test(rule.split("{")[0]!), `collision in: ${rule.trim().slice(0, 80)}`);
    }
  }
});

test("D1 + hygiene: no rendered 'Hide agent marks' string anywhere in src/ui", () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "ui");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
    const code = readFileSync(join(dir, f), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .join("\n");
    assert.ok(!/hide agent marks/i.test(code), `${f} renders 'Hide agent marks'`);
  }
  const nb = readFileSync(join(dir, "t3-notebook-ui.ts"), "utf8");
  assert.ok(!nb.includes("innerHTML"));
  assert.ok(!/\/Users\/|Notebooks/.test(nb), "no personal paths or vault names");
});

test("regression: feed rebuild keeps busy state, proposal change prevents cross-marking, stale lookup cannot overwrite review count, sent copy error is visible", async () => {
  const sendGate = deferred<NotebookSendResult>();
  const lookupGate = deferred<NotebookLookupResult | null>();
  const ctx = await mountNb(makeView({ events: ASSIST_EVENTS, meta: assistMeta({ noteProposal: PROPOSAL }) }), {
    lookupNotebook: () => lookupGate.promise,
    sendNoteToReview: () => sendGate.promise,
    formatNoteMarkdown: async () => { throw new Error("copy boom"); },
  });
  // Start sending proposal 1
  ctx.root.querySelector(".inote__send")!.click();
  assert.equal(ctx.root.querySelector(".inote__send")!.disabled, true);
  assert.equal(ctx.root.querySelector(".inote__send")!.textContent, "Sending…");

  // Force feed rebuild (same title, different body) -> must NOT inherit busy state from proposal 1
  const updated: NotebookNoteProposal = { ...PROPOSAL, body: "Changed body" };
  ctx.push(makeView({ events: ASSIST_EVENTS, meta: assistMeta({ noteProposal: updated }) }));
  assert.equal(ctx.root.querySelector(".inote__send")!.disabled, false);

  // Switch back to proposal 1 while still sending -> MUST still show Sending… and prevent duplicate click
  ctx.push(makeView({ events: ASSIST_EVENTS, meta: assistMeta({ noteProposal: PROPOSAL }) }));
  assert.equal(ctx.root.querySelector(".inote__send")!.disabled, true);
  assert.equal(ctx.root.querySelector(".inote__send")!.textContent, "Sending…");
  ctx.root.querySelector(".inote__send")!.click();
  assert.equal(ctx.calls.sendNote.length, 1);

  // Resolve send raising openReviewCount to 5, then resolve older lookup with stale count 4
  sendGate.resolve(sendResult("P-51", 5));
  await flush();
  assert.ok(ctx.root.querySelector(".inote")!.classList.contains("inote--sent"));
  lookupGate.resolve({ matches: [], openReviewCount: 4 });
  await flush();

  // Switch to the updated proposal -> must NOT be marked sent, and MUST still see openReviewCount 5 hint!
  ctx.push(makeView({ events: ASSIST_EVENTS, meta: assistMeta({ noteProposal: updated }) }));
  assert.ok(ctx.root.querySelector(".inote")!.classList.contains("inote--pending"));
  assert.equal(ctx.root.querySelector(".inote__hint")!.textContent, "Review has 5 open");

  // Copy failure on a sent card displays inline error visibly
  ctx.push(makeView({ events: ASSIST_EVENTS, meta: assistMeta({ noteProposal: PROPOSAL }) }));
  assert.ok(ctx.root.querySelector(".inote")!.classList.contains("inote--sent"));
  ctx.root.querySelector(".inote__copy")!.click();
  await flush();
  assert.equal(ctx.root.querySelector(".inote__err")!.hidden, false);
  assert.match(ctx.root.querySelector(".inote__err")!.textContent, /copy boom/);
});
