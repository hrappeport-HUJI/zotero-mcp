// The shell (shell.ts): which panel shows, the switch between the ACP panel and the T3 reading margin, the T3 port's
// lease, the ways back to the settings, and the T3 Code setup card (settings-t3.ts) in the panel, the welcome and
// Zotero's Settings pane.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { ChatEvent, PanelHost, PanelSettings, SettingsHost, T3Settings, T3Status } from "../../src/types.ts";
import { FAKE_T3, FakeHost } from "../../src/ui/fake-host.ts";
import { mountPanel } from "../../src/ui/index.ts";
import { mountSettings } from "../../src/ui/pane.ts";
import { activeProvider, chooseBackend, isValidT3, t3BindingKey } from "../../src/ui/settings-model.ts";
import { t3StatusText } from "../../src/ui/settings-t3.ts";
import { FakeDocument, FakeEl, FakeEvent, FakeShadowRoot } from "./fake-dom.ts";

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
/** Long enough for the fake runtime's detect() (10 ms) too. */
const settle = async () => { await new Promise((r) => setTimeout(r, 25)); await flush(); };

interface Opts { t3?: boolean; t3Locked?: boolean; welcome?: boolean; reading?: boolean; win?: Record<string, unknown>; settings?: Partial<PanelSettings>; before?: (h: FakeHost) => void }

function view(root: FakeShadowRoot) {
  const q = (sel: string) => root.querySelector(sel);
  const qa = (sel: string) => root.querySelectorAll(sel);
  const button = (label: string | RegExp, within: FakeEl = root) => {
    const hit = within.querySelectorAll("button").find((b) => {
      const name = b.getAttribute("aria-label") ?? "";
      return typeof label === "string" ? b.textContent === label || name === label : label.test(b.textContent) || label.test(name);
    });
    assert.ok(hit, `no button ${label}`);
    return hit;
  };
  const select = (label: string) => { const s = qa("select").find((x) => x.getAttribute("aria-label") === label); assert.ok(s, `no select ${label}`); return s; };
  return {
    q, qa, button, select,
    /** On screen, as text (the stylesheet is in the root too). */
    has: (text: string) => root.children.some((c) => c.tagName !== "STYLE" && c.textContent.includes(text)),
    hasButton: (label: string) => qa("button").some((b) => b.textContent === label || b.getAttribute("aria-label") === label),
    choose: (label: string, value: string) => { const s = select(label); s.value = value; s.dispatchEvent(new FakeEvent("change")); },
    chosen: (label: string) => select(label).querySelectorAll("option").find((o) => o.hasAttribute("selected"))?.textContent,
    options: (label: string) => select(label).querySelectorAll("option").map((o) => o.textContent),
    useDisabled: () => button("Use T3 Code").disabled,
    card: () => q(".t3set"),
    /** Which panel is up (an open settings screen aside). */
    /** The app elements on screen: the panel's, the shell's or the settings'. */
    screens: () => root.children.filter((c) => c.classList.contains("zmc") && !c.hidden),
    mode: () => (q(".shell__body") ? "shell" : q(".hd__t3") ? "t3" : q(".stat") ? "acp" : "none"),
  };
}

async function mount(o: Opts = {}) {
  const doc = new FakeDocument();
  Object.assign(doc.defaultView, { requestAnimationFrame: (f: () => void) => setTimeout(f, 0), ...o.win });
  const root = new FakeShadowRoot(doc);
  const host = new FakeHost({ speed: 0, t3: o.t3 ?? true, t3Locked: o.t3Locked, welcome: o.welcome, reading: o.reading });
  if (o.settings) await host.setSettings(o.settings);
  // Whatever is still subscribed to the host.
  const subs = { settings: 0, context: 0, theme: 0 };
  for (const [name, key] of [["onSettingsChange", "settings"], ["onContextChange", "context"], ["onThemeChange", "theme"]] as const) {
    const on = host[name].bind(host);
    host[name] = (cb: () => void) => { subs[key]++; const off = on(cb); let live = true; return () => { if (live) { live = false; subs[key]--; } off(); }; };
  }
  // What the agent session says: `emit` puts an event in the stream.
  const hears = new Set<(ev: ChatEvent) => void>();
  const start = host.runtime.start.bind(host.runtime);
  host.runtime.start = async (opts) => { const s = await start(opts); const listen = s.on.bind(s); s.on = (cb) => { hears.add(cb); const off = listen(cb); return () => { hears.delete(cb); off(); }; }; return s; };
  o.before?.(host);
  const panel = mountPanel(root as never, host);
  cleanups.push(() => panel.dispose());
  await settle();
  return {
    doc, root, host, t3: host.t3Sim, panel, subs, ...view(root),
    emit: (ev: ChatEvent) => { for (const cb of [...hears]) cb(ev); },
    /** The turn under way. */
    turn: () => { const e = host.sim.writes.map((w) => w.ev).findLast((ev) => ev.t === "turn_start"); assert.ok(e?.t === "turn_start"); return e.turn; },
  };
}

const on: T3Settings = { ...FAKE_T3 };
type Mounted = Awaited<ReturnType<typeof mount>>;

/** Ask something in the ACP panel. */
async function ask(p: Mounted, text: string) {
  const ta = p.q("textarea.cin")!;
  ta.value = text;
  ta.dispatchEvent(new FakeEvent("input"));
  p.q(".send")!.click();
  await flush();
}

// ───────────────────────────── the pure part ─────────────────────────────

test("provider helpers: T3 only when complete and switched on; the way back keeps its project", () => {
  const s = new FakeHost({}).getSettings();
  assert.equal(activeProvider(s), "claude-code");
  assert.equal(activeProvider({ ...s, t3: on }), "t3");
  assert.equal(activeProvider({ ...s, t3: { ...on, enabled: false } }), "claude-code");
  assert.equal(activeProvider({ ...s, t3: { ...on, projectId: "" } }), "claude-code", "a half-configured T3 never takes over");
  assert.equal(isValidT3(undefined), false);
  assert.equal(isValidT3({ ...on, enabled: false }), true);
  assert.equal(t3BindingKey(undefined), "");
  assert.equal(t3BindingKey(on), t3BindingKey({ ...on, enabled: false, projectName: "Renamed" }), "a name is not a binding");
  for (const p of [{ projectId: "x" }, { runtimeMode: "auto" as const }, { notebookRoot: "/v" }, { workspaceRoot: "/w" }, { environmentId: "e" }]) assert.notEqual(t3BindingKey({ ...on, ...p }), t3BindingKey(on));
  assert.deepEqual(chooseBackend({ ...s, t3: on }, "pi"), { backend: "pi", t3: { ...on, enabled: false } });
  assert.deepEqual(chooseBackend(s, "pi"), { backend: "pi" });
});

test("status wording for every state", () => {
  const say = (s: Partial<T3Status> & Pick<T3Status, "state">) => t3StatusText({ supported: true, ...s });
  assert.equal(say({ state: "not-installed" }), "Not installed");
  assert.equal(say({ state: "node-missing" }), "Node 22+ required");
  assert.equal(say({ state: "node-missing", detail: "Node 20 found, 22+ required" }), "Node 20 found, 22+ required");
  assert.equal(say({ state: "not-running" }), "Installed, not running");
  assert.equal(say({ state: "unsupported", version: "0.2.0" }), "Version 0.2.0 isn't supported");
  assert.equal(say({ state: "unsupported" }), "Version isn't supported");
  assert.equal(say({ state: "needs-project" }), "Running, choose a project");
  assert.equal(say({ state: "ready", projectName: "Literature" }), "Ready · Literature");
  assert.equal(say({ state: "ready" }), "Ready");
});

// ───────────────────────────── switching ─────────────────────────────

test("a host without T3 is as before: no T3 in the settings, and choosing an agent saves only the backend", async () => {
  const p = await mount({ t3: false });
  assert.equal(p.mode(), "acp");
  p.button("Settings").click();
  assert.equal(p.has("T3 Code"), false);
  p.button("pi").click();
  await flush();
  assert.equal(p.host.getSettings().backend, "pi");
  assert.equal("t3" in p.host.getSettings(), false);
});

test("ACP → T3 → ACP: the port is opened and closed once, nothing stays subscribed, and the unsent draft comes back", async () => {
  const p = await mount();
  assert.equal(p.mode(), "acp");
  assert.equal(p.t3.count("open"), 0, "T3 is not touched while it is off");
  const base = { ...p.subs };
  const listeners = p.doc.listenerCount("pointerdown", true);
  p.q("textarea.cin")!.value = "half a question";

  p.host.sim.setSettingsElsewhere({ t3: on });
  await settle();
  assert.equal(p.mode(), "t3");
  assert.equal(p.q("textarea.cin")!.value, "", "the ACP draft is not put into the T3 thread");
  assert.ok(p.t3.held > 0);
  assert.equal(p.t3.count("close"), 0);

  p.host.sim.setSettingsElsewhere(chooseBackend(p.host.getSettings(), "claude-code"));
  await settle();
  assert.equal(p.mode(), "acp");
  assert.equal(p.q("textarea.cin")!.value, "half a question");
  assert.deepEqual([p.t3.count("open"), p.t3.count("close")], [1, 1]);
  assert.equal(p.t3.held, 0);
  assert.deepEqual(p.subs, base);
  assert.equal(p.doc.listenerCount("pointerdown", true), listeners);

  p.panel.dispose();
  assert.deepEqual(p.subs, { settings: 0, context: 0, theme: 0 });
  assert.equal(p.doc.listenerCount("pointerdown", true), 0);
  assert.equal(p.root.childNodes.length, 0);
});

test("a slow openT3() that is no longer wanted is closed when it comes, and never drawn", async () => {
  let release!: () => void;
  const p = await mount({ settings: { t3: on }, before: (h) => { h.t3Sim.openGate = new Promise((r) => { release = r; }); } });
  assert.equal(p.mode(), "shell");
  assert.ok(p.has("Opening T3 Code…"));
  p.host.sim.setSettingsElsewhere(chooseBackend(p.host.getSettings(), "claude-code"));
  await settle();
  assert.equal(p.mode(), "acp", "ACP does not wait for T3 to answer");
  release();
  await settle();
  assert.equal(p.mode(), "acp");
  assert.equal(p.t3.calls.at(-1), "close", "the lease that came late is given back");
  assert.equal(p.t3.held, 0);
});

test("the panel closed while T3 opens gives the lease back; a rebinding meanwhile opens only after the old one is closed", async () => {
  let release!: () => void;
  const gate = (h: FakeHost) => { h.t3Sim.openGate = new Promise((r) => { release = r; }); };
  const a = await mount({ settings: { t3: on }, before: gate });
  a.panel.dispose();
  release();
  await flush();
  assert.deepEqual(a.t3.calls.slice(-2), ["opened", "close"]);
  assert.equal(a.root.childNodes.length, 0);

  const b = await mount({ settings: { t3: on }, before: gate });
  b.host.sim.setSettingsElsewhere({ t3: { ...on, projectId: "p-thesis" } });
  await flush();
  assert.equal(b.t3.count("open"), 1);
  release();
  await settle();
  assert.equal(b.mode(), "t3");
  const seq = b.t3.calls.filter((c) => c !== "status");
  assert.deepEqual(seq.slice(-4), ["opened", "close", "open", "opened"]);
});

test("a changed project, mode or vault closes the port and opens it with the new binding; other settings do not", async () => {
  const p = await mount({ settings: { t3: on } });
  assert.equal(p.mode(), "t3");
  let n = 1;
  for (const patch of [{ projectId: "p-thesis" }, { runtimeMode: "auto" as const }, { notebookRoot: "/Users/you/Vault" }]) {
    p.host.sim.setSettingsElsewhere({ t3: { ...p.host.getSettings().t3!, ...patch } });
    await settle();
    n++;
    assert.deepEqual([p.t3.count("open"), p.t3.count("close")], [n, n - 1], JSON.stringify(patch));
    assert.equal(p.mode(), "t3");
    assert.equal(p.qa(".hd__t3").length, 1);
  }
  p.host.sim.setSettingsElsewhere({ showThinking: false, backend: "pi" });
  await settle();
  assert.equal(p.t3.count("open"), n, "the ACP agent and the chat settings are not the binding");
});

// ───────────────────────────── a switch while an answer streams ─────────────────────────────

/** An ACP turn that waits on a permission, so it is under way until it is answered. */
async function streaming() {
  const p = await mount();
  await ask(p, "add a note please");
  await settle();
  assert.ok(p.q(".send--stop"), "a turn is running");
  p.host.sim.setSettingsElsewhere({ t3: on });
  await settle();
  return p;
}

test("T3 switched on elsewhere waits for the answer under way, then switches by itself; the chat stays in History", async () => {
  const p = await streaming();
  assert.equal(p.mode(), "acp");
  assert.equal(p.q(".shellbar")!.hidden, false);
  assert.ok(p.has("Switching to T3 Code when this answer finishes"));
  assert.equal(p.t3.count("open"), 0);
  p.button("Allow once").click();
  await settle();
  await settle();
  assert.equal(p.mode(), "t3");
  const saved = (await p.host.sessions()).find((s) => p.host.sim.writes.some((w) => w.session === s.id));
  assert.ok(saved);
  assert.ok(p.host.sim.writes.some((w) => w.ev.t === "turn_end" && w.ev.stop === "end_turn"), "the answer was finished and saved");
});

test("Switch now does not wait; taking the setting back cancels the switch", async () => {
  const p = await streaming();
  p.button("Switch now").click();
  await settle();
  assert.equal(p.mode(), "t3");
  assert.ok(p.host.sim.writes.some((w) => w.ev.t === "turn_end" && w.ev.stop === "cancelled"));

  const q = await streaming();
  q.host.sim.setSettingsElsewhere({ t3: { ...on, enabled: false } });
  await settle();
  assert.equal(q.q(".shellbar")!.hidden, true);
  q.button("Allow once").click();
  await settle();
  assert.equal(q.mode(), "acp");
  assert.equal(q.t3.count("open"), 0);
});

test("text streaming in leaves the notice and its Switch now button alone; the switch taken back removes them", async () => {
  const p = await streaming();
  const button = p.button("Switch now");
  const notice = p.q(".shellbar__t");
  button.focus();
  let taken = 0;
  const remove = p.q(".shellbar")!.removeChild.bind(p.q(".shellbar")!);
  p.q(".shellbar")!.removeChild = (n) => { taken++; return remove(n); };
  // Usage reports arrive between the deltas, and settings that have nothing to do with the switch may be saved.
  for (let i = 0; i < 5; i++) { p.emit({ t: "text", turn: p.turn(), delta: `word ${i} ` }); await flush(2); }
  p.host.sim.setSettingsElsewhere({ showUsage: true });
  await settle();
  assert.ok(p.has("word 4"), "the text did stream in");
  assert.equal(taken, 0, "nothing was taken out and put back");
  assert.equal(p.button("Switch now"), button);
  assert.equal(p.q(".shellbar__t"), notice);
  assert.equal(p.doc.activeElement, button);

  p.host.sim.setSettingsElsewhere({ t3: { ...on, enabled: false } });
  await settle();
  assert.equal(p.hasButton("Switch now"), false);
  p.host.sim.setSettingsElsewhere({ t3: on });
  await settle();
  p.button("Switch now").click();
  await settle();
  assert.equal(p.mode(), "t3");
});

// ───────────────────────────── nothing unsent is lost ─────────────────────────────

/** A message on its way whose picture is still being stored: the composer is empty, and History does not have it. */
async function storingPicture() {
  let stored!: () => void;
  const p = await mount({ reading: true, settings: { autoAttach: true, t3AutoAttach: true }, before: (h) => {
    const gate = new Promise<void>((r) => { stored = r; });
    const save = h.reading!.saveSentImage!;
    h.reading!.saveSentImage = async (sid, img) => { await gate; return save(sid, img); };
    h.sim.setContext("area");
  } });
  await ask(p, "what does this figure show?");
  assert.equal(p.q("textarea.cin")!.value, "");
  assert.equal(p.host.sim.writes.length, 0);
  return { ...p, stored };
}
const users = (p: Mounted) => p.host.sim.writes.filter((w) => w.ev.t === "user");

test("Switch now while a sent picture is being stored: the message comes back as the draft, whole, and is sent once", async () => {
  const p = await storingPicture();
  p.q("textarea.cin")!.value = "and this one?"; // typed since
  p.host.sim.setSettingsElsewhere({ t3: on });
  await settle();
  p.button("Switch now").click();
  await settle();
  assert.equal(p.mode(), "t3");
  p.stored();
  await settle();
  assert.equal(users(p).length, 0, "the send that was left does not go on behind");

  p.host.sim.setContext("item"); // the area is not in focus any more
  p.host.sim.setSettingsElsewhere(chooseBackend(p.host.getSettings(), "claude-code"));
  await settle();
  assert.equal(p.mode(), "acp");
  assert.equal(p.q("textarea.cin")!.value, "what does this figure show?\n\nand this one?");
  assert.equal(p.qa(".cchips .thumb").length, 1, "with its picture");
  await ask(p, p.q("textarea.cin")!.value);
  await settle();
  assert.equal(users(p).length, 1);
  const sent = users(p)[0]!.ev;
  assert.ok(sent.t === "user" && sent.chips.some((c) => c.kind === "area" && c.imageId));
});

test("Switch now once the message is saved: it is in History, and not in the draft too", async () => {
  const p = await storingPicture();
  p.stored();
  await flush();
  assert.equal(users(p).length, 1);
  p.host.sim.setSettingsElsewhere({ t3: on });
  await flush(2);
  if (p.hasButton("Switch now")) p.button("Switch now").click();
  await settle();
  p.host.sim.setSettingsElsewhere(chooseBackend(p.host.getSettings(), "claude-code"));
  await settle();
  assert.equal(p.mode(), "acp");
  assert.equal(p.q("textarea.cin")!.value, "");
  assert.equal(users(p).length, 1);
});

test("a chip pinned from the context survives ACP → T3 → ACP, still pinned, though the focus moved on", async () => {
  const p = await mount();
  const labels = () => p.qa(".cchips .chip__t").map((e) => e.textContent);
  const pin = () => p.qa(".cchips .chip").find((c) => c.textContent.includes("Bertrand and Mullainathan 2004"))?.querySelector(".chip__pin");
  pin()!.click();
  assert.equal(pin()!.getAttribute("aria-pressed"), "true");
  p.host.sim.setContext("area");
  p.host.sim.setSettingsElsewhere({ t3: on });
  await settle();
  assert.equal(p.mode(), "t3");
  p.host.sim.setContext("none");
  p.host.sim.setSettingsElsewhere(chooseBackend(p.host.getSettings(), "claude-code"));
  await settle();
  assert.equal(p.mode(), "acp");
  assert.ok(labels().includes("Bertrand and Mullainathan 2004"));
  assert.equal(p.qa(".cchips .thumb").length, 0, "what only followed the focus is not kept");
  assert.equal(pin()!.getAttribute("aria-pressed"), "true");
  pin()!.click();
  assert.equal(labels().includes("Bertrand and Mullainathan 2004"), false, "unpinned, it follows the focus again");
});

// ───────────────────────────── more than one window ─────────────────────────────

/**
 * Two windows on one profile, as zotero/t3-host.ts: one project at a time for all of them, so a window that opens another
 * is refused until the last lease on the old one is gone. A save reaches the other window, never the one that made it.
 */
async function twoWindows(o: { closeTakes?: number; win?: Record<string, unknown> } = {}) {
  const shared = { key: "", owners: 0, refused: 0 };
  const wire = (h: FakeHost) => {
    let held = false;
    const open = h.openT3!, close = h.closeT3!;
    h.openT3 = async () => {
      const key = t3BindingKey(h.getSettings().t3);
      if (!held) {
        if (shared.owners && shared.key !== key) { shared.refused++; throw { code: "conflict", message: "Close the previous T3 project in other Zotero windows first", retryable: false }; }
        shared.key = key;
        shared.owners++;
        held = true;
      }
      return open();
    };
    h.closeT3 = async () => {
      await new Promise((r) => setTimeout(r, o.closeTakes ?? 0));
      if (held) { held = false; shared.owners--; }
      await close();
    };
  };
  const a = await mount({ settings: { t3: on }, before: wire, win: o.win });
  const b = await mount({ settings: { t3: on }, before: wire, win: o.win });
  for (const [from, to] of [[a, b], [b, a]] as const) {
    const save = from.host.setSettings.bind(from.host);
    from.host.setSettings = async (patch) => { await save(patch); to.host.sim.setSettingsElsewhere(patch); };
  }
  assert.deepEqual([a.mode(), b.mode(), shared.owners], ["t3", "t3", 2]);
  return { a, b, shared };
}
const openSettings = (p: Mounted) => { p.button("More actions").click(); p.qa(".menu__item").find((x) => x.textContent === "Settings")!.click(); };

test("another project picked in one window's settings: that window lets the old one go at once, and the other moves over", async () => {
  const { a, b, shared } = await twoWindows({ closeTakes: 60 });
  openSettings(a);
  a.button("Refresh projects").click();
  await settle();
  a.choose("T3 project", "p-thesis");
  a.button("Use T3 Code").click();
  await settle();
  assert.ok(a.card(), "the settings stay open");
  assert.equal(b.has("Couldn't open T3 Code"), false);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(b.mode(), "t3", "with the settings of the first window still open");
  assert.match(shared.key, /p-thesis/);
  assert.equal(shared.owners, 1);
  assert.ok(a.card());
  assert.equal(a.screens().length, 1);

  a.button("Back to the chat").click();
  await settle();
  assert.equal(a.mode(), "t3");
  assert.equal(shared.owners, 2);
  assert.equal(a.screens().length, 1);
});

test("the old project let go under the settings, then chosen again: Back opens it", async () => {
  const p = await mount({ settings: { t3: on } });
  openSettings(p);
  p.host.sim.setSettingsElsewhere({ t3: { ...on, projectId: "p-thesis" } });
  await settle();
  assert.deepEqual([p.t3.count("open"), p.t3.count("close"), p.t3.held], [1, 1, 0]);
  assert.ok(p.card());
  p.host.sim.setSettingsElsewhere({ t3: on });
  await settle();
  assert.equal(p.t3.count("open"), 1, "nothing opens under the settings");
  p.button("Back to the chat").click();
  await settle();
  assert.equal(p.mode(), "t3");
  assert.deepEqual([p.t3.count("open"), p.t3.count("close")], [2, 1]);
});

test("a project still held elsewhere is tried again a few times, then said in words, and once more when the settings change", async () => {
  let held = true;
  // The waits between tries, shortened; the other timers as they are.
  const win = { setTimeout: (f: () => void, ms: number) => setTimeout(f, ms >= 150 && ms <= 2400 ? 1 : ms) };
  const p = await mount({ settings: { t3: on }, win, before: (h) => {
    const open = h.openT3!;
    h.openT3 = async () => { if (held) { h.t3Sim.calls.push("refused"); throw { code: "conflict", message: "Close the previous T3 project in other Zotero windows first", retryable: false }; } return open(); };
  } });
  await settle();
  assert.equal(p.t3.count("refused"), 6);
  assert.ok(p.has("Close the previous T3 project in other Zotero windows first"));
  await settle();
  assert.equal(p.t3.count("refused"), 6, "and it stops there");
  held = false;
  p.host.sim.setSettingsElsewhere({ showUsage: true });
  await settle();
  assert.equal(p.mode(), "t3");
});

test("a host that itself waits before it refuses is not asked again for long", async () => {
  const now = Date.now;
  let clock = now();
  Date.now = () => clock;
  cleanups.push(() => { Date.now = now; });
  const p = await mount({ settings: { t3: on }, win: { setTimeout: (f: () => void, ms: number) => setTimeout(f, ms >= 150 && ms <= 2400 ? 1 : ms) }, before: (h) => {
    h.openT3 = async () => { h.t3Sim.calls.push("refused"); clock += 2500; throw { code: "conflict", message: "Close the previous T3 project in other Zotero windows first" }; };
  } });
  await settle();
  assert.equal(p.t3.count("refused"), 2);
  assert.ok(p.has("Couldn't open T3 Code"));
});

test("a permanent conflict (such as a tampered CLI wrapper) fails immediately without retrying", async () => {
  const p = await mount({ settings: { t3: on }, win: { setTimeout: (f: () => void, ms: number) => setTimeout(f, ms >= 150 && ms <= 2400 ? 1 : ms) }, before: (h) => {
    h.openT3 = async () => { h.t3Sim.calls.push("refused"); throw { code: "conflict", message: "Unexpected file at the Zotero CLI wrapper path" }; };
  } });
  await settle();
  assert.equal(p.t3.count("refused"), 1);
  assert.ok(p.has("Unexpected file at the Zotero CLI wrapper path"));
});

test("panels in two windows leave no listener on either document, whichever goes first", async () => {
  const left = (d: FakeDocument) => ["pointerdown", "keydown"].flatMap((t) => [d.listenerCount(t, true), d.listenerCount(t)]);
  for (const settings of [{ t3: on }, {}]) for (const first of [0, 1]) {
    const ps = [await mount({ settings, reading: true }), await mount({ settings, reading: true })];
    assert.ok(ps.every((p) => p.doc.listenerCount("pointerdown", true) > 0));
    ps[first]!.panel.dispose();
    ps[1 - first]!.panel.dispose();
    assert.deepEqual(ps.map((p) => left(p.doc)), [[0, 0, 0, 0], [0, 0, 0, 0]], `${JSON.stringify(settings)}, ${first} first`);
  }
});

test("a switch in the window mounted first puts the new panel's listeners on its own document, and takes them off again", async () => {
  const a = await mount({ settings: { t3: on } });
  const b = await mount({ settings: { t3: on } });
  const other = b.doc.listenerCount("pointerdown", true);
  a.host.sim.setSettingsElsewhere(chooseBackend(a.host.getSettings(), "claude-code"));
  await settle();
  assert.equal(a.mode(), "acp");
  assert.ok(a.doc.listenerCount("pointerdown", true) > 0);
  assert.equal(b.doc.listenerCount("pointerdown", true), other);
  a.panel.dispose();
  assert.equal(a.doc.listenerCount("pointerdown", true), 0);
  assert.equal(b.doc.listenerCount("pointerdown", true), other);
});

test("switching away with Inspect outgoing open takes its keydown listener too, also from the window mounted first", async () => {
  const p = await mount({ settings: { t3: on } });
  await mount({ settings: { t3: on } });
  p.button("More actions").click();
  p.qa(".menu__item").find((b) => /Inspect exact outgoing/.test(b.textContent))!.click();
  await flush();
  assert.ok(p.q(".ro-modal"));
  assert.equal(p.doc.listenerCount("keydown", true), 1);
  p.host.sim.setSettingsElsewhere(chooseBackend(p.host.getSettings(), "claude-code"));
  await settle();
  assert.equal(p.mode(), "acp");
  assert.equal(p.q(".ro-modal"), null);
  assert.equal(p.doc.listenerCount("keydown", true), 0);
});

// ───────────────────────────── settings, from either panel ─────────────────────────────

test("settings opened while T3 closes stay the only screen when the ACP panel arrives underneath", async () => {
  let closed!: () => void;
  const p = await mount({ settings: { t3: on }, before: (h) => {
    const gate = new Promise<void>((r) => { closed = r; });
    const close = h.closeT3!;
    h.closeT3 = async () => { await gate; await close(); };
  } });
  p.host.sim.setSettingsElsewhere(chooseBackend(p.host.getSettings(), "claude-code"));
  await flush();
  assert.ok(p.has("Closing T3 Code…"));
  p.button("Settings").click();
  closed();
  await settle();
  const settings = () => p.screens().map((s) => !!s.querySelector(".vw__head"));
  assert.ok(p.q(".stat"), "the ACP panel is there");
  assert.deepEqual(settings(), [true]);
  p.host.sim.setSettingsElsewhere({ uiLanguage: "de" }); // everything is drawn again
  await settle();
  assert.deepEqual(settings(), [true]);
  p.host.sim.setSettingsElsewhere({ uiLanguage: "en" });
  await settle();
  p.button("Back to the chat").click();
  await settle();
  assert.equal(p.mode(), "acp");
  assert.equal(p.screens().length, 1);
  assert.ok(p.screens()[0]!.querySelector(".stat"));
});

test("setting T3 up in the ACP panel's settings: nothing half-done is saved, the screen stays until Back, then T3 opens", async () => {
  const p = await mount({ before: (h) => { h.t3Sim.status = { supported: true, state: "needs-project" }; } });
  p.button("Settings").click();
  await settle();
  assert.deepEqual(p.q(".seg")!.querySelectorAll("button").map((b) => b.textContent), ["Claude Code", "Codex", "pi", "OpenCode", "T3 Code", "Custom"]);
  assert.equal(p.t3.count("discover"), 0);
  p.button("T3 Code").click();
  await settle();
  assert.equal(p.t3.count("discover"), 1);
  assert.equal(p.host.getSettings().t3, undefined, "looking at the card saves nothing");
  assert.ok(p.has("Running, choose a project"));
  assert.equal(p.useDisabled(), true);
  assert.deepEqual(p.options("New papers"), ["Ask before acting", "Auto-accept edits", "Auto"]);
  assert.equal(p.chosen("New papers"), "Auto");
  assert.equal(p.has("Chat folder"), false);
  assert.equal(p.has("Sign-in"), false);
  assert.ok(p.has("Translate runs on Claude Code, not T3"));
  assert.ok(p.has("T3 threads live in T3 Code"));

  p.choose("T3 project", "p-thesis");
  p.choose("New papers", "auto-accept-edits");
  assert.equal(p.useDisabled(), false);
  p.button("Use T3 Code").click();
  await settle();
  assert.deepEqual(p.host.getSettings().t3, { enabled: true, environmentId: "env-1", projectId: "p-thesis", workspaceRoot: "/Users/you/Documents/Thesis", projectName: "Thesis", runtimeMode: "auto-accept-edits" });
  assert.equal(p.host.getSettings().backend, "claude-code", "Translate keeps its agent");
  p.host.sim.setSettingsElsewhere({ showUsage: true });
  await settle();
  assert.ok(p.card(), "neither the save nor one from elsewhere takes the settings away");
  assert.equal(p.t3.count("open"), 0);
  p.button("Back to the chat").click();
  await settle();
  assert.equal(p.mode(), "t3");
});

test("header ⋯ → Settings over T3: Back without a change keeps the port; another agent goes back to ACP and keeps the project", async () => {
  const p = await mount({ settings: { t3: on } });
  const open = () => { p.button("More actions").click(); p.qa(".menu__item").find((b) => b.textContent === "Settings")!.click(); };
  open();
  await settle();
  assert.ok(p.card());
  assert.equal(p.t3.count("discover"), 0, "opening the settings reads no projects");
  assert.equal(p.chosen("T3 project"), "Literature — /Users/you/Literature");
  assert.equal(p.hasButton("Use T3 Code"), false, "nothing differs from what is saved");
  assert.equal(p.host.sim.catalogReads, 0, "and starts no ACP agent");
  p.button("Back to the chat").click();
  await settle();
  assert.deepEqual([p.card(), p.t3.count("open"), p.t3.count("close")], [null, 1, 0]);
  assert.equal(p.q(".hd__t3")!.closest(".zmc")!.hidden, false);

  open();
  p.button("pi").click();
  await settle();
  assert.equal(p.t3.count("close"), 0, "applied on Back, not under the user's hands");
  assert.deepEqual(p.host.getSettings().t3, { ...on, enabled: false });
  p.button("Back to the chat").click();
  await settle();
  assert.equal(p.mode(), "acp");
  assert.equal(p.host.getSettings().backend, "pi");
  assert.equal(p.t3.count("close"), 1);

  // ... and back again: everything is still there, one click on Use T3 Code.
  p.button("Settings").click();
  p.button("T3 Code").click();
  await settle();
  assert.equal(p.useDisabled(), false);
  p.button("Use T3 Code").click();
  await settle();
  assert.deepEqual(p.host.getSettings().t3, on);
});

test("openT3() failing: Retry tries again after a close; Open Settings leads back to ACP", async () => {
  const p = await mount({ settings: { t3: on }, before: (h) => { h.t3Sim.openFails = "T3 Code is not running"; } });
  assert.ok(p.has("Couldn't open T3 Code"));
  assert.ok(p.has("T3 Code is not running"));
  p.button("Retry").click();
  await settle();
  assert.equal(p.t3.count("open"), 2);
  assert.ok(p.has("Couldn't open T3 Code"));
  p.button("Open Settings").click();
  p.button("Claude Code").click();
  await settle();
  p.button("Back to the chat").click();
  await settle();
  assert.equal(p.mode(), "acp");

  // Fixed meanwhile: leaving the settings unchanged tries once more.
  const r = await mount({ settings: { t3: on }, before: (h) => { h.t3Sim.openFails = "no"; } });
  r.button("Open Settings").click();
  r.t3.openFails = null;
  r.button("Back to the chat").click();
  await settle();
  assert.equal(r.mode(), "t3");
});

test("offline and an unavailable paper both offer Settings; the thread's own mode is a neutral note", async () => {
  const p = await mount({ settings: { t3: on }, before: (h) => { h.t3Sim.view = { sync: "offline", threadId: "t1", runtimeMode: "auto", configuredRuntimeMode: "approval-required" }; } });
  assert.equal(p.q(".conn-banner")!.hidden, false);
  assert.match(p.q(".t3stat")!.title, /This thread: auto/);
  p.button("More actions").click();
  assert.match(p.q(".hd__menu")!.textContent, /This thread: auto/);
  assert.equal(p.has("Mode changed in T3"), false);
  assert.equal(p.q(".menu__note--warn"), null);
  p.button("Settings", p.q(".conn-banner")!).click();
  assert.ok(p.card());

  const u = await mount({ settings: { t3: on }, before: (h) => { h.t3Sim.acquireFails = "Paper unavailable"; } });
  assert.ok(u.has("Paper unavailable"));
  u.button("Settings", u.q(".empty--reading")!).click();
  assert.ok(u.card());
});

test("a Trial build shows T3 only: no Settings to leave by, and a locked notice in the pane", async () => {
  const p = await mount({ t3Locked: true, before: (h) => { h.t3Sim.view = { sync: "offline" }; } });
  assert.equal(p.mode(), "t3");
  assert.equal(p.hasButton("Settings"), false);
  p.button("More actions").click();
  assert.equal(p.qa(".menu__item").some((b) => b.textContent === "Settings"), false);
  const f = await mount({ t3Locked: true, before: (h) => { h.t3Sim.openFails = "no"; } });
  assert.equal(f.hasButton("Open Settings"), false);
  assert.ok(f.hasButton("Retry"));

  const pane = await mountPane({ t3Locked: true });
  assert.ok(pane.has("locked to its T3 Code trial project"));
  assert.equal(pane.hasButton("pi"), false);
  assert.equal(pane.hasButton("Use T3 Code"), false);
});

// ───────────────────────────── the setup card ─────────────────────────────

async function mountPane(o: { settings?: Partial<PanelSettings>; t3Locked?: boolean; before?: (h: FakeHost) => void } = {}) {
  const root = new FakeShadowRoot(new FakeDocument());
  const host = new FakeHost({ speed: 0, t3: true, t3Locked: o.t3Locked });
  if (o.settings) await host.setSettings(o.settings);
  o.before?.(host);
  const pane = mountSettings(root as never, host as SettingsHost, () => false);
  cleanups.push(() => pane.dispose());
  await settle();
  return { root, host, t3: host.t3Sim, ...view(root) };
}

test("Zotero's Settings pane only looks: status, never discover() nor openT3(), also with T3 on", async () => {
  for (const settings of [{}, { t3: on }]) {
    const p = await mountPane({ settings });
    p.host.sim.setSettingsElsewhere({ showUsage: true });
    await settle();
    assert.deepEqual([...new Set(p.t3.calls)], ["status"]);
    assert.equal(p.t3.calls.length, 1);
    assert.equal(!!p.card(), "t3" in settings);
  }
  const p = await mountPane({ settings: { t3: on } });
  p.button("Refresh projects").click();
  await settle();
  assert.equal(p.t3.count("discover"), 1, "↻ reads them");
  assert.equal(p.options("T3 project").length, 2);
  assert.equal(p.t3.count("open"), 0);
});

test("the status follows the saved project, saved here or elsewhere, without reading the projects again", async () => {
  const live = (h: FakeHost) => {
    h.t3Setup!.status = async () => {
      h.t3Sim.calls.push("status");
      const s = h.getSettings().t3;
      return { supported: true, ...(s ? { state: "ready" as const, projectName: s.projectName } : { state: "needs-project" as const }) };
    };
  };
  const p = await mountPane({ before: live });
  p.button("T3 Code").click();
  await settle();
  assert.ok(p.has("Running, choose a project"));
  const discovered = p.t3.count("discover");
  p.choose("T3 project", "p-lit");
  p.button("Use T3 Code").click();
  await settle();
  assert.ok(p.has("Ready · Literature"));
  assert.equal(p.host.getSettings().t3?.runtimeMode, "auto");
  assert.equal(p.has("Running, choose a project"), false);

  p.host.sim.setSettingsElsewhere({ t3: { ...p.host.getSettings().t3!, projectId: "p-thesis", projectName: "Thesis", workspaceRoot: "/Users/you/Documents/Thesis" } });
  await settle();
  assert.ok(p.has("Ready · Thesis"));
  assert.equal(p.has("Ready · Literature"), false);
  assert.equal(p.t3.count("discover"), discovered);
  const looked = p.t3.count("status");
  p.host.sim.setSettingsElsewhere({ showUsage: true });
  await settle();
  assert.equal(p.t3.count("status"), looked, "other settings are no reason to look again");
});

test("a project changed while the status is being read: the answer for the old one is not kept", async () => {
  let release!: () => void;
  const p = await mountPane({ settings: { t3: on }, before: (h) => {
    let gate: Promise<void> | null = new Promise((r) => { release = r; });
    h.t3Setup!.status = async () => { const projectName = h.getSettings().t3!.projectName; if (gate) { await gate; gate = null; } return { supported: true, state: "ready", projectName }; };
  } });
  p.host.sim.setSettingsElsewhere({ t3: { ...on, projectId: "p-thesis", projectName: "Thesis" } });
  release();
  await settle();
  assert.ok(p.has("Ready · Thesis"));
});

test("the project is preselected: the saved one when it is still there, else the suggested one, else none", async () => {
  const preselect = async (saved: T3Settings | null, suggestedProjectId?: string) => {
    const p = await mountPane({ ...(saved ? { settings: { t3: { ...saved, enabled: false } } } : {}), before: (h) => { h.t3Sim.discovery = { ...h.t3Sim.discovery, ...(suggestedProjectId ? { suggestedProjectId } : {}) }; } });
    p.button("T3 Code").click();
    await settle();
    return p;
  };
  assert.equal((await preselect(on, "p-thesis")).chosen("T3 project"), "Literature — /Users/you/Literature");
  const s = await preselect(null, "p-thesis");
  assert.match(s.chosen("T3 project")!, /^Thesis — /);
  assert.equal(s.useDisabled(), false);
  const gone = await preselect({ ...on, projectId: "p-gone" }, "p-lit");
  assert.match(gone.chosen("T3 project")!, /^Literature/);
  assert.ok(gone.has("no longer in T3 Code"));
  const none = await preselect(null);
  assert.equal(none.chosen("T3 project"), "Choose a project…");
  assert.equal(none.useDisabled(), true);
});

test("T3 not running: it is not asked for projects, and a saved project can still be used", async () => {
  const stopped = (h: FakeHost) => { h.t3Sim.status = { supported: true, state: "not-running" }; };
  const p = await mountPane({ settings: { t3: { ...on, enabled: false } }, before: stopped });
  p.button("T3 Code").click();
  await settle();
  assert.equal(p.t3.count("discover"), 0);
  assert.ok(p.has("Installed, not running"));
  p.button("Open T3 Code").click();
  await settle();
  assert.equal(p.t3.count("openApp"), 1);
  assert.equal(p.useDisabled(), false);
  p.button("Use T3 Code").click();
  await settle();
  assert.equal(p.host.getSettings().t3?.enabled, true);
  const fresh = await mountPane({ before: stopped });
  fresh.button("T3 Code").click();
  await settle();
  assert.equal(fresh.useDisabled(), true, "with no project there is nothing to use");
});

test("a failed discover() says so with Retry; a platform without T3 does not list it", async () => {
  const p = await mountPane({ before: (h) => { h.t3Sim.discoverFails = "connection refused"; } });
  p.button("T3 Code").click();
  await settle();
  assert.ok(p.has("connection refused"));
  p.t3.discoverFails = null;
  p.button("Retry").click();
  await settle();
  assert.equal(p.has("connection refused"), false);
  assert.equal(p.options("T3 project").length, 3);
  const no = await mountPane({ before: (h) => { h.t3Sim.status = { supported: false, state: "unsupported" }; } });
  assert.equal(no.hasButton("T3 Code"), false);
});

test("the vault is off by default, checked before it is taken, and can be cleared", async () => {
  const p = await mountPane({ settings: { t3: on }, before: (h) => { h.sim.pickFolder = "/Users/you/NotAVault"; h.t3Sim.badVaults = { "/Users/you/NotAVault": "No .obsidian folder here" }; } });
  assert.equal(p.q(".t3set .folder__p")!.textContent, "Off");
  assert.equal(p.hasButton("Clear"), false);
  p.button("Choose folder…").click();
  await settle();
  assert.ok(p.has("No .obsidian folder here"));
  assert.equal(p.q(".t3set .folder__p")!.textContent, "Off");
  assert.equal(p.hasButton("Use T3 Code"), false, "a refused folder changes nothing");
  p.host.sim.pickFolder = "/Users/you/Vault";
  p.button("Choose folder…").click();
  await settle();
  assert.equal(p.has("No .obsidian folder here"), false);
  p.button("Use T3 Code").click();
  await settle();
  assert.equal(p.host.getSettings().t3?.notebookRoot, "/Users/you/Vault");
  p.button("Clear").click();
  p.button("Use T3 Code").click();
  await settle();
  assert.deepEqual(p.host.getSettings().t3, on);
});

test("full access saved before is not offered: the card says so, and saving normalizes it", async () => {
  const p = await mountPane({ settings: { t3: { ...on, runtimeMode: "full-access" } } });
  assert.equal(p.chosen("New papers"), "Ask before acting");
  assert.ok(p.has("Full access was saved before"));
  p.button("Use T3 Code").click();
  await settle();
  assert.equal(p.host.getSettings().t3?.runtimeMode, "approval-required");
});

// ───────────────────────────── the welcome ─────────────────────────────

test("welcome: T3 is listed but never picked by itself; chosen, its card stands in for the agent's checks", async () => {
  const p = await mount({ welcome: true, before: (h) => { h.sim.statuses = h.sim.statuses.map((s) => ({ ...s, available: false, reason: "no" })); } });
  const names = p.qa(".wcard__t").map((e) => e.textContent);
  assert.deepEqual(names, ["Claude Code", "Codex", "pi", "OpenCode", "T3 Code", "Custom"]);
  assert.equal(p.host.getSettings().t3, undefined);
  assert.equal(p.q(".wcard--on")!.querySelector(".wcard__t")!.textContent, "Claude Code");
  assert.equal(p.t3.count("discover"), 0);

  p.button(/^T3 Code/).click();
  await settle();
  assert.ok(p.card());
  const start = () => p.qa(".wfoot button")[0]!;
  assert.equal(start().disabled, true);
  p.choose("T3 project", "p-lit");
  p.button("Use T3 Code").click();
  await settle();
  assert.equal(p.mode(), "acp", "the welcome is left only by the user");
  assert.equal(p.host.getSettings().t3?.runtimeMode, "auto");
  assert.equal(start().disabled, false, "no ACP agent is needed");
  start().click();
  await settle();
  assert.equal(p.host.getSettings().welcomed, true);
  assert.equal(p.mode(), "t3");
});

test("a host that hands over a port at once (no openT3) still gets the reading margin directly", async () => {
  const root = new FakeShadowRoot(new FakeDocument());
  const host = new FakeHost({ speed: 0 }) as FakeHost & PanelHost;
  host.t3 = await host.t3Sim.open();
  const panel = mountPanel(root as never, host);
  cleanups.push(() => panel.dispose());
  assert.equal(view(root).mode(), "t3", "drawn synchronously, as before");
});
