// Quiet Reading Margin header chrome (36px slim row + ⋯ menu), background activity rail,
// disconnect banner, and reading-only empty state.
import type { BackgroundRow, PaperKey, Sync } from "../t3/contracts.ts";
import { env, h, icon, setKids } from "./dom.ts";

// ───────────────────────────── HeaderChrome ─────────────────────────────

export interface HeaderProps {
  paperTitle: string;
  threadTitle?: string | undefined;
  hasThread: boolean;
  sync: Sync;
  reconciling: boolean;
  detail?: string | undefined;
  /** The mode this thread runs in. The setting is per new paper, so a thread in another mode is nothing to warn about. */
  runtimeMode: string | null;
  /** What a new paper would start in: shown only while there is no thread. */
  configuredRuntimeMode?: string | undefined;
  markCount?: number | undefined;
  /** A notebook vault is configured: offer `⋯ → Draft vault note…`. */
  canDraftNote?: boolean | undefined;
}

export interface HeaderCallbacks {
  onClose(): void;
  onOpenT3(): void;
  onOpenStatus(): void;
  onReconnect(): void;
  onOpenAgentMarks?(anchorEl: HTMLElement): void;
  onInspectOutgoing?(anchorEl: HTMLElement): void;
  onToggleSettings?: (() => void) | undefined;
  onDraftNote?(): void;
}

const SYNC_LABEL: Record<Sync, string> = {
  idle: "Ready",
  synced: "Synced",
  working: "Working",
  approval: "Approve",
  offline: "Offline",
};

const SYNC_TIP: Record<Sync, string> = {
  idle: "Connected to T3 · No thread created for this paper yet",
  synced: "Live-synced with T3 Literature thread",
  working: "Agent is working on this thread",
  approval: "Action waiting for your approval",
  offline: "T3 Code unreachable · Reconnecting…",
};

const modeNote = (p: Pick<HeaderProps, "runtimeMode" | "configuredRuntimeMode">): string =>
  p.runtimeMode ? `This thread: ${p.runtimeMode}` : p.configuredRuntimeMode ? `This chat · ${p.configuredRuntimeMode}` : "";

export class HeaderChrome {
  readonly el: HTMLElement;
  private titleEl: HTMLElement;
  private statBtn: HTMLButtonElement;
  private statLabel: HTMLElement;
  private openBtn: HTMLButtonElement;
  private moreBtn: HTMLButtonElement;
  private menuEl: HTMLElement;
  private menuOpen = false;
  private lastProps: HeaderProps | null = null;
  private cb: HeaderCallbacks;
  private outside: (e: Event) => void;
  /** The document this was made in: `env` may be another window's by the time this is disposed. */
  private readonly doc = env.doc;

  constructor(cb: HeaderCallbacks) {
    this.cb = cb;
    const closeBtn = h(
      "button.iconbtn.iconbtn--sm",
      { type: "button", title: "Close", "aria-label": "Close", onclick: () => cb.onClose() },
      icon("close"),
    );
    this.titleEl = h("span.hd__paper");
    this.statLabel = h("span.t3stat__t");
    this.statBtn = h(
      "button.t3stat.t3stat--dot",
      { type: "button", dataset: { t3: "idle" }, onclick: () => cb.onOpenStatus() },
      h("span.t3stat__dot", { "aria-hidden": "true" }),
      this.statLabel,
    ) as HTMLButtonElement;
    this.openBtn = h(
      "button.iconbtn.iconbtn--sm.hd__t3",
      {
        type: "button",
        disabled: true,
        title: "Open in T3",
        "aria-label": "Open in T3",
        onclick: () => cb.onOpenT3(),
      },
      icon("external"),
    ) as HTMLButtonElement;
    this.moreBtn = h(
      "button.iconbtn.iconbtn--sm.hd__more",
      {
        type: "button",
        title: "More actions",
        "aria-label": "More actions",
        "aria-haspopup": "menu",
        "aria-expanded": "false",
        onclick: () => this.toggleMenu(),
      },
      icon("more"),
    ) as HTMLButtonElement;
    this.menuEl = h("div.hd__menu", { role: "menu", hidden: true });
    this.el = h(
      "header.hd.hd--t3",
      { "aria-label": "Reading assistant controls" },
      closeBtn,
      this.titleEl,
      this.statBtn,
      this.openBtn,
      this.moreBtn,
      this.menuEl,
    );
    this.el.addEventListener("keydown", (e) => {
      if (this.menuOpen && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.closeMenu(true);
      }
    });
    this.outside = (e: Event) => {
      if (!this.menuOpen) return;
      const path = e.composedPath();
      if (!path.includes(this.menuEl) && !path.includes(this.moreBtn)) this.closeMenu(false);
    };
    this.doc.addEventListener("pointerdown", this.outside, true);
  }

  get moreButton(): HTMLButtonElement {
    return this.moreBtn;
  }

  update(p: HeaderProps): void {
    this.lastProps = p;
    this.titleEl.textContent = p.paperTitle || "Library";
    this.titleEl.title = [p.paperTitle, p.threadTitle].filter(Boolean).join(" — ");

    const state: Sync = p.reconciling && p.sync === "idle" ? "idle" : p.sync;
    const expanded = state === "approval" || state === "offline";
    const label = p.reconciling && p.sync === "offline" ? "Reconnecting" : SYNC_LABEL[state];
    const tip = [SYNC_TIP[state], modeNote(p), p.detail].filter(Boolean).join(" · ");
    this.statBtn.dataset.t3 = state;
    this.statBtn.classList.toggle("t3stat--pill", expanded);
    this.statBtn.classList.toggle("t3stat--dot", !expanded);
    this.statLabel.textContent = label;
    this.statLabel.hidden = !expanded;
    this.statBtn.title = tip;
    this.statBtn.setAttribute("aria-label", `T3 status: ${label}`);

    this.openBtn.disabled = !p.hasThread;
    this.openBtn.title = p.hasThread
      ? "Open this paper's thread in T3 Literature"
      : "No thread yet — send a question to start one in T3";
    this.openBtn.setAttribute("aria-label", p.hasThread ? "Open in T3" : "Open in T3 (starts on first question)");

    if (this.menuOpen) this.paintMenu();
  }

  openMenu(): void {
    if (this.menuOpen) return;
    this.menuOpen = true;
    this.moreBtn.setAttribute("aria-expanded", "true");
    this.menuEl.hidden = false;
    this.paintMenu();
    (this.menuEl.querySelector("button:not(:disabled)") as HTMLElement | null)?.focus?.();
  }

  private toggleMenu(): void {
    if (this.menuOpen) this.closeMenu(false);
    else this.openMenu();
  }

  private closeMenu(restoreFocus: boolean): void {
    if (!this.menuOpen) return;
    this.menuOpen = false;
    this.moreBtn.setAttribute("aria-expanded", "false");
    this.menuEl.hidden = true;
    if (restoreFocus) this.moreBtn.focus?.();
  }

  private paintMenu(): void {
    const p = this.lastProps;
    if (!p) return;
    const item = (
      label: string,
      ic: Parameters<typeof icon>[0],
      onclick: () => void,
      disabled = false,
      cls?: string,
    ) =>
      h(
        `button.menu__item${cls ? `.${cls}` : ""}`,
        {
          type: "button",
          role: "menuitem",
          disabled: disabled || undefined,
          onclick: () => {
            this.closeMenu(false);
            onclick();
          },
        },
        h("span.menu__check", null, icon(ic)),
        h("span.menu__tx", null, h("span.menu__t", null, label)),
      );
    const markCount = p.markCount ?? 0;
    const note = modeNote(p);
    setKids(
      this.menuEl,
      item(
        p.hasThread ? "Open in T3" : "Open in T3 (no thread yet)",
        "external",
        () => this.cb.onOpenT3(),
        !p.hasThread,
      ),
      item(
        p.sync === "offline" ? "Retry connection" : "Reconnect",
        "retry",
        () => this.cb.onReconnect(),
      ),
      this.cb.onOpenAgentMarks
        ? item(
            `Agent marks (${markCount})`,
            "sparkle",
            () => this.cb.onOpenAgentMarks?.(this.moreBtn),
            false,
            "hd__menu-marks",
          )
        : null,
      this.cb.onInspectOutgoing
        ? item(
            "Inspect exact outgoing message",
            "code",
            () => this.cb.onInspectOutgoing?.(this.moreBtn),
            false,
            "hd__menu-inspect",
          )
        : null,
      p.canDraftNote && this.cb.onDraftNote
        ? item("Draft vault note…", "note", () => this.cb.onDraftNote?.(), false, "hd__menu-note")
        : null,
      note ? h("div.menu__note", null, note) : null,
      this.cb.onToggleSettings ? item("Settings", "gear", () => this.cb.onToggleSettings?.()) : null,
    );
  }

  dispose(): void {
    this.doc.removeEventListener("pointerdown", this.outside, true);
  }
}

// ───────────────────────────── BackgroundRail ─────────────────────────────

const BG_PRIORITY: Record<BackgroundRow["state"], number> = {
  approval: 0,
  failed: 1,
  working: 2,
  ready: 3,
};

const BG_ACTION: Record<BackgroundRow["state"], string> = {
  approval: "Review →",
  failed: "Inspect →",
  working: "Switch →",
  ready: "View →",
};

const BG_VERB: Record<BackgroundRow["state"], string> = {
  approval: "Approval needed in",
  failed: "Issue in",
  working: "working…",
  ready: "Reply ready in",
};

export interface BackgroundRailCallbacks {
  onOpenPaper(paperKey: PaperKey): void;
}

export class BackgroundRail {
  readonly el: HTMLElement;
  private menuEl: HTMLElement;
  private listOpen = false;
  private rows: readonly BackgroundRow[] = [];
  private currentPaperKey: PaperKey | undefined;
  /** Dismissed keys are `${paperKey}:${state}` so a new approval or completion resurfaces cleanly. */
  private dismissed = new Set<string>();
  private cb: BackgroundRailCallbacks;
  private outside: (e: Event) => void;
  /** The document this was made in: `env` may be another window's by the time this is disposed. */
  private readonly doc = env.doc;

  constructor(cb: BackgroundRailCallbacks) {
    this.cb = cb;
    this.menuEl = h("div.bg-rail__menu", { role: "menu", hidden: true });
    this.el = h("div.bg-rail", { role: "region", "aria-label": "Background paper activity", hidden: true });
    this.el.addEventListener("keydown", (e) => {
      if (this.listOpen && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.listOpen = false;
        this.paint();
        (this.el.querySelector(".bg-rail__act") as HTMLElement | null)?.focus?.();
      }
    });
    this.outside = (e: Event) => {
      if (!this.listOpen) return;
      if (!e.composedPath().includes(this.el)) {
        this.listOpen = false;
        this.paint();
      }
    };
    this.doc.addEventListener("pointerdown", this.outside, true);
  }

  update(rows: readonly BackgroundRow[], currentPaperKey?: PaperKey): void {
    this.rows = rows;
    this.currentPaperKey = currentPaperKey;
    const liveKeys = new Set(rows.map((r) => `${r.paperKey}:${r.state}`));
    for (const k of this.dismissed) if (!liveKeys.has(k)) this.dismissed.delete(k);
    this.paint();
  }

  private visible(): BackgroundRow[] {
    return this.rows
      .filter((r) => r.paperKey !== this.currentPaperKey && !this.dismissed.has(`${r.paperKey}:${r.state}`))
      .sort((a, b) => BG_PRIORITY[a.state] - BG_PRIORITY[b.state]);
  }

  private paint(): void {
    const items = this.visible();
    if (!items.length) {
      this.listOpen = false;
      this.el.hidden = true;
      setKids(this.el);
      return;
    }
    const top = items[0]!;
    this.el.hidden = false;
    this.el.dataset.state = top.state;
    const ic =
      top.state === "approval"
        ? h("span.bg-rail__ic", null, icon("shield"))
        : top.state === "ready"
          ? h("span.bg-rail__ic", null, icon("check"))
          : top.state === "failed"
            ? h("span.bg-rail__ic", null, icon("warn"))
            : h("span.bg-rail__ic", null, h("span.bg-rail__dm", { "aria-hidden": "true" }, h("i"), h("i"), h("i"), h("i")));
    const extra = items.length > 1 ? ` (+${items.length - 1} more)` : "";
    const text =
      top.state === "working"
        ? `${top.title}${extra} ${BG_VERB.working}`
        : `${BG_VERB[top.state]} ${top.title}${extra}`;
    const actionBtn =
      items.length > 1
        ? h(
            "button.bg-rail__act",
            {
              type: "button",
              "aria-expanded": String(this.listOpen),
              onclick: () => {
                this.listOpen = !this.listOpen;
                this.paint();
                if (this.listOpen) {
                  (this.menuEl.querySelector("button:not(:disabled)") as HTMLElement | null)?.focus?.();
                } else {
                  (this.el.querySelector(".bg-rail__act") as HTMLElement | null)?.focus?.();
                }
              },
            },
            this.listOpen ? "Hide ▴" : "List ▾",
          )
        : h(
            "button.bg-rail__act",
            { type: "button", onclick: () => this.cb.onOpenPaper(top.paperKey) },
            BG_ACTION[top.state],
          );
    const dismissBtn =
      top.state !== "approval"
        ? h(
            "button.bg-rail__dismiss",
            {
              type: "button",
              title: "Dismiss",
              "aria-label": `Dismiss notification for ${top.title}`,
              onclick: () => {
                this.dismissed.add(`${top.paperKey}:${top.state}`);
                this.paint();
              },
            },
            icon("close"),
          )
        : null;

    this.menuEl.hidden = !this.listOpen || items.length <= 1;
    if (!this.menuEl.hidden) {
      setKids(
        this.menuEl,
        items.map((r) =>
          h(
            "button.menu__item",
            {
              type: "button",
              role: "menuitem",
              onclick: () => {
                this.listOpen = false;
                this.paint();
                this.cb.onOpenPaper(r.paperKey);
              },
            },
            h(`span.bg-rail__dot.bg-rail__dot--${r.state}`, { "aria-hidden": "true" }),
            h(
              "span.menu__tx",
              null,
              h("span.menu__t", null, r.title),
              h("span.menu__d", null, r.state === "approval" ? "Needs approval" : r.state === "working" ? "Working…" : r.state === "failed" ? "Failed" : "Reply ready"),
            ),
          ),
        ),
      );
    }
    setKids(this.el, ic, h("span.bg-rail__t", { title: text }, text), actionBtn, dismissBtn, this.menuEl);
  }

  dispose(): void {
    this.doc.removeEventListener("pointerdown", this.outside, true);
  }
}

// ───────────────────────────── ConnBanner ─────────────────────────────

export interface ConnBannerProps {
  visible: boolean;
  reconciling: boolean;
  hasThread?: boolean;
  retryAt?: number | undefined;
  detail?: string | undefined;
}

export interface ConnBannerCallbacks {
  onRetryNow(): void;
  onOpenT3(): void;
  /** The way back to the settings (and to another agent) while T3 is unreachable; absent in a locked build. */
  onSettings?: (() => void) | undefined;
}

export class ConnBanner {
  readonly el: HTMLElement;
  private titleEl: HTMLElement;
  private subEl: HTMLElement;
  private retryBtn: HTMLButtonElement;
  private openBtn: HTMLButtonElement;
  private timer: number | null = null;
  private readonly win = env.win;
  private last: ConnBannerProps = { visible: false, reconciling: false };

  constructor(cb: ConnBannerCallbacks) {
    this.titleEl = h("div.conn-banner__t");
    this.subEl = h("div.conn-banner__sub");
    this.retryBtn = h(
      "button.btn.btn--sm",
      { type: "button", onclick: () => cb.onRetryNow() },
      "Retry now",
    ) as HTMLButtonElement;
    this.openBtn = h("button.btn.btn--sm.btn--quiet", { type: "button", onclick: () => cb.onOpenT3() }, "Open T3") as HTMLButtonElement;
    this.el = h(
      "div.conn-banner",
      { role: "region", "aria-label": "T3 connection status", hidden: true },
      h(
        "div.conn-banner__row",
        null,
        h("span.conn-banner__i", null, icon("warn")),
        h("div.conn-banner__tx", null, this.titleEl, this.subEl),
      ),
      h("div.conn-banner__acts", null, this.retryBtn, this.openBtn,
        cb.onSettings ? h("button.btn.btn--sm.btn--quiet.conn-banner__set", { type: "button", onclick: () => cb.onSettings?.() }, "Settings") : null),
    );
  }

  update(p: ConnBannerProps): void {
    this.last = p;
    this.el.hidden = !p.visible;
    this.openBtn.hidden = !p.hasThread;
    this.openBtn.disabled = !p.hasThread;
    if (!p.visible) {
      this.stopTimer();
      return;
    }
    this.paintText();
    if (p.retryAt !== undefined && !p.reconciling) this.startTimer();
    else this.stopTimer();
  }

  private paintText(): void {
    const p = this.last;
    this.titleEl.textContent = p.reconciling
      ? "Reconciling with T3 Code…"
      : "T3 Code disconnected — showing cached thread.";
    const parts: string[] = ["Draft preserved."];
    if (p.reconciling) {
      parts.push("Checking thread history before retrying.");
    } else if (p.retryAt !== undefined) {
      const sec = Math.max(0, Math.ceil((p.retryAt - Date.now()) / 1000));
      parts.push(sec > 0 ? `Retrying in ${sec}s…` : "Retrying soon…");
    }
    if (p.detail) parts.push(p.detail);
    this.subEl.textContent = parts.join(" ");
    this.retryBtn.disabled = p.reconciling;
  }

  private startTimer(): void {
    if (this.timer !== null) return;
    this.timer = this.win.setInterval(() => {
      if (!this.last.visible || this.last.retryAt === undefined) {
        this.stopTimer();
        return;
      }
      this.paintText();
    }, 1000);
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      this.win.clearInterval(this.timer);
      this.timer = null;
    }
  }

  dispose(): void {
    this.stopTimer();
  }
}

// ───────────────────────────── Empty State ─────────────────────────────

export function readingEmptyState(opts: {
  paperTitle: string;
  hasThread: boolean;
  reconciling: boolean;
  detail?: string | undefined;
}): HTMLElement {
  const logo = h("div.mark", { "aria-hidden": "true" }, icon("sparkle"));
  if (opts.reconciling) {
    return h(
      "div.empty.empty--reading",
      null,
      logo,
      h("h2", null, `Connecting to T3…`),
      h("p.empty__hint", null, opts.detail || "Checking for an existing Literature thread."),
    );
  }
  if (opts.hasThread) {
    return h(
      "div.empty.empty--reading",
      null,
      logo,
      h("h2", null, opts.paperTitle || "Reading"),
      h("p.empty__hint", null, opts.detail || "No messages in this thread yet. Ask your first question below."),
    );
  }
  const heading = opts.paperTitle ? `Reading ${opts.paperTitle}` : "Library";
  return h(
    "div.empty.empty--reading",
    null,
    logo,
    h("h2", null, heading),
    h("p.empty__quiet", null, "No thread created until your first question."),
    h(
      "p.empty__hint",
      null,
      "Highlight, crop figures, or read normally — your first message starts a thread in T3 Literature.",
    ),
  );
}
