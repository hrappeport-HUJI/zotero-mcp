// A minimal DOM for panel unit tests (no jsdom here): enough of Node/Element/Event/Document for h(), events, querySelector and composedPath. Same shape as the fake in t3-redesign-ui.test.ts.
export class FakeClassList {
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

export class FakeStyle {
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

export class FakeEvent {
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

export class FakeNode {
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
  getRootNode(): FakeNode {
    let cur: FakeNode = this;
    while (cur.parentNode) cur = cur.parentNode;
    return cur;
  }
  contains(n: FakeNode | null): boolean {
    for (let cur = n; cur; cur = cur.parentNode) if (cur === this) return true;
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
  replaceChildren(...nodes: Array<FakeNode | string>) {
    for (const c of [...this.childNodes]) this.removeChild(c);
    this.append(...nodes);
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

export class FakeText extends FakeNode {
  data: string;
  constructor(data: string, doc: FakeDocument) {
    super(3, doc);
    this.data = data;
  }
  override get textContent() { return this.data; }
  override set textContent(v: string) { this.data = v; }
}

export class FakeEl extends FakeNode {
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

export class FakeShadowRoot extends FakeEl {
  _isRoot = true;
  host: FakeEl;
  constructor(doc: FakeDocument) {
    super("shadow-root", doc);
    this.host = new FakeEl("zmc-host", doc);
  }
}

export class FakeDocument {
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
