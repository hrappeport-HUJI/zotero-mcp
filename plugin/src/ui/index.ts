// The panel: `mountPanel(root, host)` renders into a shadow root and returns its handle. This file wires
// the parts together: header, the feed and composer (the chat), and the other screens. The conversation is
// in chat.ts, setup health in health.ts, and the DOM of each part in messages / composer / views.
import type { BackendId, Catalog, ContextChip, HandoffTarget, MountPanel, PanelHost, ZoteroRef } from "../types.ts";
import { inWindow, parseFigureDrag, readerPageOf } from "./t3-chat.ts";
import { FIGURE_DRAG_MIME } from "./t3-figures-ui.ts";
import { closeModals, hasGenuinePdfRef, openLightbox } from "./t3-lightbox.ts";
import type { NormRect } from "./t3-lightbox.ts";
import type { PaperKey } from "../t3/contracts.ts";
import { STYLES } from "./styles.ts";
import { Look } from "./appearance.ts";
import { clear, cleanTitle, clip, copyText, env, errMessage, h, icon, initEnv, setKids } from "./dom.ts";
import { Composer } from "./composer.ts";
import { imageChips, imageFiles } from "./images.ts";
import { chatStats, contextFill, sentLine } from "./economy.ts";
import type { Choices, SlashItem } from "./composer.ts";
import { Chat } from "./chat.ts";
import { ChipState } from "./context.ts";
import { BLOCKING, Health } from "./health.ts";
import { Feed } from "./messages.ts";
import { answerNote } from "./notes.ts";
import { answerText, promptFor } from "./transcript.ts";
import { settingsView } from "./settings.ts";
import { activeProvider, chooseBackend, ownProviders } from "./settings-model.ts";
import { mountShell } from "./shell.ts";
import type { StockDraft, StockPanel } from "./shell.ts";
import { BACKEND_LABEL, BACKENDS, emptyState, historyView, setupCard, statusView } from "./views.ts";
import { welcomeView } from "./welcome.ts";
import { enabledSkills, invocationText, parseInvocation, pinned, skillPath } from "./skills-model.ts";
import { resolveLanguage, setLanguage, t } from "../i18n.ts";

type View = "chat" | "history" | "settings" | "status" | "welcome";

/** Live reader context that, with a reading host, joins the next message only while Auto is on. */
const HANDED_OFF = "Continued elsewhere — close it there to continue here";
const AUTO_KINDS = new Set<ContextChip["kind"]>(["selection", "annotation", "area"]);


/** The open paper's key (`libraryID:itemKey` of the reader chip), as the reading host names papers; null with no paper open. */
function paperKeyOf(live: readonly ContextChip[]): PaperKey | null {
  const ref = live.find((c) => c.kind === "reader")?.ref;
  return ref?.itemKey ? (`${ref.libraryID}:${ref.itemKey}` as PaperKey) : null;
}

export const mountPanel: MountPanel = (root, host) => {
  initEnv(root);
  return mountShell(root, host, (changed) => new Panel(root, host, changed));
};

/** The stock (ACP) panel. Which panel shows, this one or the T3 reading margin, is the shell's business (shell.ts). */
class Panel implements StockPanel {
  readonly handle: ReturnType<MountPanel>;
  private root: ShadowRoot;
  /** The window this panel is in: `env` follows the last panel mounted in any window. */
  private readonly doc = env.doc;
  private readonly win = env.win;
  private host: PanelHost;
  private chat: Chat;
  private health: Health;
  private chips: ChipState;
  // Drawn by build(), and again when the interface language changes (relabel).
  private feed!: Feed;
  private composer!: Composer;
  private app!: HTMLElement;
  private styleEl!: HTMLElement;
  private chatEl!: HTMLElement;
  private viewEl!: HTMLElement;
  private setupSlot!: HTMLElement;
  private statusBtn!: HTMLButtonElement;
  private accountEl!: HTMLElement;
  private historyBtn!: HTMLButtonElement;
  /** The chat's name at the top; click to rename. Drawn by build()/render(), rebuilt by relabel(). */
  private titleBtn!: HTMLButtonElement;
  /** The inline rename input while it is open; render() must leave it alone. */
  private titleInput: HTMLInputElement | null = null;
  private look!: Look;
  /** "Continue in… ↗": hand the open chat to the agent's own app or a terminal. */
  private contBtn!: HTMLButtonElement;
  private contMenu!: HTMLElement;
  /** Above the composer while the chat is handed off: Resume in Zotero. */
  private extBar!: HTMLElement;
  private extFlash: string | null = null;
  private resuming = false;
  /** The reader's live figure (Auto on) and the paper it is in, and the crop each figure chip was cut with. */
  private liveFig: { paperKey: PaperKey; chip: ContextChip } | null = null;
  private cropRects = new Map<string, NormRect>();

  private view: View = "chat";
  private activeView: { render?: () => void; refresh?: () => void } | null = null;
  private pendingRender = false;
  private disposed = false;
  private emptyShown: boolean | null = null;
  private autoPicked = false;
  private disposers: (() => void)[] = [];
  private catalogs = new Map<BackendId, Catalog>();
  /** What decides which agent runs and whether it can (agentKey): a settings change that leaves it alone starts no check and closes no session. */
  private agentKey = "";
  private seenImage: string;
  /** The shell's notice under the header (a switch to T3 Code waiting for the answer); it outlives a rebuild. */
  private shellBar!: HTMLElement;
  /** The per-paper switch notice under the header (waiting for an answer before moving to a newly opened PDF); outlives a rebuild. */
  private paperBar!: HTMLElement;
  private activePaper: PaperKey | null = null;
  private paperDrafts = new Map<PaperKey, StockDraft>();
  private pendingPaper: { key: PaperKey; title: string } | null = null;
  private switchEpoch = 0;
  /** Tells the shell that the settings, the screen or the busy state may have changed. */
  private changed: () => void;

  constructor(root: ShadowRoot, host: PanelHost, changed: () => void = () => {}) {
    this.root = root;
    this.changed = changed;
    this.shellBar = h("div.shellbar", { role: "status", hidden: true });
    this.paperBar = h("div.shellbar", { role: "status", hidden: true });
    this.host = host;
    this.activePaper = this.readerPaperKey();
    this.chips = new ChipState({ currentContext: () => this.liveContext() });
    this.seenImage = host.getSettings().appearance.image;
    this.health = new Health(host, () => this.onHealth());
    this.chat = new Chat({
      host,
      onChange: () => { this.scheduleRender(); this.changed(); },
      blockReason: () => this.health.blockReason(),
      turnEnded: (stop) => this.feed.announce(stop === "end_turn" ? t("chat.answerFinished") : t("chat.turnEnded")),
      setupFailed: () => void this.health.refresh(),
      sessionChanged: () => void this.loadCatalog(false), // the pickers; a session that came up has also said what its agent offers
      shownChanged: () => this.refreshChips(),
      expand: (text, cwd) => this.expand(text, cwd),
    });
    this.applyLanguage();
    this.agentKey = this.readAgentKey();
    this.build();

    this.disposers.push(host.onContextChange(() => { this.refreshChips(); void this.syncPaper(); }), host.onThemeChange(() => { this.app.dataset.theme = host.theme(); }),
      host.onSettingsChange(() => this.onOutsideSettings()));
    this.wireReading();
    const outside = (e: Event) => { if (!this.contMenu.hidden && !e.composedPath().some((n) => n === this.contMenu || n === this.contBtn)) this.closeCont(); };
    this.doc.addEventListener("pointerdown", outside, true);
    this.disposers.push(() => this.doc.removeEventListener("pointerdown", outside, true));
    this.refreshChips();
    this.onHealth();
    this.applyBehavior();
    void this.loadCatalog(false);
    this.render();
    void this.health.refresh();
    if (!host.getSettings().welcomed) this.show("welcome");
    else if (this.activePaper && host.getSettings().chatPerPaper) void this.loadPaperOnOpen(this.activePaper);

    this.handle = {
      dispose: () => this.dispose(),
      focusComposer: () => { if (this.view !== "welcome") this.show("chat"); if (this.view === "chat") this.composer.focus(); },
      runPrompt: (slot) => this.runPinned(slot),
    };
  }

  // ───────────────────────────── for the shell ─────────────────────────────

  get busy(): boolean { return this.chat.busy; }
  /** The user is in the settings or the welcome: a panel switch waits until they leave. */
  get configuring(): boolean { return this.view === "settings" || this.view === "welcome"; }
  /**
   * What is typed, added by hand or pinned but not sent. A message still on its way to the saved chat (its pictures are
   * being stored) comes back whole, before whatever was typed since: with all it was about, wherever the user is by then.
   */
  takeDraft(): StockDraft {
    const typed = this.composer.ta.value;
    const chips = this.chips.current().filter((c) => !c.auto || c.pinned);
    const m = this.chat.unsent;
    if (!m) return { text: typed, chips };
    const carried = m.chips.map((c) => (c.auto && !c.pinned ? { ...c, auto: false } : c));
    return {
      text: typed.trim() ? `${m.text}\n\n${typed}` : m.text,
      chips: [...carried.filter((c) => !chips.some((x) => x.id === c.id)), ...chips],
    };
  }
  restoreDraft(d: StockDraft): void {
    for (const c of d.chips) this.chips.restore(c);
    this.composer.setText(d.text);
    this.refreshChips();
  }
  setShellBar(...kids: HTMLElement[]): void { this.shellBar.hidden = !kids.length; setKids(this.shellBar, kids); }

  /** The DOM: header, feed, composer, the view host. The chat, its session and the chips live outside it. */
  private build(): void {
    const { root, host } = this;
    this.setupSlot = h("div.setupslot");
    this.accountEl = h("span.stat__t");
    this.feed = new Feed({
      open: (t) => void this.open(t),
      copy: (t) => void copyText(t),
      retry: (id) => this.chat.retry(id),
      answer: (turn, pid, oid) => this.chat.answerPermission(turn, pid, oid),
      checkSetup: () => this.show("status"),
      saveFile: (n, d, m) => host.saveFile(n, d, m),
      saveNote: (n) => host.saveNote(n),
      saveAnswer: async (id) => {
        const m = this.chat.tr.messages.find((x) => x.id === id);
        if (m?.role !== "assistant") throw new Error(t("chat.answerGone"));
        return host.saveNote(await answerNote(answerText(m), promptFor(this.chat.tr, id)?.text));
      },
      explain: () => this.send(t("answer.explainPrompt"), false), // the last answer again, the way a good teacher would start
    });
    this.composer = new Composer({
      search: (q) => host.search(q),
      chipFor: (hit) => host.chipFor(hit),
      open: (t) => void this.open(t),
      onSend: (t) => this.send(t),
      onStop: () => void this.chat.stop(),
      onAddChip: (c) => { this.chips.add(c); this.refreshChips(); },
      onDrop: (data) => this.onDrop(data),
      onPasteImages: (files) => void imageChips(files).then((pics) => { for (const c of pics) this.chips.add(c); if (pics.length) this.refreshChips(); }),
      ...this.readingComposerOpts(),
      onRemoveChip: (c) => { this.chips.remove(c); this.refreshChips(); },
      onTogglePin: (c) => { this.chips.togglePin(c); this.refreshChips(); },
      onPick: (kind, id) => void this.pick(kind, id),
      loadChoices: async () => { await this.loadCatalog(true); return this.choices(); },
      switchAgent: (id) => this.switchAgent(id),
      hasMessages: () => this.chat.tr.messages.length > 0,
      onFirstFocus: () => { if (!this.chat.session && !this.chat.starting && !this.chat.externallyActive && !this.health.blockReason()) void this.chat.ensureSession().catch(() => {}); },
      checkSetup: () => this.show("status"),
      onNewChat: () => void this.newChat(),
      contextInfo: () => ({ stats: chatStats(this.chat.tr), showCost: host.getSettings().showUsage, sent: sentLine(this.chat.lastContext), canCompact: !!this.chat.session?.canCompact }),
      onCompact: () => void this.chat.compact(),
      slashItems: () => this.slashItems(),
    });

    const btn = (label: string, ic: Parameters<typeof icon>[0], onclick: () => void) =>
      h("button.iconbtn", { type: "button", "aria-label": label, title: label, onclick }, icon(ic)) as HTMLButtonElement;
    this.titleInput = null;
    this.titleBtn = h("button.hd__title", { type: "button", hidden: true, title: t("header.renameTip"), "aria-label": t("header.renameTip"), onclick: () => this.editTitle() }) as HTMLButtonElement;
    this.historyBtn = btn(t("history.title"), "history", () => this.show(this.view === "history" ? "chat" : "history"));
    this.contBtn = h("button.btn.btn--sm.hd__cont", { type: "button", hidden: true, "aria-haspopup": "menu", "aria-expanded": "false", onclick: () => this.toggleCont() }, "Continue in… ↗") as HTMLButtonElement;
    this.contMenu = h("div.hd__menu", { role: "menu", "aria-label": "Continue in", hidden: true });
    this.extBar = h("div.cnote.xbar", { hidden: true, role: "status" });
    this.statusBtn = h("button.stat", { type: "button", onclick: () => this.show(this.view === "status" ? "chat" : "status") }, h("span.stat__dot"), this.accountEl) as HTMLButtonElement;
    const hd = h("header.hd", null,
      btn(t("header.close"), "close", () => (root.host ?? this.app).dispatchEvent(new this.win.CustomEvent("zmc-close", { bubbles: true, composed: true }))),
      btn(t("common.newChat"), "plus", () => void this.newChat()), this.historyBtn,
      h("span.hd__fill", null, this.titleBtn), this.contBtn, this.statusBtn,
      btn(t("settings.title"), "gear", () => this.show(this.view === "settings" ? "chat" : "settings")), this.contMenu);
    hd.addEventListener("keydown", (e) => { if (e.key === "Escape" && !this.contMenu.hidden) { e.preventDefault(); e.stopPropagation(); this.closeCont(true); } });
    this.chatEl = h("div.chat", null, this.feed.el, h("div.dock", null, this.setupSlot, this.extBar, this.composer.el));
    const r = host.reading;
    if (r?.loadSentImage) {
      const load = r.loadSentImage.bind(r);
      this.feed.setReading({ loadSentImage: (id) => { const sid = this.chat.saved?.id; return sid ? load(sid, id) : Promise.resolve(null); },
        lightboxRoot: () => this.app, exportFigure: this.host.reading?.exportFigure });
    }
    this.viewEl = h("div.viewhost", { hidden: true });
    this.app = h("div.zmc", { dataset: { theme: host.theme(), view: "chat" }, onkeydown: (e: KeyboardEvent) => this.onKey(e) }, hd, this.shellBar, this.paperBar, h("div.body", null, this.chatEl, this.viewEl));
    this.look = new Look(this.app, host);
    this.look.apply();
    this.styleEl = h("style", { text: STYLES });
    root.append(this.styleEl, this.app);
  }

  /** The setting, else Zotero's language; true when it changed. */
  private applyLanguage(): boolean { return setLanguage(resolveLanguage(this.host.getSettings().uiLanguage, this.host.locale())); }

  /** The interface language changed: everything is drawn again in it. The chat, its session, the chips and the draft stay. */
  private relabel(): void { inWindow(this.doc, this.win, () => this.redraw()); }

  /** Take the panel's own elements out of the root; the shell's settings may lie over them. */
  private undraw(): void {
    closeModals(this.app);
    this.composer.dispose();
    this.styleEl.remove();
    this.app.remove();
  }

  private redraw(): void {
    const draft = this.composer.ta.value;
    const view = this.view;
    this.undraw();
    this.emptyShown = null;
    this.build();
    this.composer.setText(draft);
    this.refreshChips();
    this.applyBehavior();
    this.render();
    this.show(view, view === "settings" ? "#look" : undefined);
  }

  // ───────────────────────────── screens ─────────────────────────────

  /** `at`: a card to scroll to (the empty state's Edit opens Settings at Skills and prompts). */
  private show(v: View, at?: string): void {
    // Until the welcome is finished or skipped it stands in for the chat.
    if (v === "chat" && !this.host.getSettings().welcomed) v = "welcome";
    this.view = v;
    this.changed();
    this.app.dataset.view = v;
    this.chatEl.hidden = v !== "chat";
    this.viewEl.hidden = v === "chat";
    this.historyBtn.setAttribute("aria-pressed", String(v === "history"));
    this.statusBtn.setAttribute("aria-pressed", String(v === "status"));
    this.activeView = null;
    clear(this.viewEl);
    if (v === "chat") { this.syncPaper(); this.composer.focus(); return; }
    const back = () => this.show("chat");
    const host = this.host;
    const screen =
      v === "history" ? historyView(host, { current: () => this.chat.saved?.id ?? null, back, handoffCurrent: () => this.chat.handoff(), resume: (s) => void this.openSaved(s), deleted: (id) => { if (this.chat.saved?.id === id) void this.newChat(); }, renamed: (s) => this.chat.adoptRename(s.id, s.title) })
      : v === "welcome" ? welcomeView(host, this.health, { done: () => void this.finishWelcome(), recheck: () => void this.health.refresh(), changed: () => this.onSettings(), openSettings: () => this.show("settings") })
      : v === "status" ? statusView(host, { back, initial: this.health.checks, openSettings: () => this.show("settings"), changed: (c) => this.health.set(c) })
      : settingsView(host, { back, statuses: () => this.health.statuses, refreshStatuses: () => void this.health.refreshStatuses().then(() => this.activeView?.render?.()), changed: () => this.onSettings(), cleared: () => this.onCleared(), look: this.look,
        createSkill: () => void this.newChat().then(() => { this.composer.setText("/create-skill "); this.composer.focus(); }) });
    this.activeView = screen;
    this.viewEl.append(screen.el);
    this.activeView.refresh?.();
    (this.viewEl.querySelector(".vw__head button, .wcard--on") as HTMLElement | null)?.focus({ preventScroll: true });
    if (at) this.viewEl.querySelector(at)?.scrollIntoView({ block: "start" });
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key !== "Escape" || this.view === "chat" || this.view === "welcome" || e.defaultPrevented || (e.target as HTMLElement | null)?.tagName === "SELECT") return;
    e.preventDefault();
    this.show("chat");
  }

  /** Rename the open chat: an inline input in the header. Enter saves (and locks), Esc and a click away cancel, an empty change does nothing. */
  private editTitle(): void {
    const saved = this.chat.saved;
    if (!saved || this.titleInput) return;
    const wrap = this.titleBtn.parentElement;
    if (!wrap) return;
    const input = h("input.input.hd__title-input", { type: "text", value: saved.title, maxlength: "120", "aria-label": t("header.renameTip") }) as HTMLInputElement;
    let closed = false;
    const done = (save: boolean) => {
      if (closed) return;
      closed = true;
      const name = cleanTitle(input.value);
      input.remove();
      this.titleInput = null;
      this.titleBtn.hidden = false;
      if (save && name && name !== saved.title) void this.chat.rename(name).catch((e) => this.warn(t("header.renameFailed", { error: errMessage(e) })));
      else this.render();
    };
    input.addEventListener("keydown", (e) => {
      // An Enter or Esc that belongs to an IME (Chinese, Japanese, Korean: picking a candidate) is not ours; keyCode 229 is WebKit's older way to say so.
      if (e.isComposing || e.keyCode === 229) { e.stopPropagation(); return; }
      if (e.key === "Enter") { e.preventDefault(); done(true); }
      else if (e.key === "Escape") { e.preventDefault(); done(false); }
      e.stopPropagation(); // the panel's own Escape handler closes views; this Esc only closes the edit
    });
    input.addEventListener("blur", () => done(false));
    this.titleBtn.hidden = true;
    this.titleInput = input;
    wrap.append(input);
    input.focus();
    input.select();
  }

  /** A notice in the chat that is not saved with it. */
  private warn(message: string): void { this.chat.dispatch({ t: "notice", level: "warn", message }, false); }

  private async finishWelcome(): Promise<void> {
    await this.host.setSettings({ welcomed: true });
    this.show("chat");
    if (!this.win.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      this.chatEl.animate?.([{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 360, easing: "ease-out" });
      this.root.querySelector(".empty .mark")?.classList.add("mark--hello");
    }
  }

  private async open(target: string | ZoteroRef): Promise<void> {
    try { await this.host.open(target); } catch (e) { this.warn(t("chat.openFailed", { error: errMessage(e) })); }
  }

  private async newChat(): Promise<void> {
    this.switchEpoch++;
    this.clearPendingPaper();
    this.activePaper = this.readerPaperKey();
    if (this.activePaper) this.paperDrafts.delete(this.activePaper);
    await this.chat.reset();
    this.chips.clearAll();
    this.composer.clearDraft();
    this.feed.clear();
    this.show("chat");
    this.refreshChips();
    this.render();
  }

  /**
   * Clear history deletes the open chat with the rest, as deleting it in the history list does. Left open it would keep
   * saving: the list would get it back holding only what came after the clear.
   */
  private onCleared(): void {
    this.switchEpoch++;
    this.clearPendingPaper();
    this.paperDrafts.clear();
    if (!this.chat.saved) return;
    this.chat.forget();
    void this.chat.reset();
    this.chips.clearAll();
    this.feed.clear();
    this.refreshChips();
    this.render();
  }

  private async openSaved(s: Parameters<Chat["load"]>[0]): Promise<void> {
    this.switchEpoch++;
    this.clearPendingPaper();
    this.activePaper = s.paperKey ?? this.readerPaperKey();
    this.feed.clear();
    await this.chat.load(s);
    this.show("chat");
    this.render();
    this.feed.toBottom(false);
  }

  // ───────────────────────────── health and settings ─────────────────────────────

  /** The doctor or the backend list changed: the dot, the label, the empty state and whether Send works. */
  private onHealth(): void {
    const s = this.host.getSettings();
    const st = this.health.backend();
    this.statusBtn.dataset.state = this.health.state;
    // Say plainly who pays: a subscription's account name, or "API key". pi and OpenCode have neither: they use the providers set up in them.
    const label = s.backend === "custom" ? s.customAgent?.label || t("agent.custom.label") : ownProviders(s.backend) ? BACKEND_LABEL[s.backend] : s.auth[s.backend] === "api-key" ? t("header.apiKey", { agent: BACKEND_LABEL[s.backend] }) : st?.account || t("header.subscription", { agent: BACKEND_LABEL[s.backend] });
    this.accountEl.textContent = label;
    const bad = this.health.failing;
    const tip = { ok: t("status.allSet"), checking: t("common.checking"), unknown: t("header.statusUnknown"), warn: "", bad: "" }[this.health.state] || bad.map((c) => c.label).join(", ");
    this.statusBtn.title = t("header.statusTip", { status: tip });
    this.statusBtn.setAttribute("aria-label", t("header.statusLabel", { account: label, status: tip }));
    this.composer.setBlocked(this.blockReason());
    this.syncPickers(); // the agents' status dots
    this.paintEmpty();
    if (this.view === "welcome") {
      this.autoPick();
      this.activeView?.render?.();
    }
  }

  /** On the welcome, once the agents are known: if the chosen one is not usable and another is, start with that one. */
  private autoPick(): void {
    const st = this.health.statuses;
    if (this.autoPicked || !st || activeProvider(this.host.getSettings()) === "t3") return;
    this.autoPicked = true;
    const chosen = this.host.getSettings().backend;
    const alt = st.find((b) => b.available);
    if (st.find((b) => b.id === chosen)?.available || !alt) return;
    void this.host.setSettings({ backend: alt.id }).then(() => { this.onSettings(); void this.health.refresh(); });
  }

  /** The agent, how it signs in, a custom agent's command and the folder chats run in. */
  private readAgentKey(): string {
    const s = this.host.getSettings();
    return JSON.stringify([s.backend, s.auth, s.customAgent ?? null, s.chatFolder]);
  }

  private onSettings(): void {
    this.changed();
    if (!this.host.getSettings().chatPerPaper) this.clearPendingPaper();
    if (this.applyLanguage()) this.relabel();
    this.onHealth();
    this.applyBehavior();
    const key = this.readAgentKey();
    if (key !== this.agentKey) {
      this.agentKey = key;
      this.catalogs.delete("custom");
      // An empty chat has no history to protect: a changed agent takes effect at once, also over a session still starting
      // (the panel starts one as soon as it opens, and that one was for the agent chosen before).
      if (!this.chat.tr.messages.length && (this.chat.session || this.chat.starting) && !this.chat.sending) void this.chat.closeSession();
      void this.health.refreshStatuses();
    }
    void this.loadCatalog(false);
  }

  /** Saved elsewhere (Zotero's Settings pane, another window): the look, the behaviour, the pickers and an open settings screen follow. */
  private onOutsideSettings(): void {
    const image = this.host.getSettings().appearance.image;
    if (image !== this.seenImage) { this.seenImage = image; this.look.setImage(null); } else this.look.apply(); // a new picture is read again
    this.onSettings();
    // Auto may have been switched elsewhere (another window, the Settings pane): the pill and the live chips follow.
    this.composer.syncAuto();
    this.refreshChips();
    if (this.view === "settings") this.activeView?.render?.();
  }

  /** What the composer's pickers show: the live session's values, else the saved choice over the backend's catalog. */
  private choices(): Choices {
    const s = this.host.getSettings();
    const b = s.backend;
    const sess = this.chat.session;
    const cat = this.catalogs.get(b);
    const saved = (k: "model" | "mode" | "effort") => s[k][b] || cat?.[k];
    // The agent's own default: what this session started on by itself, else what a probe session started on.
    const defaultModel = (sess?.backend === b ? sess.defaultModel() : undefined) ?? cat?.model;
    return {
      backend: sess?.backend ?? b,
      agents: BACKENDS.map((id) => {
        const st = this.health.statuses?.find((x) => x.id === id);
        return { id, label: BACKEND_LABEL[id], available: st?.available, reason: st?.reason };
      }),
      defaultEffort: this.catalogs.get(sess?.backend ?? b)?.effort,
      models: sess?.models() ?? cat?.models ?? [], model: sess ? sess.currentModel() : saved("model"), defaultModel,
      efforts: sess?.efforts() ?? cat?.efforts ?? [], effort: sess ? sess.currentEffort() : saved("effort"),
      modes: sess?.modes() ?? cat?.modes ?? [], mode: sess ? sess.currentMode() : saved("mode"),
    };
  }

  private syncPickers(): void { this.composer.setChoices(this.choices()); }

  /** The chosen backend's models, modes and efforts. `strict`: let a failure reach the caller (a picker menu shows it). */
  private async loadCatalog(strict: boolean): Promise<void> {
    const b = this.host.getSettings().backend;
    if (b === "custom" && !strict) return this.syncPickers();
    if (this.catalogs.has(b) || this.chat.session?.backend === b) return this.syncPickers();
    // What is already known (read from a session before, kept by the host) costs nothing. Reading one starts an agent, so
    // that is left to a menu being opened (`strict`), and even then a session already starting is waited for instead.
    const known = await this.host.runtime.cached?.(b).catch(() => undefined);
    if (known && !this.catalogs.has(b)) this.catalogs.set(b, known);
    if (known || !strict) return this.syncPickers();
    if (this.chat.starting) {
      await this.chat.starting.catch(() => {});
      if (this.chat.session?.backend === b) return this.syncPickers();
    }
    const source = JSON.stringify(this.host.getSettings().customAgent);
    try {
      const catalog = await this.host.runtime.catalog(b);
      if (b !== "custom" || source === JSON.stringify(this.host.getSettings().customAgent)) this.catalogs.set(b, catalog);
    } catch (e) {
      if (strict) throw e;
    }
    this.syncPickers();
  }

  /** The composer's agent switch: new chats use `id`, and a chat with messages is replaced by a new one. */
  private async switchAgent(id: BackendId): Promise<void> {
    const s = this.host.getSettings();
    if (id === s.backend) return;
    await this.host.setSettings(chooseBackend(s, id));
    if (this.chat.tr.messages.length) await this.newChat();
    this.onSettings();
  }

  /** A choice from the pickers; the model "" is the agent's own default (the saved choice is cleared). */
  private async pick(kind: "model" | "effort" | "mode", id: string): Promise<void> {
    try { await this.chat.pick(kind, id, kind === "model" && !id ? this.choices().defaultModel : id); } catch (e) { this.warn(t(kind === "model" ? "chat.switchModelFailed" : kind === "effort" ? "chat.switchEffortFailed" : "chat.switchModeFailed", { error: errMessage(e) })); }
    this.syncPickers();
  }

  /** The chat settings that this layer applies (the host applies the context ones). */
  private applyBehavior(): void {
    const s = this.host.getSettings();
    this.composer.setEnterToSend(s.enterToSend);
    this.feed.setOptions({ showThinking: s.showThinking, expandTools: s.expandTools, showUsage: s.showUsage });
  }

  // ───────────────────────────── the chat ─────────────────────────────

  /** Chips already shown in a sent message are left out: they still reach the agent, as a one-line reminder. */
  private refreshChips(): void {
    if (!this.chat) return;
    this.composer.setChips(this.chips.current().filter((c) => !this.chat.isShown(c)));
    this.composer.setFiguresAvailable(!!this.readerPage());
  }

  private paintEmpty(): void {
    const s = this.host.getSettings();
    const first = this.health.first();
    const handlers = { recheck: () => void this.health.refresh(), openStatus: () => this.show("status"), openSettings: () => this.show("settings") };
    const card = () => (first ? setupCard(first, Math.max(0, this.health.failing.length - 1), handlers) : null);
    // A repaint (health, settings) keeps a keyboard user on the pinned row they were on.
    const slot = (this.root.activeElement as HTMLElement | null)?.closest?.(".pin")?.getAttribute("data-slot");
    this.feed.setEmpty(h("div.emptywrap", null, card(),
      emptyState({ pins: pinned(s), ready: !this.health.blockReason(), run: (n) => this.runPinned(n), edit: () => this.show("settings", "#skills") })));
    if (slot) (this.root.querySelector(`.pin[data-slot="${slot}"]`) as HTMLElement | null)?.focus();
    // Mid-conversation only a problem that stops chatting gets a card, above the composer.
    const mid = this.chat.tr.messages.length > 0 && first && (BLOCKING.has(first.id) || first.id === "backend");
    setKids(this.setupSlot, mid ? card() : null);
  }

  private send(text: string, fromDraft = true): void {
    if (this.health.blockReason()) { this.show("status"); return; }
    if (this.chat.busy || this.chat.externallyActive) return;
    const used = this.chips.current();
    const paper = this.readerPaperKey();
    if (paper) {
      this.activePaper = paper;
      this.paperDrafts.delete(paper);
    }
    if (fromDraft) this.composer.clearDraft();
    this.chips.clearAdded();
    this.refreshChips();
    void this.chat.send(text, used, paper);
    this.render();
    // Off: a reader asking from higher up keeps their place — and the follow state machine (follow.ts) keeps
    // holding it while the answer streams, since they already let go by scrolling up.
    if (this.host.getSettings().scrollOnSend) this.feed.toBottom(false);
  }

  /** A pinned item (the empty state's list, or its shortcut): a prompt sends its text, a skill runs on what is open. */
  private runPinned(slot: number): void {
    const p = pinned(this.host.getSettings()).find((x) => x.slot === slot);
    if (p) void (p.kind === "prompt" ? this.runText(p.prompt.text) : this.runSkill(p.name));
  }

  private runText(text: string): void {
    this.show("chat");
    if (this.view === "welcome") return;
    if (this.chat.busy || this.chat.externallyActive || this.health.blockReason()) { this.composer.setText(text); this.composer.focus(); return; }
    this.send(text, false);
  }

  /** A pinned skill runs on what is open, as `/name` would. */
  private async runSkill(name: string): Promise<void> {
    if (!(await this.host.skills.list().catch(() => [])).some((k) => k.name === name)) { this.show("chat"); this.warn(t("chat.skillGone", { name })); return; }
    this.runText(`/${name}`);
  }

  /** What the `/` menu lists: skills and prompts that are on, and Summarise now where the agent has a verified /compact. */
  private async slashItems(): Promise<SlashItem[]> {
    const s = this.host.getSettings();
    const items: SlashItem[] = enabledSkills(s, await this.host.skills.list()).map((k) => ({ group: "Skills", id: k.name, label: `/${k.name}`, detail: k.description, insert: `/${k.name} ` }));
    for (const p of s.prompts) if (!p.off && (p.title || p.text)) items.push({ group: "Prompts", id: p.id, label: p.title || clip(p.text, 60), detail: p.title ? p.text : "", insert: p.text });
    if (this.chat.tr.messages.length && this.chat.session?.canCompact && !this.chat.busy) items.push({ group: "Agent", id: "compact", label: t("ring.compact"), detail: t("slash.compactDetail"), run: () => void this.chat.compact() });
    return items;
  }

  /** `/name rest` for a skill that is on: the skill is put in the agent's folder and the agent is told to read and follow it. */
  private async expand(text: string, cwd: string): Promise<string> {
    const inv = parseInvocation(text);
    if (!inv || this.host.getSettings().skills?.[inv.name]?.off) return text;
    if (!(await this.host.skills.list().catch(() => [])).some((k) => k.name === inv.name)) return text;
    const path = await this.host.skills.use(inv.name, cwd).catch(() => skillPath(inv.name));
    return invocationText(inv.name, inv.rest, path);
  }

  /** Batch renders: one per frame (a timer too, since a hidden window never gets a frame). */
  private scheduleRender(): void {
    if (this.pendingRender) return;
    this.pendingRender = true;
    const run = () => { if (this.pendingRender) { this.pendingRender = false; this.render(); } };
    this.win.requestAnimationFrame(run);
    this.win.setTimeout(run, 120);
  }

  private render(): void {
    const c = this.chat;
    const empty = c.tr.messages.length === 0;
    if (this.emptyShown !== empty) { this.emptyShown = empty; this.paintEmpty(); }
    if (!this.titleInput) { // an open rename edit is not clobbered by a repaint
      const title = c.saved?.title ?? "";
      this.titleBtn.textContent = title;
      this.titleBtn.hidden = !title;
    }
    this.feed.update(c.tr, !c.busy);
    this.paintHandoff();
    this.composer.setBusy(c.busy);
    this.composer.setContextFill(contextFill(c.tr));
    this.feed.setPending(c.sending && c.tr.running === null ? (c.compacting ? t("work.summarising") : c.starting ? t("work.starting", { agent: BACKEND_LABEL[c.backend] }) : t("work.sending")) : null);
    if (!c.busy && this.pendingPaper && this.view === "chat") this.syncPaper();
  }

  // ───────────────────────────── per-paper chats ─────────────────────────────

  private clearPendingPaper(): void {
    if (!this.pendingPaper) return;
    this.pendingPaper = null;
    this.paperBar.hidden = true;
    setKids(this.paperBar);
  }

  private setPendingPaper(key: PaperKey, title: string): void {
    if (this.pendingPaper?.key === key) return;
    this.pendingPaper = { key, title };
    this.paperBar.hidden = false;
    setKids(this.paperBar,
      h("span.shellbar__t", null, title ? `Opened "${clip(title, 42)}" — switching when this answer finishes` : "Opened another paper — switching when this answer finishes"),
      h("button.lnk", { type: "button", onclick: () => void this.switchToPaper(key) }, "Switch now"));
  }

  private paperTitleFor(key: PaperKey): string {
    try {
      return this.host.currentContext().find((c) => c.kind === "reader" && `${c.ref.libraryID}:${c.ref.itemKey}` === key)?.label ?? "";
    } catch { return ""; }
  }

  private async loadPaperOnOpen(paper: PaperKey): Promise<void> {
    const epoch = ++this.switchEpoch;
    const sessions = await this.host.sessions().catch(() => []);
    if (this.disposed || epoch !== this.switchEpoch || !this.host.getSettings().chatPerPaper || this.view !== "chat") return;
    if (this.chat.saved || this.chat.busy || this.chat.tr.messages.length > 0 || this.composer.ta.value || this.chips.current().some((c) => !c.auto || c.pinned)) return;
    if (this.readerPaperKey() !== paper) return;
    const match = sessions.filter((s) => s.paperKey === paper).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!match) return;
    this.feed.clear();
    await this.chat.load(match);
    if (this.disposed || epoch !== this.switchEpoch) return;
    this.refreshChips();
    this.render();
    this.feed.toBottom(false);
  }

  private syncPaper(): void {
    const next = this.readerPaperKey();
    if (!this.host.getSettings().chatPerPaper) {
      this.clearPendingPaper();
      if (next) this.activePaper = next;
      return;
    }
    if (!next) { this.clearPendingPaper(); return; }
    if (next === this.activePaper) { this.clearPendingPaper(); return; }
    if (this.view !== "chat") return;
    if (this.chat.busy) { this.setPendingPaper(next, this.paperTitleFor(next)); return; }
    void this.switchToPaper(next);
  }

  private async switchToPaper(next: PaperKey): Promise<void> {
    const epoch = ++this.switchEpoch;
    const prev = this.activePaper;
    this.clearPendingPaper();
    const sessions = await this.host.sessions().catch(() => []);
    if (this.disposed || epoch !== this.switchEpoch) return;
    const match = sessions.filter((s) => s.paperKey === next).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    // Preserve pinned chips / unsent draft when moving between empty chats with no saved target chat.
    if (!match && !this.chat.saved && this.chat.tr.messages.length === 0 && !this.paperDrafts.has(next)) {
      this.activePaper = next;
      this.refreshChips();
      return;
    }
    if (prev && prev !== next) {
      const d = this.takeDraft();
      if (d.text || d.chips.length) this.paperDrafts.set(prev, d);
      else this.paperDrafts.delete(prev);
    }
    this.activePaper = next;
    if (match) {
      if (this.chat.saved?.id !== match.id) {
        this.feed.clear();
        await this.chat.load(match);
        if (this.disposed || epoch !== this.switchEpoch) return;
      }
      this.chips.clearAll();
      this.composer.clearDraft();
      const savedDraft = this.paperDrafts.get(next);
      if (savedDraft) { this.paperDrafts.delete(next); this.restoreDraft(savedDraft); }
      this.refreshChips();
      this.render();
      this.feed.toBottom(false);
    } else {
      await this.chat.reset();
      if (this.disposed || epoch !== this.switchEpoch) return;
      this.chips.clearAll();
      this.composer.clearDraft();
      this.feed.clear();
      const savedDraft = this.paperDrafts.get(next);
      if (savedDraft) { this.paperDrafts.delete(next); this.restoreDraft(savedDraft); }
      this.refreshChips();
      this.render();
    }
  }

  /** Why Send is off: setup trouble first, then a chat handed to another app. */
  private blockReason(): string | null {
    return this.health.blockReason() ?? (this.chat.externallyActive ? HANDED_OFF : null);
  }

  // ───────────────────────────── continue elsewhere ─────────────────────────────

  private handoffTarget(): HandoffTarget | null {
    const s = this.chat.saved;
    return s?.agentSessionId ? this.host.handoffTarget?.(s) ?? null : null;
  }

  /** The header button, the menu and the banner above the composer follow the chat. */
  private paintHandoff(): void {
    const c = this.chat;
    const target = this.handoffTarget();
    this.contBtn.hidden = !target || c.externallyActive;
    this.contBtn.disabled = c.busy;
    if (this.contBtn.hidden || c.busy) this.closeCont();
    this.composer.setBlocked(this.blockReason());
    this.extBar.hidden = !c.externallyActive;
    if (!c.externallyActive) { setKids(this.extBar); return; }
    setKids(this.extBar,
      h("span.cnote__t", null, this.extFlash ?? HANDED_OFF),
      h("button.lnk", { type: "button", disabled: this.resuming ? true : null, onclick: () => void this.resumeHere() }, c.externalError ? "Retry" : "Resume in Zotero"),
      c.externalError ? h("span.cnote__t.menu__note--warn", { role: "alert" }, c.externalError) : null);
  }

  private async resumeHere(): Promise<void> {
    if (this.resuming) return;
    this.resuming = true;
    this.extFlash = null;
    this.render();
    let ok = false;
    try { ok = await this.chat.resumeFromExternal(); } finally { this.resuming = false; this.render(); if (ok) this.feed.toBottom(false); }
  }

  private toggleCont(): void {
    if (!this.contMenu.hidden) { this.closeCont(true); return; }
    const target = this.handoffTarget();
    if (!target || this.chat.busy) return;
    const item = (label: string, ic: Parameters<typeof icon>[0], run: () => Promise<void>) =>
      h("button.menu__item", { type: "button", role: "menuitem", onclick: () => { this.closeCont(); void run(); } },
        h("span.menu__check", null, icon(ic)), h("span.menu__tx", null, h("span.menu__t", null, label)));
    /** Zotero lets go of the chat first, so only one app ever writes to it; then the app opens or the command is copied. */
    const go = (cmd: string, url?: string) => async () => {
      const gen = this.chat.generation;
      const done = await this.chat.handoff();
      if (gen !== this.chat.generation) return; // another chat was opened meanwhile: nothing of this one is said in it
      if (!done) return this.warn("Wait for the answer to finish");
      if (url && (await this.host.reading?.openExternalUrl?.(url).catch(() => false))) return;
      this.flashExt((await copyText(cmd)) ? "Copied — paste it in a terminal" : cmd);
    };
    setKids(this.contMenu,
      target.appUrl ? item(`Open in ${target.appLabel ?? "Codex"} ↗`, "external", go(target.desktopCmd ?? target.terminalCmd, target.appUrl)) : null,
      !target.appUrl && target.desktopCmd ? item("Copy Claude Desktop command", "copy", go(target.desktopCmd)) : null,
      item("Continue in terminal", "terminal", go(target.terminalCmd)));
    this.contMenu.hidden = false;
    this.contBtn.setAttribute("aria-expanded", "true");
    (this.contMenu.querySelector(".menu__item") as HTMLElement | null)?.focus();
  }

  private closeCont(restoreFocus = false): void {
    if (this.contMenu.hidden) return;
    this.contMenu.hidden = true;
    this.contBtn.setAttribute("aria-expanded", "false");
    if (restoreFocus) this.contBtn.focus();
  }

  /** A short confirmation in the banner, then its usual line again. */
  private flashExt(message: string): void {
    this.extFlash = message;
    this.render();
    this.win.setTimeout(() => { if (this.extFlash === message) { this.extFlash = null; this.render(); } }, 2400);
  }

  // ───────────────────────────── reading (figures, Auto) ─────────────────────────────

  private isAutoAttach(): boolean {
    const s = this.host.getSettings();
    return !!(s.autoAttach ?? s.t3AutoAttach);
  }

  /** What the host says is in focus. With a reading host, live selections, highlights, areas and figures join only while Auto is on. */
  private liveContext(): ContextChip[] {
    const cur = this.host.currentContext();
    if (!this.host.reading) return cur;
    if (!this.isAutoAttach()) return cur.filter((c) => !AUTO_KINDS.has(c.kind));
    // The live figure joins only while its own paper is the one open: never a figure of another tab or window.
    const fig = this.liveFig;
    const open = paperKeyOf(cur);
    return fig && open && fig.paperKey === open && !cur.some((c) => c.id === fig.chip.id) ? [...cur, fig.chip] : cur;
  }

  private readerPage() { try { return readerPageOf(this.host.currentContext()); } catch { return null; } }

  /** The open paper (the reader chip's `libraryID:itemKey`), or null. */
  private readerPaperKey(): PaperKey | null { try { return paperKeyOf(this.host.currentContext()); } catch { return null; } }

  /** What a figure render started on: its result is dropped if the paper or the chat changed meanwhile. */
  private renderSnap(): { paper: PaperKey | null; chat: number } { return { paper: this.readerPaperKey(), chat: this.chat.generation }; }
  private stale(s: { paper: PaperKey | null; chat: number }): boolean { return s.chat !== this.chat.generation || s.paper !== this.readerPaperKey(); }

  /** The composer's Auto pill, figure picker and picture preview, when the host offers reading services. */
  private readingComposerOpts(): Partial<ConstructorParameters<typeof Composer>[0]> {
    const r = this.host.reading;
    if (!r) return {};
    const list = r.listFigures?.bind(r), render = r.renderFigure?.bind(r);
    return {
      isAutoAttach: () => this.isAutoAttach(),
      onToggleAutoAttach: () => {
        const next = !this.isAutoAttach();
        const done = () => { this.composer.syncAuto(); this.refreshChips(); };
        void Promise.resolve(this.host.setSettings({ autoAttach: next, t3AutoAttach: next })).then(done, (e) => { done(); this.warn(errMessage(e)); });
        done();
      },
      onPreviewChip: (c, from) => this.previewChip(c, from),
      ...(list && render ? { figures: {
        exportFigure: r.exportFigure,
        listFigures: (o) => list(o),
        // Listed from the paper open now: rendered from that paper, and dropped if another paper or chat took over meanwhile.
        renderFigure: async (c) => {
          const snap = this.renderSnap();
          const chip = await render({ ...c, ...(snap.paper ? { paperKey: snap.paper } : {}) });
          if (this.stale(snap)) throw new Error("The open paper or chat changed: try again");
          return chip;
        },
        getCurrentPage: () => this.readerPage(),
        onAttach: (chip, rect) => { if (rect) this.cropRects.set(chip.id, [rect[0], rect[1], rect[2], rect[3]]); this.chips.add(chip); this.refreshChips(); },
        onOpenRef: (ref) => void this.open(ref),
        getLightboxRoot: () => this.app,
      } } : {}),
    };
  }

  /** The reader's figure events: Add to chat, the live figure (Auto), a figure dragged over from the reader frame. */
  private wireReading(): void {
    const r = this.host.reading;
    if (!r) return;
    const keep = (chip: ContextChip) => { const q = chip.ref.rect; if (q?.length === 4) this.cropRects.set(chip.id, [q[0], q[1], q[2], q[3]]); };
    const offs = [
      r.onAttachFigure?.((ev) => { keep(ev.chip); this.chips.add(ev.chip); this.refreshChips(); }),
      r.onLiveFigure?.((ev) => { this.liveFig = ev ? { paperKey: ev.paperKey, chip: ev.chip } : null; if (ev) keep(ev.chip); this.refreshChips(); }),
      r.onFigureDragHover?.((active) => this.composer.setDropHover(active)),
    ];
    for (const off of offs) if (off) this.disposers.push(off);
  }

  /**
   * Something dropped on the composer. A DataTransfer can be read only while its drop event runs, so everything is read
   * (and the host's own reading started) before the first await.
   */
  private onDrop(data: DataTransfer): Promise<number> {
    const raw = data.getData?.(FIGURE_DRAG_MIME) ?? "";
    const plain = (data.getData?.("text/plain") ?? "").trim();
    const fig = this.dropFigure(raw, plain);
    if (fig !== null) return fig;
    const files = imageFiles(data);
    // Only the host reads a drop: Zotero's drag formats are not the UI's business.
    const dropping = this.host.dropChips(data).catch(() => [] as ContextChip[]);
    return (async () => {
      const dropped = await dropping;
      for (const c of dropped) this.chips.add(c, true);
      const pics = await imageChips(files); // pictures are for the next message only, like a paste
      for (const c of pics) this.chips.add(c);
      if (dropped.length || pics.length) this.refreshChips();
      return dropped.length + pics.length;
    })();
  }

  /**
   * A figure dropped from the Figures popover or a reader page handle: rendered to a chip, from the paper it was dragged
   * from. Null when the drop is not a figure. Read synchronously (the drop's data, the host's dragged figure).
   */
  private dropFigure(raw: string, plain: string): Promise<number> | null {
    const r = this.host.reading;
    if (!r) return null;
    const sentinel = plain === "zotero-figure-drag";
    if (!raw && !sentinel) return null;
    // The reader frame cannot put its data on a cross-frame drag: the host kept it, and it is taken only on the drop.
    const parsed = parseFigureDrag(raw);
    const dragged = !parsed && (!raw || sentinel) ? r.consumeDraggedFigure?.() ?? null : null;
    const fig = parsed ?? dragged;
    if (!fig || !r.renderFigure) return sentinel ? Promise.resolve(0) : null;
    const snap = this.renderSnap();
    const paperKey = dragged?.paperKey ?? snap.paper; // the popover lists the open paper's figures
    const rect: NormRect = [fig.rect[0], fig.rect[1], fig.rect[2], fig.rect[3]];
    return r.renderFigure({ pageIndex: fig.pageIndex, pageLabel: fig.pageLabel, label: fig.label, ...(fig.caption ? { caption: fig.caption } : {}), rect, ...(paperKey ? { paperKey } : {}) }).then((chip) => {
      if (this.stale(snap)) return 0; // another paper or chat now: the figure is not this one's
      this.cropRects.set(chip.id, rect);
      this.chips.add(chip);
      this.refreshChips();
      return 1;
    }, (e) => {
      if (!this.stale(snap)) this.warn(errMessage(e));
      return 0;
    });
  }

  /**
   * A picture chip, large: Go to source for a PDF one, Adjust crop where its page can be rendered again. With `page` (the
   * whole page, rendered by cropChip) it opens cropping with the chip's crop drawn; Apply replaces the chip with the new cut.
   */
  private previewChip(c: ContextChip, from: HTMLElement, page?: ContextChip): void {
    const img = (page ?? c).image;
    const render = this.host.reading?.renderFigure?.bind(this.host.reading);
    const pageIndex = c.ref.pageIndex;
    if (!img?.data || this.disposed) return; // a page rendered for the crop may come after the panel went away
    const base = { pageIndex: pageIndex ?? 0, pageLabel: c.ref.pageLabel ?? String((pageIndex ?? 0) + 1), label: c.label || "Figure", ...(c.text ? { caption: c.text } : {}) };
    const crop = c.kind === "area" && pageIndex != null && render;
    // Cut again from the chip's own PDF (never whichever paper is open now), and only for the chat and paper it began in.
    const again = (rect: NormRect) => {
      if (!render) return Promise.reject(new Error("cannot render"));
      const snap = this.renderSnap();
      return render({ ...base, rect, ref: c.ref }).then((chip) => (this.stale(snap) ? null : chip));
    };
    closeModals(this.app);
    openLightbox({
      root: this.app, src: `data:${img.mime};base64,${img.data}`, label: base.label, pageLabel: c.ref.pageLabel, caption: c.text,
      ref: c.kind !== "image" && hasGenuinePdfRef(c.ref) ? page?.ref ?? c.ref : undefined,
      exportFigure: this.host.reading?.exportFigure,
      onOpen: (ref) => void this.open(ref),
      onEnterCrop: crop && !page ? (trigger) => void again([0, 0, 1, 1]).then((p) => { if (p) this.previewChip(c, trigger, p); }, (e) => this.warn(errMessage(e))) : undefined,
      ...(crop && page ? {
        initialCrop: this.cropRects.get(c.id) ?? c.ref.rect ?? [0, 0, 1, 1], startCropping: true,
        onAdjustCrop: (rect: NormRect) => void again(rect).then((cut) => {
          if (!cut) return;
          this.cropRects.set(cut.id, rect);
          this.chips.remove(c);
          this.chips.add(cut);
          this.refreshChips();
        }, (e) => this.warn(errMessage(e))),
      } : {}),
      returnFocusTo: from,
    });
  }

  private dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    inWindow(this.doc, this.win, () => {
      void this.chat.dispose();
      for (const d of this.disposers.splice(0)) { try { d(); } catch { /* ignore */ } }
      this.pendingRender = false;
      this.undraw();
    });
  }
}
