// The stock (non-T3) panel with a reading host: the shared Auto toggle, figures (picker, live figure, drag from the
// reader frame, Adjust crop), sent-picture thumbnails, and handing the chat to another app and taking it back.
// Without a reading host the panel behaves exactly as before (the first test).
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { ContextChip, ReadingHost, ZoteroRef } from "../../src/types.ts";
import type { DraggedFigure, FigureCandidate, PaperKey } from "../../src/t3/contracts.ts";
import { FakeHost } from "../../src/ui/fake-host.ts";
import { mountPanel } from "../../src/ui/index.ts";
import { FIGURE_DRAG_MIME } from "../../src/ui/t3-figures-ui.ts";
import { FakeDocument, FakeEl, FakeEvent, FakeShadowRoot } from "./fake-dom.ts";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const PDF: ZoteroRef = { libraryID: 1, itemKey: "BM2004AB", attachmentKey: "ATT00001", pageIndex: 6, pageLabel: "997" };
const PAPER = "1:BM2004AB" as PaperKey;
const figChip = (id: string, rect: [number, number, number, number] = [0.1, 0.1, 0.5, 0.5]): ContextChip =>
  ({ id, kind: "area", label: `Figure ${id}`, auto: false, pinned: false, ref: { ...PDF, rect }, image: { mime: "image/png", data: PNG } });

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

const flush = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

interface Calls { consumed: number; rendered: { rect: readonly number[]; paperKey?: PaperKey; ref?: ZoteroRef }[]; listed: number }

function mount(o: { reading?: boolean; context?: "item" | "selection" | "area"; autoAttach?: boolean } = {}) {
  const doc = new FakeDocument();
  Object.assign(doc.defaultView, { requestAnimationFrame: (f: () => void) => setTimeout(f, 0) });
  const root = new FakeShadowRoot(doc);
  const host = new FakeHost({ speed: 0, reading: o.reading, context: o.context ?? "item" });
  const settingsCalls: Record<string, unknown>[] = [];
  const set = host.setSettings.bind(host);
  host.setSettings = async (p) => { settingsCalls.push(p as Record<string, unknown>); await set(p); };
  const calls: Calls = { consumed: 0, rendered: [], listed: 0 };
  const live = new Set<(e: { paperKey: PaperKey; chip: ContextChip } | null) => void>();
  const attach = new Set<(e: { paperKey: PaperKey; chip: ContextChip }) => void>();
  const hover = new Set<(a: boolean) => void>();
  let dragged: DraggedFigure | null = null;
  /** While set, renderFigure waits on it (a slow render the test can overtake). */
  let renderGate: Promise<void> | null = null;
  if (o.autoAttach) void set({ autoAttach: true, t3AutoAttach: true });
  if (host.reading) {
    const base = host.reading;
    const sub = <T,>(s: Set<T>) => (cb: T) => { s.add(cb); return () => { s.delete(cb); }; };
    host.reading = {
      ...base,
      listFigures: async () => { calls.listed++; return [{ id: "f1", pageIndex: 6, pageLabel: "997", label: "Figure 1", rect: [0.1, 0.2, 0.9, 0.6] } as unknown as FigureCandidate]; },
      renderFigure: async (c) => {
        calls.rendered.push({ rect: c.rect, ...(c.paperKey ? { paperKey: c.paperKey } : {}), ...(c.ref ? { ref: c.ref } : {}) });
        const n = calls.rendered.length;
        if (renderGate) await renderGate;
        return figChip(`r${n}`, [...c.rect] as [number, number, number, number]);
      },
      onLiveFigure: sub(live),
      onAttachFigure: sub(attach),
      onFigureDragHover: sub(hover),
      consumeDraggedFigure: () => { calls.consumed++; const d = dragged; dragged = null; return d; },
    } satisfies ReadingHost;
  }
  const panel = mountPanel(root as never, host);
  cleanups.push(() => panel.dispose());
  const q = (sel: string) => root.querySelector(sel);
  const qa = (sel: string) => root.querySelectorAll(sel);
  return {
    root, doc, host, calls, settingsCalls, q, qa,
    gateRender: () => { let release!: () => void; renderGate = new Promise<void>((r) => { release = r; }); return () => { renderGate = null; release(); }; },
    chipLabels: () => qa(".cchips .chip__t").map((e) => e.textContent),
    thumbs: () => qa(".cchips .thumb"),
    emitLive: (chip: ContextChip | null, paperKey: PaperKey = PAPER) => { for (const cb of live) cb(chip ? { paperKey, chip } : null); },
    emitAttach: (chip: ContextChip) => { for (const cb of attach) cb({ paperKey: PAPER, chip }); },
    emitHover: (a: boolean) => { for (const cb of hover) cb(a); },
    setDragged: (d: DraggedFigure | null) => { dragged = d; },
    async send(text: string) {
      const ta = q("textarea.cin") as FakeEl;
      ta.value = text;
      ta.dispatchEvent(new FakeEvent("input"));
      (q(".send") as FakeEl).click();
      await flush(6);
    },
  };
}

const transfer = (data: Record<string, string>) => ({ getData: (k: string) => data[k] ?? "", files: [], items: [], types: Object.keys(data) });

test("without a reading host the stock panel is unchanged: live selections attach, no Auto pill, no figure picker", async () => {
  const p = mount({ context: "selection" });
  await flush();
  assert.equal(p.q(".cauto"), null);
  assert.equal(p.q(".fig-btn"), null);
  assert.ok(p.chipLabels().includes("Text Selection"));
});

test("Auto is off by default with a reading host; the pill writes both setting keys and brings live selections back", async () => {
  const p = mount({ reading: true, context: "selection" });
  await flush();
  const auto = p.q(".cauto") as FakeEl;
  assert.ok(auto, "the Auto pill is shown");
  assert.equal(auto.getAttribute("aria-pressed"), "false");
  assert.ok(!p.chipLabels().includes("Text Selection"), "a live selection waits for Auto");
  assert.ok(p.chipLabels().some((l) => /Bertrand/.test(l)), "the open paper (reader chip) still follows focus");
  auto.click();
  await flush();
  assert.deepEqual(p.settingsCalls.at(-1), { autoAttach: true, t3AutoAttach: true });
  assert.equal(auto.getAttribute("aria-pressed"), "true");
  assert.ok(p.chipLabels().includes("Text Selection"));
  auto.click();
  await flush();
  assert.deepEqual(p.settingsCalls.at(-1), { autoAttach: false, t3AutoAttach: false });
  assert.ok(!p.chipLabels().includes("Text Selection"));
});

test("a live area waits for Auto too", async () => {
  const p = mount({ reading: true, context: "area" });
  await flush();
  assert.equal(p.thumbs().length, 0);
  (p.q(".cauto") as FakeEl).click();
  await flush();
  assert.equal(p.thumbs().length, 1);
});

test("the live figure joins only with Auto on; Add to chat attaches whatever Auto says", async () => {
  const p = mount({ reading: true });
  await flush();
  p.emitLive(figChip("live"));
  await flush();
  assert.equal(p.thumbs().length, 0, "Auto off: the live figure is not attached");
  p.emitAttach(figChip("added"));
  await flush();
  assert.equal(p.thumbs().length, 1, "an explicit Add to chat always attaches");
  (p.q(".cauto") as FakeEl).click();
  await flush();
  assert.equal(p.thumbs().length, 2, "Auto on: the live figure joins");
  p.emitLive(null);
  await flush();
  assert.equal(p.thumbs().length, 1);
});

test("figure picker: the toolbar button lists the paper's figures and attaches one", async () => {
  const p = mount({ reading: true });
  await flush();
  const btn = p.q(".fig-btn") as FakeEl;
  assert.ok(btn && !btn.hidden, "shown while a paper is open");
  btn.click();
  await flush();
  assert.equal(p.calls.listed, 1);
  assert.ok(p.q(".fig-pop") && !(p.q(".fig-pop") as FakeEl).hidden);
});

test("a figure dragged from the reader frame: the veil follows the host's hover, and the figure is taken only on drop", async () => {
  const p = mount({ reading: true });
  await flush();
  const composer = p.q(".composer") as FakeEl;
  p.emitHover(true);
  assert.ok(composer.classList.contains("composer--drop"));
  p.emitHover(false);
  assert.ok(!composer.classList.contains("composer--drop"));

  p.setDragged({ paperKey: PAPER, pageIndex: 6, pageLabel: "997", label: "Figure 3", rect: [0.2, 0.3, 0.8, 0.7] });
  const dt = transfer({ "text/plain": "zotero-figure-drag" });
  for (const type of ["dragenter", "dragover"]) composer.dispatchEvent(new FakeEvent(type, { dataTransfer: dt }));
  assert.equal(p.calls.consumed, 0, "never consumed on dragenter/dragover");
  composer.dispatchEvent(new FakeEvent("drop", { dataTransfer: dt }));
  await flush();
  assert.equal(p.calls.consumed, 1);
  assert.deepEqual(p.calls.rendered.at(-1)?.rect, [0.2, 0.3, 0.8, 0.7]);
  assert.equal(p.thumbs().length, 1);

  // The popover's own drag carries the JSON: rendered without consuming anything.
  composer.dispatchEvent(new FakeEvent("drop", { dataTransfer: transfer({ [FIGURE_DRAG_MIME]: JSON.stringify({ pageIndex: 2, pageLabel: "3", label: "Fig 1", rect: [0, 0, 0.5, 0.5] }) }) }));
  await flush();
  assert.equal(p.calls.consumed, 1);
  assert.equal(p.thumbs().length, 2);
});

test("a figure chip opens the lightbox with Go to source and Adjust crop; Apply replaces the chip with the new cut", async () => {
  const p = mount({ reading: true });
  await flush();
  p.emitAttach(figChip("a1"));
  await flush();
  (p.q(".cchips .thumb__main") as FakeEl).click();
  await flush();
  const go = p.q(".t3-lb__go") as FakeEl;
  assert.ok(go, "Go to source for a PDF figure");
  go.click();
  await flush();
  const opened = p.host.sim.opened.at(-1) as ZoteroRef;
  assert.deepEqual(opened.rect, [0.1, 0.1, 0.5, 0.5], "the figure's own rect goes with it");
  (p.q(".cchips .thumb__main") as FakeEl).click();
  await flush();
  (p.q(".t3-lb__crop-btn") as FakeEl).click();
  await flush();
  assert.deepEqual(p.calls.rendered.at(-1)?.rect, [0, 0, 1, 1], "Adjust crop renders the whole page");
  const apply = p.q(".t3-lb__apply-crop") as FakeEl;
  assert.ok(apply, "the crop editor opens on the full page with the chip's crop");
  apply.click();
  await flush();
  assert.deepEqual(p.calls.rendered.at(-1)?.rect, [0.1, 0.1, 0.5, 0.5]);
  assert.equal(p.thumbs().length, 1, "the old chip is replaced, not added to");
});

test("sent pictures: stored by id, shown as lazy thumbnails in the bubble, and quotes go to source with their text", async () => {
  const p = mount({ reading: true, context: "selection", autoAttach: true });
  await flush();
  p.emitAttach(figChip("s1"));
  await flush();
  await p.send("what does this show?");
  const writes = p.host.sim.writes.filter((w) => w.ev.t === "user");
  const u = writes.at(-1)?.ev;
  assert.ok(u && u.t === "user");
  const pic = u.chips.find((c) => c.kind === "area");
  assert.equal(pic?.imageId, "img1");
  assert.ok(!JSON.stringify(p.host.sim.writes).includes(PNG), "no base64 in the saved chat");
  const thumb = p.q(".ubub .uthumb") as FakeEl;
  assert.ok(thumb, "a thumbnail in the sent bubble");
  await flush();
  assert.ok(p.q(".ubub .uthumb__img"), "loaded through loadSentImage");
  thumb.click();
  await flush();
  assert.ok(p.q(".t3-lb"), "opens the lightbox");
  const quote = p.qa(".ubub__chips .chip").find((e) => /Text Selection/.test(e.textContent)) as FakeEl;
  quote.click();
  await flush();
  assert.match((p.host.sim.opened.at(-1) as ZoteroRef).quote ?? "", /callback rates/);
});

test("Continue in… hands the chat to the terminal, holds sending, and Resume in Zotero takes it back", async () => {
  const p = mount({ reading: true });
  await flush();
  const cont = p.q(".hd__cont") as FakeEl;
  assert.ok(cont.hidden, "nothing to continue before the first message");
  await p.send("hello");
  assert.ok(!cont.hidden);
  cont.click();
  const items = p.qa(".hd__menu .menu__item").map((e) => e.textContent);
  assert.deepEqual(items, ["Copy Claude Desktop command", "Continue in terminal"]);
  (p.q(".hd__menu") as FakeEl).dispatchEvent(new FakeEvent("keydown", { key: "Escape", bubbles: true }));
  assert.ok((p.q(".hd__menu") as FakeEl).hidden, "Escape closes the menu");
  cont.click();
  p.qa(".hd__menu .menu__item").find((e) => e.textContent === "Continue in terminal")!.click();
  await flush(6);
  const bar = p.q(".xbar") as FakeEl;
  assert.ok(!bar.hidden, "the banner shows while handed off");
  assert.match(bar.textContent, /^Copied — paste it in a terminal/, "a short confirmation flashes in the banner");
  assert.ok(cont.hidden);
  assert.ok((p.q(".send") as FakeEl).disabled, "sending waits for Resume");
  const resume = bar.querySelector("button") as FakeEl;
  assert.equal(resume.textContent, "Resume in Zotero");
  resume.click();
  await flush(8);
  assert.ok(bar.hidden);
  assert.ok(p.qa(".msg").some((m) => /Resumed in Zotero/.test(m.textContent)));
});

test("Resume in Zotero renders newer turns replayed from the external app", async () => {
  const p = mount({ reading: true });
  await flush();
  await p.send("First in Zotero");
  const origStart = p.host.runtime.start.bind(p.host.runtime);
  p.host.runtime.start = async (opts) => {
    const s = await origStart(opts);
    return Object.assign(Object.create(Object.getPrototypeOf(s)), s, {
      replayedTurns: 2,
      replayedHistory: [
        { text: "First in Zotero", events: [{ t: "text", turn: "", delta: "ok" }] },
        { text: "Follow-up in Claude Desktop", events: [{ t: "text", turn: "", delta: "Reply from Claude Desktop" }] },
      ],
    });
  };
  (p.q(".hd__cont") as FakeEl).click();
  p.qa(".hd__menu .menu__item").find((e) => e.textContent === "Continue in terminal")!.click();
  await flush(6);
  ((p.q(".xbar") as FakeEl).querySelector("button") as FakeEl).click();
  await flush(8);
  const texts = p.qa(".msg").map((m) => m.textContent);
  assert.ok(texts.some((t) => /Continued elsewhere/.test(t)));
  assert.ok(texts.some((t) => /Follow-up in Claude Desktop/.test(t)));
  assert.ok(texts.some((t) => /Reply from Claude Desktop/.test(t)));
  assert.ok(!texts.some((t) => /may not appear above/.test(t)));
});

test("a Codex chat opens in the Codex app by URL", async () => {
  const p = mount({ reading: true });
  await p.host.setSettings({ backend: "codex" });
  p.host.sim.statuses = p.host.sim.statuses.map((s) => (s.id === "codex" ? { ...s, available: true } : s));
  await flush();
  await p.send("hello");
  (p.q(".hd__cont") as FakeEl).click();
  const open = p.qa(".hd__menu .menu__item").find((e) => /Open in Codex/.test(e.textContent)) as FakeEl;
  assert.ok(open);
  open.click();
  await flush(6);
  assert.match(String(p.host.sim.opened.at(-1)), /^codex:\/\/threads\//);
  assert.ok(!(p.q(".xbar") as FakeEl).hidden);
});

test("a UUID Claude Code chat opens in Claude Desktop by deep link and falls back to copying desktopCmd", async () => {
  const uuid = "0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
  const p = mount({ reading: true });
  const origStart = p.host.runtime.start.bind(p.host.runtime);
  p.host.runtime.start = async (opts) => {
    const s = await origStart(opts);
    return Object.assign(Object.create(Object.getPrototypeOf(s)), s, { sessionId: uuid });
  };
  await flush();
  await p.send("hello");
  (p.q(".hd__cont") as FakeEl).click();
  const items = p.qa(".hd__menu .menu__item").map((e) => e.textContent);
  assert.deepEqual(items, ["Open in Claude Desktop ↗", "Continue in terminal"]);
  p.qa(".hd__menu .menu__item")[0]!.click();
  await flush(6);
  assert.equal(p.host.sim.opened.at(-1), `claude://resume?session=${uuid}`);
  assert.ok(!(p.q(".xbar") as FakeEl).hidden);

  // Fallback when openExternalUrl fails: copies desktopCmd (`claude --desktop --resume <uuid>`).
  const p2 = mount({ reading: true });
  const origStart2 = p2.host.runtime.start.bind(p2.host.runtime);
  p2.host.runtime.start = async (opts) => {
    const s = await origStart2(opts);
    return Object.assign(Object.create(Object.getPrototypeOf(s)), s, { sessionId: uuid });
  };
  p2.host.reading!.openExternalUrl = async () => false;
  await flush();
  await p2.send("hello");
  (p2.q(".hd__cont") as FakeEl).click();
  p2.qa(".hd__menu .menu__item")[0]!.click();
  await flush(6);
  assert.match((p2.q(".xbar") as FakeEl).textContent, /^Copied — paste it in a terminal/);
});

// ───────────────────────────── identity, staleness and focus (Stage 3) ─────────────────────────────

test("a live figure from another paper never joins the open paper's message", async () => {
  const p = mount({ reading: true, autoAttach: true });
  await flush();
  p.emitLive(figChip("elsewhere"), "1:OTHERPAP" as PaperKey);
  await flush();
  assert.equal(p.thumbs().length, 0, "another paper's live figure is not attached");
  p.emitLive(figChip("here"));
  await flush();
  assert.equal(p.thumbs().length, 1, "the open paper's live figure is");
  p.host.sim.setContext("area"); // the reader switches to another paper: its figure leaves
  await flush();
  assert.equal(p.thumbs().length, 1, "only the new paper's live area (Auto on), not the old paper's figure");
});

test("figure renders name their source: a reader-frame drop its paper, Adjust crop the chip's own PDF", async () => {
  const p = mount({ reading: true });
  await flush();
  p.setDragged({ paperKey: "1:OTHERPAP" as PaperKey, pageIndex: 1, pageLabel: "2", label: "Figure 9", rect: [0.2, 0.2, 0.6, 0.6] });
  (p.q(".composer") as FakeEl).dispatchEvent(new FakeEvent("drop", { dataTransfer: transfer({ "text/plain": "zotero-figure-drag" }) }));
  await flush();
  assert.equal(p.calls.rendered.at(-1)?.paperKey, "1:OTHERPAP", "rendered from the paper it was dragged from");
  (p.q(".composer") as FakeEl).dispatchEvent(new FakeEvent("drop", { dataTransfer: transfer({ [FIGURE_DRAG_MIME]: JSON.stringify({ pageIndex: 2, pageLabel: "3", label: "Fig 1", rect: [0, 0, 0.5, 0.5] }) }) }));
  await flush();
  assert.equal(p.calls.rendered.at(-1)?.paperKey, PAPER, "a popover figure comes from the open paper");

  const chip = figChip("crop1");
  p.emitAttach(chip);
  await flush();
  p.qa(".cchips .thumb__main").at(-1)!.click();
  await flush();
  (p.q(".t3-lb__crop-btn") as FakeEl).click();
  await flush();
  assert.deepEqual(p.calls.rendered.at(-1)?.ref, chip.ref, "Adjust crop renders the chip's own PDF page");
  (p.q(".t3-lb__apply-crop") as FakeEl).click();
  await flush();
  assert.deepEqual(p.calls.rendered.at(-1)?.ref, chip.ref);
});

test("a figure render that finishes after the paper or the chat changed is dropped", async () => {
  const p = mount({ reading: true });
  await flush();
  const drop = () => (p.q(".composer") as FakeEl).dispatchEvent(new FakeEvent("drop", { dataTransfer: transfer({ [FIGURE_DRAG_MIME]: JSON.stringify({ pageIndex: 2, pageLabel: "3", label: "Fig 1", rect: [0, 0, 0.5, 0.5] }) }) }));
  let release = p.gateRender();
  drop();
  await flush();
  p.host.sim.setContext("area"); // another paper opened while it rendered
  release();
  await flush();
  assert.equal(p.thumbs().length, 0, "the old paper's figure is not attached to the new one");

  p.host.sim.setContext("item");
  await flush();
  release = p.gateRender();
  drop();
  await flush();
  (p.qa("button.iconbtn").find((b) => b.getAttribute("aria-label") === "New chat") as FakeEl).click(); // a new chat meanwhile
  await flush();
  release();
  await flush();
  assert.equal(p.thumbs().length, 0, "nor to a new chat");

  release = p.gateRender();
  drop();
  await flush();
  release();
  await flush();
  assert.equal(p.thumbs().length, 1, "unchanged paper and chat: attached");
});

test("a drop is read while its event runs: the host's reading starts at once, and data gone after it still lands", async () => {
  const p = mount({ reading: true });
  await flush();
  let live = true;
  const expiring = (data: Record<string, string>) => ({ getData: (k: string) => (live ? data[k] ?? "" : ""), get files() { return live ? [] : null; }, get items() { return live ? [] : null; }, types: Object.keys(data) });
  let hostReads = 0;
  const dropChips = p.host.dropChips.bind(p.host);
  p.host.dropChips = (d) => { hostReads++; return dropChips(d); };
  (p.q(".composer") as FakeEl).dispatchEvent(new FakeEvent("drop", { dataTransfer: expiring({ "text/plain": "hello" }) }));
  assert.equal(hostReads, 1, "dropChips is called inside the drop handler, before any await");
  live = false;
  await flush();

  live = true;
  (p.q(".composer") as FakeEl).dispatchEvent(new FakeEvent("drop", { dataTransfer: expiring({ [FIGURE_DRAG_MIME]: JSON.stringify({ pageIndex: 2, pageLabel: "3", label: "Fig 1", rect: [0, 0, 0.5, 0.5] }) }) }));
  live = false; // the browser empties the DataTransfer when the handler returns
  await flush();
  assert.deepEqual(p.calls.rendered.at(-1)?.rect, [0, 0, 0.5, 0.5]);
  assert.equal(p.thumbs().length, 1);
});

test("Auto switched elsewhere (Settings pane, another window): the pill and the live chips follow", async () => {
  const p = mount({ reading: true, context: "selection" });
  await flush();
  const auto = p.q(".cauto") as FakeEl;
  assert.equal(auto.getAttribute("aria-pressed"), "false");
  p.host.sim.setSettingsElsewhere({ autoAttach: true, t3AutoAttach: true });
  await flush();
  assert.equal(auto.getAttribute("aria-pressed"), "true");
  assert.match(auto.title, /On/);
  assert.ok(p.chipLabels().includes("Text Selection"));
  p.host.sim.setSettingsElsewhere({ autoAttach: false, t3AutoAttach: false });
  await flush();
  assert.equal(auto.getAttribute("aria-pressed"), "false");
  assert.ok(!p.chipLabels().includes("Text Selection"));
});

test("the picture preview keeps Tab inside, and is closed when the panel is drawn again or goes away", async () => {
  const p = mount({ reading: true });
  await flush();
  const base = p.doc.listenerCount("keydown", true);
  p.emitAttach(figChip("lb1"));
  await flush();
  (p.q(".cchips .thumb__main") as FakeEl).click();
  await flush();
  const box = p.q(".t3-lb") as FakeEl;
  assert.ok(box);
  assert.equal(p.doc.listenerCount("keydown", true), base + 1);
  const buttons = box.querySelectorAll("button").filter((b) => !b.disabled && !b.hidden);
  assert.ok(buttons.length >= 2);
  buttons.at(-1)!.focus();
  box.dispatchEvent(new FakeEvent("keydown", { key: "Tab" }));
  assert.equal(p.doc.activeElement, buttons[0], "Tab from the last control wraps to the first");
  box.dispatchEvent(new FakeEvent("keydown", { key: "Tab", shiftKey: true }));
  assert.equal(p.doc.activeElement, buttons.at(-1), "Shift+Tab from the first wraps to the last");

  p.host.sim.setSettingsElsewhere({ uiLanguage: "de" }); // relabel: everything is drawn again
  await flush();
  assert.equal(p.q(".t3-lb"), null);
  assert.equal(p.doc.listenerCount("keydown", true), base, "its document key listener is gone with it");

  (p.q(".cchips .thumb__main") as FakeEl).click();
  await flush();
  assert.equal(p.doc.listenerCount("keydown", true), base + 1);
  cleanups.pop()!(); // dispose the panel
  assert.equal(p.doc.listenerCount("keydown", true), base, "disposing the panel closes it");
});

test("the Figures popover takes keyboard focus when it opens", async () => {
  const p = mount({ reading: true });
  await flush();
  (p.q(".fig-btn") as FakeEl).click();
  await flush();
  const active = p.doc.activeElement as FakeEl | null;
  assert.ok(active && active.classList.contains("fig-card__main"), `focus is on the first figure, got ${active?.className}`);
  assert.ok(active.closest(".fig-pop"));
});

test("the fake host opens only Codex thread and Claude Desktop resume URLs with a lowercase UUID, like the real one", async () => {
  const p = mount({ reading: true });
  const open = p.host.reading!.openExternalUrl!;
  const uuid = "0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
  assert.equal(await open(`codex://threads/${uuid}`), true);
  assert.equal(await open(`claude://resume?session=${uuid}`), true);
  for (const bad of [
    `codex://threads/${uuid.toUpperCase()}`, "codex://threads/abc", `codex://threads/${uuid}?x=1`,
    `https://example.com/${uuid}`, `codex://threads/${uuid}\n`,
    `claude://resume?session=${uuid.toUpperCase()}`, `claude://resume?session=${uuid}&x=1`,
    `claude://resume?session=${uuid}\n`, "claude://code/new", "claude://resume",
  ]) {
    assert.equal(await open(bad), false, bad);
  }
  assert.deepEqual(p.host.sim.opened.filter((u) => typeof u === "string"), [`codex://threads/${uuid}`, `claude://resume?session=${uuid}`]);
});

// ───────────────────────────── per-paper chats (Stock ACP) ─────────────────────────────

function mountWithPapers(o: { initialPaper?: [PaperKey, string] | null; chatPerPaper?: boolean; beforeMount?: (host: FakeHost) => void } = {}) {
  const doc = new FakeDocument();
  Object.assign(doc.defaultView, { requestAnimationFrame: (f: () => void) => setTimeout(f, 0) });
  const root = new FakeShadowRoot(doc);
  const host = new FakeHost({ speed: 0, reading: true, noHistory: true });
  if (o.chatPerPaper === false) void host.setSettings({ chatPerPaper: false });
  const listeners = new Set<() => void>();
  let current: ContextChip[] = [];
  const makeReader = (key: PaperKey, label: string): ContextChip => {
    const [lib, itemKey] = key.split(":");
    return { id: `reader:${itemKey}`, kind: "reader", label, auto: true, pinned: false, ref: { libraryID: Number(lib), itemKey, attachmentKey: `ATT-${itemKey}`, pageIndex: 0, pageLabel: "1" } };
  };
  if (o.initialPaper) current = [makeReader(o.initialPaper[0], o.initialPaper[1])];
  host.currentContext = () => current;
  const origOnCtx = host.onContextChange.bind(host);
  host.onContextChange = (cb) => {
    const off = origOnCtx(cb);
    listeners.add(cb);
    return () => { off(); listeners.delete(cb); };
  };
  o.beforeMount?.(host);
  const api = mountPanel(root as unknown as ShadowRoot, host);
  cleanups.push(() => api.dispose());
  const q = (sel: string) => root.querySelector(sel) as FakeEl | null;
  const qa = (sel: string) => root.querySelectorAll(sel) as FakeEl[];
  return {
    host, doc, root, q, qa,
    setPaper(paper: [PaperKey, string] | null) {
      current = paper ? [makeReader(paper[0], paper[1])] : [];
      for (const cb of [...listeners]) cb();
    },
    msgs: () => qa(".msg").map((e) => e.textContent),
    async send(text: string) {
      const ta = q("textarea.cin") as FakeEl;
      ta.value = text;
      ta.dispatchEvent(new FakeEvent("input"));
      (q(".send") as FakeEl).click();
      await flush(8);
    },
  };
}

const PAPER_A: [PaperKey, string] = ["1:PAPA0001", "Attention Is All You Need"];
const PAPER_B: [PaperKey, string] = ["1:PAPB0002", "Deep Residual Learning"];
const PAPER_C: [PaperKey, string] = ["1:PAPC0003", "LoRA"];

test("per-paper chats switch automatically on PDF tab changes and tag saved sessions with paperKey", async () => {
  const p = mountWithPapers({ initialPaper: PAPER_A });
  await flush(4);
  await p.send("Question on Attention");
  assert.ok(p.msgs().some((m) => m.includes("Question on Attention")));
  const savedA = (await p.host.sessions()).find((s) => s.paperKey === PAPER_A[0]);
  assert.ok(savedA, "Paper A session carries paperKey");

  p.setPaper(PAPER_B);
  await flush(8);
  assert.equal(p.msgs().length, 0, "new paper starts a fresh chat");
  await p.send("Question on ResNet");
  assert.ok(p.msgs().some((m) => m.includes("Question on ResNet")));
  const savedB = (await p.host.sessions()).find((s) => s.paperKey === PAPER_B[0]);
  assert.ok(savedB && savedB.id !== savedA.id);

  p.setPaper(PAPER_A);
  await flush(8);
  assert.ok(p.msgs().some((m) => m.includes("Question on Attention")));
  assert.ok(!p.msgs().some((m) => m.includes("Question on ResNet")));

  p.setPaper(PAPER_B);
  await flush(8);
  assert.ok(p.msgs().some((m) => m.includes("Question on ResNet")));
  assert.ok(!p.msgs().some((m) => m.includes("Question on Attention")));
});

test("per-paper chats preserve unsent drafts per paper and keep the open chat on Library view", async () => {
  const p = mountWithPapers({ initialPaper: PAPER_A });
  await flush(4);
  await p.send("First on A");
  const ta = p.q("textarea.cin") as FakeEl;
  ta.value = "Draft for A";
  ta.dispatchEvent(new FakeEvent("input"));
  p.setPaper(null); // Library view
  await flush(6);
  assert.ok(p.msgs().some((m) => m.includes("First on A")), "Library view leaves current chat intact");
  assert.equal((p.q("textarea.cin") as FakeEl).value, "Draft for A");

  p.setPaper(PAPER_B);
  await flush(8);
  assert.equal((p.q("textarea.cin") as FakeEl).value, "");
  (p.q("textarea.cin") as FakeEl).value = "Draft for B";
  (p.q("textarea.cin") as FakeEl).dispatchEvent(new FakeEvent("input"));

  p.setPaper(PAPER_A);
  await flush(8);
  assert.equal((p.q("textarea.cin") as FakeEl).value, "Draft for A");
  p.setPaper(PAPER_B);
  await flush(8);
  assert.equal((p.q("textarea.cin") as FakeEl).value, "Draft for B");
});

test("switching PDF tabs while streaming defers cleanly with a stable Switch now button and switches on turn end", async () => {
  let finish!: () => void;
  const p = mountWithPapers({
    initialPaper: PAPER_A,
    beforeMount: (host) => {
      const origStart = host.runtime.start.bind(host.runtime);
      host.runtime.start = async (opts) => {
        const s = await origStart(opts);
        const origPrompt = s.prompt.bind(s);
        s.prompt = async (inp) => {
          const gate = new Promise<void>((r) => { finish = r; });
          const emit = (s as unknown as { emit?: (e: unknown) => void }).emit;
          void emit;
          const run = origPrompt(inp);
          await gate;
          await run;
        };
        return s;
      };
    },
  });
  await flush(4);
  const ta = p.q("textarea.cin") as FakeEl;
  ta.value = "Long answer on A";
  ta.dispatchEvent(new FakeEvent("input"));
  (p.q(".send") as FakeEl).click();
  await flush(4);

  p.setPaper(PAPER_B);
  await flush(4);
  const bars = p.qa(".shellbar").filter((e) => !e.hidden);
  assert.equal(bars.length, 1);
  const btn1 = bars[0]!.querySelector("button") as FakeEl;
  assert.equal(btn1.textContent, "Switch now");
  // Triggering another context event keeps the exact same button element.
  p.setPaper(PAPER_B);
  await flush(2);
  assert.equal(bars[0]!.querySelector("button"), btn1);
  assert.ok(p.msgs().some((m) => m.includes("Long answer on A")), "still on Paper A while streaming");

  finish();
  await flush(10);
  assert.equal(p.qa(".shellbar").filter((e) => !e.hidden).length, 0);
  assert.equal(p.msgs().length, 0, "switches to fresh Paper B chat once Paper A finishes");
});

test("New chat (+) stays blank on the same paper and replaces it as latest on send; older stays in History", async () => {
  const p = mountWithPapers({ initialPaper: PAPER_A, beforeMount: (h) => { void h.setSettings({ titleSource: "question" }); } });
  await flush(4);
  await p.send("Old A");
  p.qa("button").find((b) => b.getAttribute("aria-label") === "New chat")!.click();
  await flush(6);
  assert.equal(p.msgs().length, 0);
  await p.send("New A");
  const all = (await p.host.sessions()).filter((s) => s.paperKey === PAPER_A[0]);
  assert.equal(all.length, 2, "both chats stay in History");

  // Reopen the older chat from History: stays open on Paper A.
  const older = all.sort((a, b) => a.updatedAt - b.updatedAt)[0]!;
  p.qa("button").find((b) => b.getAttribute("aria-label") === "History")!.click();
  await flush(4);
  const oldBtn = p.qa(".hrow__main").find((e) => e.textContent.includes("Old A"))!;
  oldBtn.click();
  await flush(6);
  assert.ok(p.msgs().some((m) => m.includes("Old A")));
  assert.ok(!p.msgs().some((m) => m.includes("New A")));
  assert.equal(older.paperKey, PAPER_A[0]);
});

test("chatPerPaper: false keeps one shared chat across papers", async () => {
  const p = mountWithPapers({ initialPaper: PAPER_A, chatPerPaper: false });
  await flush(4);
  await p.send("Shared question");
  p.setPaper(PAPER_B);
  await flush(6);
  assert.ok(p.msgs().some((m) => m.includes("Shared question")));
});

test("opening the panel on a paper loads its latest saved chat, and rapid switches land on the final paper", async () => {
  const seeded: FakeHost[] = [];
  const p1 = mountWithPapers({ initialPaper: PAPER_A });
  await flush(4);
  await p1.send("Saved on A");
  const sessionsA = await p1.host.sessions();
  const eventsA = await p1.host.loadEvents(sessionsA[0]!.id);
  seeded.push(p1.host);

  const p2 = mountWithPapers({
    initialPaper: PAPER_A,
    beforeMount: (host) => {
      host.sessions = async () => sessionsA;
      host.loadEvents = async (id) => (id === sessionsA[0]!.id ? eventsA : []);
    },
  });
  await flush(8);
  assert.ok(p2.msgs().some((m) => m.includes("Saved on A")));

  // Rapid A -> B -> C with staggered async sessions() responses lands on C.
  const resolvers: (() => void)[] = [];
  let origSessions!: FakeHost["sessions"];
  const p3 = mountWithPapers({
    initialPaper: PAPER_A,
    beforeMount: (host) => {
      origSessions = host.sessions.bind(host);
      host.sessions = () => new Promise((res) => { resolvers.push(() => void origSessions().then(res)); });
    },
  });
  await flush(2);
  p3.setPaper(PAPER_B);
  p3.setPaper(PAPER_C);
  await flush(2);
  p3.host.sessions = origSessions;
  while (resolvers.length) resolvers.shift()!();
  await flush(8);
  assert.equal(p3.msgs().length, 0);
  await p3.send("On C");
  const savedC = (await p3.host.sessions()).find((s) => s.paperKey === PAPER_C[0]);
  assert.ok(savedC, "final send tags Paper C");
});
