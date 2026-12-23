// The panel's shell: decides which panel fills the shadow root, the stock ACP one (index.ts) or the T3 reading margin
// (t3-chat.ts), and moves between them when the settings say so. It owns the T3 port's lease (openT3/closeT3), the
// loading and error screens around it, and the settings screen while T3 is on (the stock panel has its own).
//
// One rule decides everything: `reconcile()` compares what the settings want with what is shown. It runs after any
// change (saved here or elsewhere, a screen left, a turn ended), so no caller has to know what should happen next.
import type { BackendStatus, ContextChip, MountPanel, PanelHost } from "../types.ts";
import type { ReadingPort } from "../t3/contracts.ts";
import { Look } from "./appearance.ts";
import { env, errMessage, h, icon, initEnv, setKids } from "./dom.ts";
import { activeProvider, t3BindingKey } from "./settings-model.ts";
import { settingsView } from "./settings.ts";
import { STYLES } from "./styles.ts";
import { mountReading } from "./t3-chat.ts";
import { resolveLanguage, setLanguage, language } from "../i18n.ts";

type Handle = ReturnType<MountPanel>;

export interface StockDraft { text: string; chips: ContextChip[] }

/** What the shell needs of the stock panel. */
export interface StockPanel {
  readonly handle: Handle;
  /** An answer is under way. */
  readonly busy: boolean;
  /** Its settings or welcome screen is open. */
  readonly configuring: boolean;
  takeDraft(): StockDraft;
  restoreDraft(d: StockDraft): void;
  /** A notice under the header; none hides it. */
  setShellBar(...kids: HTMLElement[]): void;
}

/** How long a close may hold up what comes next: a bridge that does not answer must not trap the user in T3. */
const CLOSE_WAIT = 4000;

/** Waits between tries while another window still holds the project before (it lets go when it hears of the change). */
const CONFLICT_WAITS = [150, 300, 600, 1200, 2400];
/** No further try after this long: openT3() may itself wait for the other window before it refuses. */
const CONFLICT_FOR = 5000;
/** The T3 layer throws plain `{ code, message }` faults. */
const isLeaseConflict = (e: unknown): boolean =>
  (e as { code?: unknown } | null)?.code === "conflict" && /other Zotero windows/i.test(detailOf(e));
const detailOf = (e: unknown): string => { const m = (e as { message?: unknown } | null)?.message; return typeof m === "string" ? m : errMessage(e); };

/** `stock` makes the ACP panel in `root`; it calls `changed` whenever its settings, screen or busy state may have changed. */
export function mountShell(root: ShadowRoot, host: PanelHost, stock: (changed: () => void) => StockPanel): Handle {
  if (!host.openT3) return host.t3 ? mountReading(root, host, host.t3) : stock(() => {}).handle;

  const locked = !!host.t3Locked;
  const T3 = "t3:";
  /** The panel the settings ask for: "acp", or T3 with the binding its port was opened for. */
  const wanted = (): string => {
    const s = host.getSettings();
    return locked ? T3 : activeProvider(s) === "t3" ? T3 + t3BindingKey(s.t3) : "acp";
  };

  const { win } = env; // this panel's window: `env` follows the last panel mounted in any window
  let disposed = false;
  let generation = 0; // each switch is one; an openT3() that comes back to another generation is let go
  let shown = "";
  let panel: StockPanel | null = null;
  let reading: ReturnType<typeof mountReading> | null = null;
  let port: ReadingPort | null = null;
  let readingLanguage = "";
  let failed = false;
  /** The failure was another window's project in the way. */
  let conflicted = false;
  let retryTimer: number | undefined;
  /** The panel that shows the waiting switch: its notice is made once, so its button keeps focus and clicks while text streams in. */
  let deferredOn: StockPanel | null = null;
  let screen: { remove(): void; body: HTMLElement; app: HTMLElement } | null = null;
  let settings: { remove(): void; app: HTMLElement } | null = null;
  let draft: StockDraft | null = null;
  let wantsFocus = false;

  // ───────────────────────────── the lease ─────────────────────────────

  /** openT3() was called since the last close. */
  let leased = false;
  let opening: Promise<void> | null = null;
  let closing: Promise<void> = Promise.resolve();

  function close(): Promise<void> {
    leased = false;
    return (closing = new Promise<void>((done) => {
      const timer = win.setTimeout(done, CLOSE_WAIT);
      void Promise.resolve().then(() => host.closeT3?.()).catch(() => {}).then(() => { win.clearTimeout(timer); done(); });
    }));
  }

  async function open(gen: number, tries = 0, since = Date.now()): Promise<void> {
    await opening; // one that was superseded gives its lease back first, or that would take this one's
    await closing;
    if (gen !== generation) return;
    leased = true;
    const run = (async () => {
      try {
        const p = await host.openT3!();
        if (gen !== generation) { await close(); return; }
        port = p;
        mountT3();
      } catch (e) {
        if (gen !== generation) return;
        const wait = isLeaseConflict(e) && Date.now() - since < CONFLICT_FOR ? CONFLICT_WAITS[tries] : undefined;
        if (wait === undefined) { paintError(detailOf(e)); conflicted = isLeaseConflict(e); return; }
        retryTimer = win.setTimeout(() => { if (gen === generation) void open(gen, tries + 1, since); }, wait);
      }
    })();
    opening = run;
    await run;
    if (opening === run) opening = null;
  }

  // ───────────────────────────── switching ─────────────────────────────

  let queued = false;
  /** After the call that reported the change: it may still be using the panel that is about to go. */
  function changed(): void {
    if (queued || disposed) return;
    queued = true;
    queueMicrotask(() => { queued = false; reconcile(); });
  }

  function reconcile(): void {
    if (disposed) return;
    const want = wanted();
    if (settings) { // never taken away: leaving it reconciles
      if (leased && want !== shown && want !== "acp") release();
      cover(); // the panel underneath may have been drawn again
      return;
    }
    if (panel && (want === shown || panel.configuring)) { undefer(); return; }
    if (want === shown) { if (conflicted) void go(want); return; }
    if (panel?.busy) { deferSwitch(panel); return; }
    void go(want);
  }

  /** Under the settings screen: T3 is bound to another project now. The old port is let go at once, since other windows
   *  cannot open the new project while one still holds it; ours opens when the settings are left. */
  function release(): void {
    supersede();
    shown = "";
    teardown();
    void close();
  }

  /** Whatever is still opening, or waiting to try again, is for nothing. */
  function supersede(): number {
    win.clearTimeout(retryTimer);
    return ++generation;
  }

  function undefer(): void {
    deferredOn?.setShellBar();
    deferredOn = null;
  }

  /** An answer is streaming: it is finished first, unless the user would rather not wait. */
  function deferSwitch(p: StockPanel): void {
    if (deferredOn === p) return;
    deferredOn = p;
    p.setShellBar(
      h("span.shellbar__t", null, "Switching to T3 Code when this answer finishes"),
      h("button.lnk", { type: "button", onclick: () => { if (panel === p && wanted() !== shown) void go(wanted()); } }, "Switch now"));
  }

  async function go(want: string): Promise<void> {
    const gen = supersede();
    shown = want;
    teardown();
    if (leased) { if (want === "acp") paintBusy("Closing T3 Code…"); void close(); }
    if (want === "acp") {
      await closing;
      if (gen === generation) mountStock();
      return;
    }
    paintBusy("Opening T3 Code…");
    await open(gen);
  }

  /** Take down whatever shows (never the settings screen); the chat is saved as it stands, and its unsent draft kept here. */
  function teardown(): void {
    const p = panel, r = reading;
    if (p) draft = p.takeDraft();
    if (root.activeElement) wantsFocus = true; // the keyboard was in here: it goes on in what comes next
    panel = deferredOn = reading = port = null;
    failed = conflicted = false;
    dropScreen();
    p?.handle.dispose();
    r?.dispose();
  }

  function mountStock(): void {
    dropScreen();
    initEnv(root);
    panel = stock(changed);
    if (draft && (draft.text || draft.chips.length)) panel.restoreDraft(draft);
    draft = null;
    cover(); // the settings may have been opened while T3 was closing
    takeFocus();
  }

  function mountT3(): void {
    dropScreen();
    reading = mountReading(root, host, port!, { onSettings: locked ? undefined : () => openSettings() });
    readingLanguage = language();
    cover();
    takeFocus();
  }

  function takeFocus(): void {
    if (!wantsFocus || settings) return;
    wantsFocus = false;
    (panel?.handle ?? reading)?.focusComposer();
  }

  // ───────────────────────────── the shell's own screens ─────────────────────────────

  /** An app element of ours in the root, styled as the panels are. */
  function surface(view: string, ...kids: HTMLElement[]) {
    initEnv(root);
    const app = h("div.zmc", { dataset: { theme: host.theme(), view } }, ...kids);
    const look = new Look(app, host);
    look.apply();
    const style = h("style", { text: STYLES });
    root.append(style, app);
    return { app, look, remove: () => { style.remove(); app.remove(); } };
  }

  /** The settings screen lies over the panel, which stays as it is underneath. */
  function cover(): void {
    for (const c of [...root.children] as HTMLElement[]) if (c.classList.contains("zmc") && c !== settings?.app) c.hidden = !!settings;
  }

  function screenBody(): HTMLElement {
    if (!screen) {
      const btn = (label: string, ic: "close" | "gear", onclick: () => void) => h("button.iconbtn.iconbtn--sm", { type: "button", title: label, "aria-label": label, onclick }, icon(ic));
      const body = h("div.shell__body");
      const s = surface("shell",
        h("header.hd.hd--t3", null,
          btn("Close", "close", () => root.host.dispatchEvent(new win.CustomEvent("zmc-close", { bubbles: true, composed: true }))),
          h("span.hd__paper", null, "T3 Code"),
          ...(locked ? [] : [btn("Settings", "gear", () => openSettings())])),
        body);
      screen = { ...s, body };
      cover();
    }
    return screen.body;
  }

  function dropScreen(): void { screen?.remove(); screen = null; }

  function paintBusy(text: string): void {
    setKids(screenBody(), h("div.shell__msg", { role: "status" }, h("span.spin", { "aria-hidden": "true" }), h("p.shell__t", null, text)));
  }

  function paintError(detail: string): void {
    failed = true;
    setKids(screenBody(), h("div.shell__msg", { role: "alert" },
      h("span.shell__i", null, icon("warn")),
      h("p.shell__t", null, "Couldn't open T3 Code"),
      detail ? h("p.shell__d", null, detail) : null,
      h("div.shell__acts", null,
        h("button.btn.btn--sm.btn--solid", { type: "button", onclick: () => void go(wanted()) }, "Retry"),
        locked ? null : h("button.btn.btn--sm", { type: "button", onclick: () => openSettings() }, "Open Settings"))));
  }

  // ───────────────────────────── settings over T3 ─────────────────────────────

  const applyLanguage = () => setLanguage(resolveLanguage(host.getSettings().uiLanguage, host.locale()));

  function openSettings(at?: string): void {
    if (settings || disposed || locked) return;
    let statuses: BackendStatus[] | null = null;
    let image = host.getSettings().appearance.image;
    const s = surface("settings");
    const drawnIn = language();
    /** Not what setLanguage() says: the panel underneath may have applied the change first. */
    const relabelled = () => { applyLanguage(); if (language() === drawnIn) return false; relabel(); return true; };
    /** The language changed: the whole screen is drawn again in it. */
    const relabel = () => { closeOverlay(); openSettings("#look"); };
    const onChanged = () => { changed(); relabelled(); };
    const view = settingsView(host, {
      back: closeSettings,
      statuses: () => statuses,
      refreshStatuses: () => void host.runtime.detect().then((x) => { statuses = x; view.render(); }, () => {}),
      changed: onChanged,
      look: s.look,
    });
    s.app.append(h("div.viewhost", null, view.el));
    s.app.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || e.defaultPrevented || (e.target as HTMLElement | null)?.tagName === "SELECT") return;
      e.preventDefault();
      closeSettings();
    });
    const off = host.onSettingsChange(() => {
      if (relabelled()) return;
      const now = host.getSettings().appearance.image;
      if (now !== image) { image = now; s.look.setImage(null); } else s.look.apply();
      view.render();
    });
    settings = { app: s.app, remove: () => { off(); s.remove(); } };
    cover();
    (s.app.querySelector(".vw__head button") as HTMLElement | null)?.focus({ preventScroll: true });
    if (at) s.app.querySelector(at)?.scrollIntoView({ block: "start" });
  }

  function closeOverlay(): void { settings?.remove(); settings = null; cover(); }

  /** Back: what was changed is applied now. A failed opening is tried again, since the settings are where one goes to fix it. */
  function closeSettings(): void {
    closeOverlay();
    if (wanted() !== shown || failed) { wantsFocus = true; void go(wanted()); return; }
    if (panel) { teardown(); wantsFocus = true; mountStock(); return; } // mounted under the settings, so unused yet: it starts with what was saved in them
    if (reading && port && language() !== readingLanguage) { reading.dispose(); mountT3(); } else reading?.refresh();
    reading?.focusComposer();
  }

  // ───────────────────────────── start and end ─────────────────────────────

  const offs = [
    host.onSettingsChange(changed),
    host.onThemeChange(() => { for (const x of [screen, settings]) if (x) x.app.dataset.theme = host.theme(); }),
  ];
  applyLanguage();
  shown = wanted();
  if (shown === "acp") mountStock(); else void go(shown);

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      supersede();
      for (const off of offs) off();
      settings?.remove();
      settings = null;
      teardown();
      root.replaceChildren();
      if (leased) void close();
    },
    focusComposer() {
      if (settings) return;
      const h = panel?.handle ?? reading;
      if (h) h.focusComposer(); else wantsFocus = true;
    },
    runPrompt(slot) { if (!settings) (panel?.handle ?? reading)?.runPrompt(slot); },
  };
}
