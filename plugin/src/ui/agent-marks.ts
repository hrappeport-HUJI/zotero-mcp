// Quiet Reading Margin Agent Marks UI: InlineMarksCard (under proposing assistant replies)
// and AgentMarksPopover (opened from header `⋯ → Agent marks (N)`).
// STRICT D1 HONEST-WORDING RULE:
//   - Proposals stay off the page until the reader clicks Add / Add all.
//   - NEVER render a "Hide agent marks" / Hide / Show exclusion toggle.
//   - Positive "Agent marks only" filter toggle renders ONLY when view.agentFilter !== "unsupported".
import type { ZoteroRef } from "../types.ts";
import type { AgentMark, Attribution, MarkResult, ReadingView } from "../t3/contracts.ts";
import { env, h, icon, setKids } from "./dom.ts";
import type { IconName } from "./dom.ts";
import { driverShortLabel } from "./t3-picker.ts";
import { shortModelName } from "./t3-cards.ts";

export type MarkAction = "accept" | "dismiss" | "undo" | "flash";

export const D1_HONEST_NOTE =
  "Zotero 10 cannot hide added agent marks while still showing your own marks.";

const KIND_ICON: Record<AgentMark["kind"], IconName> = {
  highlight: "highlight",
  area: "area",
  note: "note",
};

const SKIP_REASON_LABEL: Record<MarkResult["skipped"][number]["reason"], string> = {
  edited: "you edited",
  moved: "moved",
  missing: "missing from PDF",
  conflict: "conflict",
  stale: "outdated",
  invalid: "invalid",
  unsupported: "unsupported",
};

function agentLabel(by: Attribution): string {
  const m = shortModelName(by.model);
  if (m) return m;
  if (by.driver) return driverShortLabel(by.driver);
  return "Agent";
}

function pageLabel(ref: ZoteroRef): string {
  if (ref.pageLabel) return `p.${ref.pageLabel}`;
  if (ref.pageIndex !== undefined) return `p.${ref.pageIndex + 1}`;
  return "";
}

/** Return the written mark IDs belonging to the most recent written batch. */
export function latestWrittenBatchIds(marks: readonly AgentMark[]): string[] {
  let batchId: string | null = null;
  for (let i = marks.length - 1; i >= 0; i--) {
    const m = marks[i];
    if (m?.state === "written") {
      batchId = m.batchId;
      break;
    }
  }
  if (!batchId) return [];
  return marks.filter((m) => m.state === "written" && m.batchId === batchId).map((m) => m.id);
}

/** Format a MarkResult into honest, plain-language feedback for the status banner. */
export function formatMarkResult(action: MarkAction, result: MarkResult): string {
  const doneCount = result.done.length;
  const skippedGroups = new Map<MarkResult["skipped"][number]["reason"], number>();
  for (const s of result.skipped) {
    skippedGroups.set(s.reason, (skippedGroups.get(s.reason) ?? 0) + 1);
  }
  const skippedSummary = [...skippedGroups.entries()]
    .map(([reason, count]) => `${count} ${SKIP_REASON_LABEL[reason]}`)
    .join(", ");

  if (action === "accept") {
    const noun = doneCount === 1 ? "mark" : "marks";
    if (doneCount > 0 && skippedSummary) return `Added ${doneCount} ${noun} · skipped ${skippedSummary}`;
    if (doneCount > 0) return `Added ${doneCount} ${noun} to PDF`;
    if (skippedSummary) return `Could not add: ${skippedSummary}`;
    return "No marks added";
  }
  if (action === "undo") {
    if (doneCount > 0 && skippedSummary) return `Undid ${doneCount} · kept ${skippedSummary}`;
    if (doneCount > 0) return `Undid ${doneCount} ${doneCount === 1 ? "mark" : "marks"}`;
    if (skippedSummary) return `Kept ${skippedSummary}`;
    return "Nothing to undo";
  }
  if (action === "dismiss") {
    const noun = doneCount === 1 ? "proposal" : "proposals";
    if (doneCount > 0 && skippedSummary) return `Dismissed ${doneCount} ${noun} · skipped ${skippedSummary}`;
    if (doneCount > 0) return `Dismissed ${doneCount} ${noun}`;
    if (skippedSummary) return `Could not dismiss: ${skippedSummary}`;
    return "Nothing dismissed";
  }
  if (doneCount > 0 && skippedSummary) return `Showing on page · could not locate ${skippedSummary}`;
  if (doneCount > 0) return "Showing on page";
  if (skippedSummary) return `Could not locate on page: ${skippedSummary}`;
  return "Could not locate on page";
}

function summarizeResolvedBatch(marks: readonly AgentMark[]): string {
  let written = 0;
  let dismissed = 0;
  let undone = 0;
  let conflict = 0;
  for (const m of marks) {
    if (m.state === "written") written++;
    else if (m.state === "dismissed") dismissed++;
    else if (m.state === "undone") undone++;
    else if (m.state === "conflict") conflict++;
  }
  const parts: string[] = [];
  if (written > 0) parts.push(`${written} ${written === 1 ? "mark" : "marks"} added`);
  if (dismissed > 0) parts.push(`${dismissed} ${dismissed === 1 ? "mark" : "marks"} dismissed`);
  if (undone > 0) parts.push(`${undone} undone`);
  if (conflict > 0) parts.push(`${conflict} conflict`);
  return parts.join(" · ");
}

function statusLabelForMark(state: AgentMark["state"]): string {
  switch (state) {
    case "proposed": return "Proposed";
    case "writing": return "Adding…";
    case "written": return "Added";
    case "dismissed": return "Dismissed";
    case "undone": return "Undone";
    case "conflict": return "Conflict";
  }
}

export interface AgentMarksCallbacks {
  onAction(action: MarkAction, ids: readonly string[]): Promise<MarkResult>;
  onJump(ref: ZoteroRef): void;
  onAgentFilter(on: boolean): void;
}

export interface InlineMarksCardCallbacks {
  onAction(action: MarkAction, ids: readonly string[]): Promise<MarkResult>;
  onJump(ref: ZoteroRef): void;
}

function renderMarkRow(
  m: AgentMark,
  busy: boolean,
  runAction: (action: MarkAction, ids: readonly string[]) => void,
  onJump: (ref: ZoteroRef) => void,
  compact = false,
): HTMLElement {
  const pg = pageLabel(m.ref);
  const who = agentLabel(m.by);
  const badge =
    m.state === "proposed"
      ? h("span.badge--agent.amarks__badge", { title: `Proposed by ${who}` }, icon("sparkle"), who)
      : m.state === "written" || m.state === "writing"
        ? h("span.badge--agent.amarks__badge", { title: `Added by agent (${who})` }, "Agent")
        : null;

  const excerptKids: HTMLElement[] = [];
  if (m.quote) excerptKids.push(h("div.amarks__quote", null, `“${m.quote}”`));
  if (m.comment) {
    excerptKids.push(h("div.amarks__comment", null, m.quote ? `Note: ${m.comment}` : m.comment));
  }
  if (m.state === "conflict" && m.reason) {
    excerptKids.push(h("div.amarks__reason", null, m.reason));
  }

  const acts: (HTMLElement | null)[] = [];
  if (m.state === "proposed") {
    acts.push(
      h(
        "button.btn.btn--sm.btn--quiet",
        { type: "button", disabled: busy || undefined, onclick: () => runAction("flash", [m.id]) },
        "Show",
      ),
      h(
        "button.btn.btn--sm.btn--solid",
        { type: "button", disabled: busy || undefined, onclick: () => runAction("accept", [m.id]) },
        "Add",
      ),
      h(
        "button.btn.btn--sm.btn--quiet",
        { type: "button", disabled: busy || undefined, onclick: () => runAction("dismiss", [m.id]) },
        "Dismiss",
      ),
    );
  } else if (m.state === "written") {
    acts.push(
      h("button.btn.btn--sm.btn--quiet", { type: "button", onclick: () => onJump(m.ref) }, "Jump"),
      h(
        "button.btn.btn--sm.btn--quiet-danger",
        { type: "button", disabled: busy || undefined, onclick: () => runAction("undo", [m.id]) },
        "Undo",
      ),
    );
  } else if (m.state === "writing") {
    acts.push(h("button.btn.btn--sm", { type: "button", disabled: true }, "Adding…"));
  } else if (m.state === "conflict" && m.ref.annotationKey) {
    acts.push(
      h("button.btn.btn--sm.btn--quiet", { type: "button", onclick: () => onJump(m.ref) }, "Jump"),
    );
  }

  return h(
    `div.amarks__row.amarks__row--${m.state}${compact ? ".amarks__row--compact" : ""}`,
    { dataset: { markId: m.id } },
    h(
      "div.amarks__row-head",
      null,
      h("span.amarks__kind", { "aria-hidden": "true" }, icon(KIND_ICON[m.kind])),
      pg ? h("span.amarks__pg", null, pg) : null,
      badge,
      h("span.amarks__status", null, statusLabelForMark(m.state)),
    ),
    excerptKids.length ? h("div.amarks__excerpt", null, excerptKids) : null,
    acts.length ? h("div.amarks__acts", null, acts) : null,
  );
}

// ───────────────────────────── InlineMarksCard ─────────────────────────────

export class InlineMarksCard {
  readonly el: HTMLElement;
  private marks: readonly AgentMark[] = [];
  private streamingPending = false;
  private expanded = false;
  private inFlight = new Set<string>();
  private resultText = "";
  private resultTimer: number | null = null;
  private epoch = 0;
  private lastSig = "";
  private cb: InlineMarksCardCallbacks;

  constructor(cb: InlineMarksCardCallbacks) {
    this.cb = cb;
    this.el = h("div.imarks", { role: "region", "aria-label": "Suggested PDF marks", hidden: true });
  }

  update(marks: readonly AgentMark[], streamingPending = false): void {
    this.marks = marks;
    this.streamingPending = streamingPending;
    this.paint();
  }

  dispose(): void {
    this.epoch++;
    if (this.resultTimer !== null) {
      env.win.clearTimeout(this.resultTimer);
      this.resultTimer = null;
    }
  }

  private showResult(text: string): void {
    this.resultText = text;
    if (this.resultTimer !== null) env.win.clearTimeout(this.resultTimer);
    this.lastSig = "";
    this.paint();
    if (text) {
      this.resultTimer = env.win.setTimeout(() => {
        this.resultTimer = null;
        this.resultText = "";
        this.lastSig = "";
        this.paint();
      }, 5000);
    }
  }

  private runAction(action: MarkAction, ids: readonly string[]): void {
    if (!ids.length) return;
    const ep = this.epoch;
    const lockIds = action === "flash" ? [] : ids;
    for (const id of lockIds) this.inFlight.add(id);
    if (lockIds.length) {
      this.lastSig = "";
      this.paint();
    }
    void this.cb.onAction(action, ids).then(
      (res) => {
        if (ep !== this.epoch) return;
        for (const id of lockIds) this.inFlight.delete(id);
        this.showResult(formatMarkResult(action, res));
      },
      (err) => {
        if (ep !== this.epoch) return;
        for (const id of lockIds) this.inFlight.delete(id);
        this.showResult(err instanceof Error ? err.message : "Mark action failed");
      },
    );
  }

  private paint(): void {
    const marks = this.marks;
    const showPreparing = this.streamingPending && marks.length === 0;
    if (!showPreparing && marks.length === 0 && !this.resultText) {
      if (this.lastSig !== "") {
        this.lastSig = "";
        this.el.hidden = true;
        setKids(this.el);
      }
      return;
    }

    const sig = JSON.stringify([
      showPreparing,
      this.expanded,
      this.resultText,
      [...this.inFlight],
      marks.map((m) => [
        m.id,
        m.state,
        m.kind,
        m.quote ?? "",
        m.comment ?? "",
        m.reason ?? "",
        m.ref.pageLabel ?? "",
        m.ref.pageIndex ?? "",
        m.ref.annotationKey ?? "",
        m.by.model ?? "",
        m.by.driver ?? "",
      ]),
    ]);
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    this.el.hidden = false;

    const resultEl = this.resultText
      ? h("div.imarks__result", { role: "status", "aria-live": "polite" }, this.resultText)
      : null;

    if (showPreparing) {
      this.el.className = "imarks imarks--preparing";
      setKids(
        this.el,
        h("div.imarks__quiet", null, icon("sparkle"), h("span", null, "Preparing PDF marks…")),
        resultEl,
      );
      return;
    }

    const proposed = marks.filter((m) => m.state === "proposed");
    const writing = marks.filter((m) => m.state === "writing");
    const writtenIds = marks.filter((m) => m.state === "written" && !this.inFlight.has(m.id)).map((m) => m.id);
    const hasPending = proposed.length > 0 || writing.length > 0;

    if (hasPending) {
      this.el.className = "imarks imarks--pending";
      const proposedIds = proposed.filter((m) => !this.inFlight.has(m.id)).map((m) => m.id);
      const pendingCount = proposed.length + writing.length;
      const headLabel = `Suggested ${pendingCount} PDF ${pendingCount === 1 ? "mark" : "marks"}`;
      const head = h(
        "div.imarks__head",
        null,
        h("span.imarks__title", null, icon("sparkle"), h("span", null, headLabel)),
        proposedIds.length > 1
          ? h(
              "div.imarks__head-acts",
              null,
              h(
                "button.btn.btn--sm.btn--solid.imarks__add-all",
                { type: "button", onclick: () => this.runAction("accept", proposedIds) },
                `Add all (${proposedIds.length})`,
              ),
              h(
                "button.btn.btn--sm.btn--quiet.imarks__dismiss-all",
                { type: "button", onclick: () => this.runAction("dismiss", proposedIds) },
                "Dismiss all",
              ),
            )
          : null,
      );
      const rows = marks.map((m) =>
        renderMarkRow(
          m,
          m.state === "writing" || this.inFlight.has(m.id),
          (a, ids) => this.runAction(a, ids),
          (ref) => this.cb.onJump(ref),
          true,
        ),
      );
      setKids(this.el, resultEl, head, h("div.imarks__list", null, rows));
      return;
    }

    // All marks resolved -> collapse to a quiet expandable 1-line summary
    this.el.className = `imarks imarks--resolved${this.expanded ? " imarks--open" : ""}`;
    const summaryText = summarizeResolvedBatch(marks) || "Marks updated";
    const toggleBtn = h(
      "button.imarks__summary",
      {
        type: "button",
        "aria-expanded": String(this.expanded),
        onclick: () => {
          this.expanded = !this.expanded;
          this.lastSig = "";
          this.paint();
          (this.el.querySelector(".imarks__summary") as HTMLElement | null)?.focus?.();
        },
      },
      icon("sparkle"),
      h("span.imarks__summary-t", null, summaryText),
      icon("chevDown", "imarks__chev"),
    );

    const quickUndoBtn =
      writtenIds.length > 0
        ? h(
            "button.lnk.imarks__undo",
            {
              type: "button",
              onclick: () => this.runAction("undo", writtenIds),
            },
            "Undo",
          )
        : null;

    const listEl = this.expanded
      ? h(
          "div.imarks__list",
          null,
          marks.map((m) =>
            renderMarkRow(
              m,
              this.inFlight.has(m.id),
              (a, ids) => this.runAction(a, ids),
              (ref) => this.cb.onJump(ref),
              true,
            ),
          ),
        )
      : null;

    const footUndoBatch =
      this.expanded && writtenIds.length > 1
        ? h(
            "div.imarks__foot",
            null,
            h(
              "button.btn.btn--sm.btn--quiet.amarks__undo-batch",
              { type: "button", onclick: () => this.runAction("undo", writtenIds) },
              icon("undo"),
              "Undo batch",
            ),
          )
        : null;

    setKids(
      this.el,
      resultEl,
      h("div.imarks__collapsed", null, toggleBtn, quickUndoBtn),
      listEl,
      footUndoBatch,
    );
  }
}

// ───────────────────────────── AgentMarksPopover ─────────────────────────────

export class AgentMarksPopover {
  readonly el: HTMLElement;
  private open = false;
  private marks: readonly AgentMark[] = [];
  private agentFilter: ReadingView["agentFilter"] = "unsupported";
  private inFlight = new Set<string>();
  private resultText = "";
  private resultTimer: number | null = null;
  private epoch = 0;
  private returnFocusTo: HTMLElement | null = null;
  private cb: AgentMarksCallbacks;
  private outside: (e: Event) => void;

  constructor(cb: AgentMarksCallbacks) {
    this.cb = cb;
    this.el = h("div.amarks-pop", {
      role: "dialog",
      "aria-label": "Agent marks",
      hidden: true,
    });
    this.el.addEventListener("keydown", (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape" && this.open) {
        e.preventDefault();
        e.stopPropagation();
        this.close(true);
      }
    });
    this.outside = (e: Event) => {
      if (!this.open) return;
      const path = e.composedPath();
      if (!path.includes(this.el) && !(this.returnFocusTo && path.includes(this.returnFocusTo))) {
        this.close(false);
      }
    };
    env.doc.addEventListener("pointerdown", this.outside, true);
  }

  get isOpen(): boolean {
    return this.open;
  }

  toggle(anchorEl: HTMLElement): void {
    if (this.open) this.close(true);
    else this.show(anchorEl);
  }

  show(anchorEl: HTMLElement): void {
    this.returnFocusTo = anchorEl;
    this.open = true;
    this.el.hidden = false;
    this.paint(true);
  }

  close(restoreFocus = false): void {
    if (!this.open) return;
    this.open = false;
    this.el.hidden = true;
    if (restoreFocus) this.returnFocusTo?.focus?.();
  }

  reset(): void {
    this.epoch++;
    if (this.resultTimer !== null) {
      env.win.clearTimeout(this.resultTimer);
      this.resultTimer = null;
    }
    this.inFlight.clear();
    this.resultText = "";
    this.marks = [];
    this.agentFilter = "unsupported";
    this.open = false;
    this.el.hidden = true;
    setKids(this.el);
  }

  dispose(): void {
    this.epoch++;
    if (this.resultTimer !== null) {
      env.win.clearTimeout(this.resultTimer);
      this.resultTimer = null;
    }
    env.doc.removeEventListener("pointerdown", this.outside, true);
  }

  update(marks: readonly AgentMark[], agentFilter: ReadingView["agentFilter"]): void {
    this.marks = marks;
    this.agentFilter = agentFilter;
    if (this.open) this.paint(false);
  }

  private showResult(text: string): void {
    this.resultText = text;
    if (this.resultTimer !== null) env.win.clearTimeout(this.resultTimer);
    if (this.open) this.paint(false);
    if (text) {
      this.resultTimer = env.win.setTimeout(() => {
        this.resultTimer = null;
        this.resultText = "";
        if (this.open) this.paint(false);
      }, 5000);
    }
  }

  private runAction(action: MarkAction, ids: readonly string[]): void {
    if (!ids.length) return;
    const ep = this.epoch;
    const lockIds = action === "flash" ? [] : ids;
    for (const id of lockIds) this.inFlight.add(id);
    if (lockIds.length && this.open) this.paint(false);
    void this.cb.onAction(action, ids).then(
      (res) => {
        if (ep !== this.epoch) return;
        for (const id of lockIds) this.inFlight.delete(id);
        this.showResult(formatMarkResult(action, res));
      },
      (err) => {
        if (ep !== this.epoch) return;
        for (const id of lockIds) this.inFlight.delete(id);
        this.showResult(err instanceof Error ? err.message : "Mark action failed");
      },
    );
  }

  private paint(focusFirst: boolean): void {
    const head = h(
      "div.amarks-pop__head",
      null,
      h("span.amarks-pop__title", null, icon("sparkle"), `Agent marks (${this.marks.length})`),
      h(
        "button.iconbtn.iconbtn--sm",
        { type: "button", "aria-label": "Close agent marks", onclick: () => this.close(true) },
        icon("close"),
      ),
    );

    const filterRow =
      this.agentFilter !== "unsupported"
        ? h(
            "div.amarks-pop__filter-row",
            null,
            h(
              "button.amarks__filter",
              {
                type: "button",
                "aria-pressed": String(this.agentFilter === "on"),
                title: this.agentFilter === "on"
                  ? "Showing only agent marks in PDF — click to restore your previous filter"
                  : "Filter PDF sidebar to agent marks only (tag: zotero-agent)",
                onclick: () => this.cb.onAgentFilter(this.agentFilter !== "on"),
              },
              icon("eye"),
              "Agent marks only",
            ),
          )
        : null;

    const noteEl = h(
      "div.amarks__note",
      null,
      D1_HONEST_NOTE,
      this.agentFilter === "unsupported"
        ? " Filter by tag zotero-agent in Zotero's sidebar to view only agent marks."
        : "",
    );

    const resultEl = this.resultText
      ? h("div.amarks__result", { role: "status", "aria-live": "polite" }, this.resultText)
      : null;

    const listEl = this.marks.length
      ? h(
          "div.amarks__list",
          null,
          this.marks.map((m) =>
            renderMarkRow(
              m,
              m.state === "writing" || this.inFlight.has(m.id),
              (a, ids) => this.runAction(a, ids),
              (ref) => {
                this.close(false);
                this.cb.onJump(ref);
              },
            ),
          ),
        )
      : h("div.amarks-pop__empty", null, "No agent marks on this paper yet.");

    const proposedIds = this.marks
      .filter((m) => m.state === "proposed" && !this.inFlight.has(m.id))
      .map((m) => m.id);
    const batchIds = latestWrittenBatchIds(this.marks).filter((id) => !this.inFlight.has(id));
    const foot =
      proposedIds.length > 0 || batchIds.length > 1
        ? h(
            "div.amarks__foot",
            null,
            proposedIds.length > 0
              ? h(
                  "button.btn.btn--sm.btn--solid.amarks__add-all",
                  { type: "button", onclick: () => this.runAction("accept", proposedIds) },
                  `Add all (${proposedIds.length})`,
                )
              : null,
            h("span.amarks__spacer"),
            batchIds.length > 1
              ? h(
                  "button.btn.btn--sm.btn--quiet.amarks__undo-batch",
                  { type: "button", onclick: () => this.runAction("undo", batchIds) },
                  icon("undo"),
                  "Undo batch",
                )
              : null,
          )
        : null;

    setKids(this.el, head, resultEl, filterRow, noteEl, listEl, foot);
    if (focusFirst) {
      (this.el.querySelector("button:not([disabled])") as HTMLElement | null)?.focus?.();
    }
  }
}
