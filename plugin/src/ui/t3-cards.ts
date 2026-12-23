// T3 feed cards & metadata helpers: quiet 1-line attribution, icon-only origin indicator,
// session date & inline handoff dividers (with re-attach popover), actionable approval cards
// (with directWrite warning & Decline focus), inline .ask cards, and pending/uncertain recovery controls.
import type { ZoteroRef } from "../types.ts";
import type { Anchor, Answer, Attribution, Decision, OmittedAttachment, ProviderChoice, RequestCard, RowMeta } from "../t3/contracts.ts";
import { env, h, icon, setKids } from "./dom.ts";
import { trackOverlay } from "./t3-lightbox.ts";
import { safeSwatchColor } from "./margin-lens.ts";
import { driverDotClass, driverShortLabel, shortEffort } from "./t3-picker.ts";

// ───────────────────────────── Formatting helpers ─────────────────────────────

export function formatTurnTime(iso: string | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export function formatDayLabel(prevIso: string | undefined, curIso: string | undefined): string | null {
  if (!curIso) return null;
  const cur = Date.parse(curIso);
  if (Number.isNaN(cur)) return null;
  if (!prevIso) return null;
  const prev = Date.parse(prevIso);
  if (Number.isNaN(prev)) return null;
  const gapMs = cur - prev;
  if (gapMs <= 12 * 3600_000) return null;
  const dateStr = new Date(cur).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  const days = Math.round(gapMs / 86_400_000);
  if (days >= 60) {
    const months = Math.round(days / 30);
    return `${months} months later — ${dateStr}`;
  }
  if (days >= 2) return `${days} days later — ${dateStr}`;
  return dateStr;
}

export function shortModelName(model: string | null | undefined): string {
  if (!model) return "";
  const parts = model.split("/");
  const base = parts[parts.length - 1] ?? model;
  return base.length > 26 ? `${base.slice(0, 25)}…` : base;
}

function attributionLabel(attr: Attribution, modelLabel?: string): string {
  const m = shortModelName(modelLabel || attr.model);
  const eff = shortEffort(attr.effort);
  if (m) return eff ? `${m} · ${eff}` : m;
  if (attr.driver) {
    const d = driverShortLabel(attr.driver);
    return eff ? `${d} · ${eff}` : d;
  }
  return eff;
}

function attributionTooltip(attr: Attribution, origin: RowMeta["origin"]): string {
  const lines = [
    attr.driver ? `Provider: ${driverShortLabel(attr.driver)} (${attr.driver})` : "",
    attr.instanceId ? `Instance: ${attr.instanceId}` : "",
    attr.model ? `Model: ${attr.model}` : "",
    attr.effort ? `Effort: ${attr.effort}` : "",
    `Basis: ${attr.basis}`,
    origin === "elsewhere" ? "Origin: via T3" : "Origin: Zotero",
  ].filter(Boolean);
  return lines.join(" · ");
}

// ───────────────────────────── Attribution & Dividers ─────────────────────────────

export interface AttributionMetaExtras {
  modelLabel?: string | undefined;
  anchors?: readonly Anchor[] | undefined;
  onJumpPdf?: ((ref: ZoteroRef) => void) | undefined;
  onFilterMark?: ((anchorId: string) => void) | undefined;
}

function renderAnchorJumpPill(
  anchor: Anchor,
  onJumpPdf?: (ref: ZoteroRef) => void,
  onFilterMark?: (anchorId: string) => void,
): HTMLElement {
  const swatch = h("span.anchor-pill__swatch", { "aria-hidden": "true" });
  const safe = safeSwatchColor(anchor.color);
  if (safe) swatch.style.setProperty("background", safe);
  const orphanIc = anchor.state === "orphaned" ? icon("unlink", "anchor-pill__unlink") : null;
  const jumpBtn = h(
    "button.anchor-pill__jump",
    {
      type: "button",
      title: anchor.state === "orphaned"
        ? `Mark not found in PDF — click to inspect ${anchor.label}`
        : `Jump to ${anchor.label} in PDF`,
      onclick: () => (anchor.state === "orphaned" && onFilterMark ? onFilterMark(anchor.id) : onJumpPdf?.(anchor.ref)),
    },
    swatch,
    orphanIc,
    h("span.anchor-pill__lbl", null, `${anchor.label} ↗`),
  );
  const filterBtn = onFilterMark
    ? h(
        "button.anchor-pill__filter",
        {
          type: "button",
          title: `Open discussion for ${anchor.label}`,
          "aria-label": `Open discussion for ${anchor.label}`,
          onclick: () => onFilterMark(anchor.id),
        },
        icon("link"),
      )
    : null;
  return h(`span.anchor-pill${anchor.state === "orphaned" ? ".anchor-pill--orphan" : ""}`, null, jumpBtn, filterBtn);
}

export function renderAttributionMeta(meta: RowMeta, extras?: AttributionMetaExtras): HTMLElement | null {
  const attr = meta.attribution;
  const time = formatTurnTime(meta.at);
  const anchors = extras?.anchors ?? [];
  if (!attr && meta.origin !== "elsewhere" && !time && !anchors.length) return null;
  const dotCls = driverDotClass(attr?.driver);
  const attrLabelText = attr ? attributionLabel(attr, extras?.modelLabel) : "";
  const attrEl = attr && attrLabelText
    ? h(
        "span.attr-pill",
        { title: attributionTooltip(attr, meta.origin) },
        h(`span.prov-dot${dotCls ? `.${dotCls}` : ""}`, { "aria-hidden": "true" }),
        h("span.attr-pill__t", null, attrLabelText),
      )
    : null;
  const originEl =
    meta.origin === "elsewhere"
      ? h(
          "span.origin-ic",
          {
            role: "img",
            "aria-label": "via T3",
            title: "Sent or generated outside Zotero (via T3)",
          },
          icon("external"),
        )
      : null;
  const anchorPills = anchors.map((a) => renderAnchorJumpPill(a, extras?.onJumpPdf, extras?.onFilterMark));
  const timeTip = meta.at ? (Date.parse(meta.at) ? new Date(meta.at).toLocaleString() : meta.at) : "";
  const timeEl = time ? h("span.msg__time", { title: timeTip }, time) : null;
  return h("div.msg__meta", null, attrEl, originEl, ...anchorPills, timeEl);
}

export function formatOmittedLabel(label: string, pageLabel?: string): string {
  if (!pageLabel) return label;
  const escaped = pageLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\bp\\.?\\s*${escaped}\\b`, "i").test(label)) return label;
  return `${label} · p.${pageLabel}`;
}

export function resolveProviderDisplayLabel(
  raw: string | null | undefined,
  providers?: readonly ProviderChoice[],
): string {
  if (!raw) return "Agent";
  const found = providers?.find((p) => p.instanceId === raw || p.driver === raw);
  if (found?.label) return found.label;
  return driverShortLabel(raw);
}

export function resolveModelDisplayLabel(
  slug: string | null | undefined,
  providers?: readonly ProviderChoice[],
): string {
  if (!slug) return "";
  if (providers) {
    for (const p of providers) {
      const exact = p.models.find((m) => m.slug === slug);
      if (exact?.name) return exact.name;
    }
    const norm = slug.replace(/\./g, "-");
    for (const p of providers) {
      const fuzzy = p.models.find((m) => m.slug.replace(/\./g, "-") === norm);
      if (fuzzy?.name) return fuzzy.name;
    }
  }
  return shortModelName(slug);
}

export function renderDayDivider(label: string): HTMLElement {
  return h("div.day-div", { role: "separator", "aria-label": label }, label);
}

export interface HandoffDividerOptions {
  omittedItems?: readonly OmittedAttachment[] | undefined;
  providers?: readonly ProviderChoice[] | undefined;
  onReattach?: ((ids: readonly string[]) => void) | undefined;
  onDismissHandoff?: ((handoffId: string) => void) | undefined;
  fallbackLabel?: string | undefined;
}

export function renderHandoffDivider(
  meta: RowMeta,
  omittedCount: number,
  onReopenOmitted?: (handoffId: string) => void,
  fallbackLabelOrOpts?: string | HandoffDividerOptions,
): HTMLElement {
  const opts: HandoffDividerOptions =
    typeof fallbackLabelOrOpts === "string"
      ? { fallbackLabel: fallbackLabelOrOpts }
      : (fallbackLabelOrOpts ?? {});
  const items = (opts.omittedItems ?? []).filter((o) => o.state !== "restored");
  const pendingIds = items.filter((o) => o.state === "omitted").map((o) => o.id);
  const effectiveOmitted = opts.omittedItems ? pendingIds.length : omittedCount;
  const hasPopoverItems = items.length > 0 && (!!opts.onReattach || !!opts.onDismissHandoff);

  const attr = meta.attribution;
  const provName = attr?.instanceId
    ? resolveProviderDisplayLabel(attr.instanceId, opts.providers)
    : attr?.driver
      ? resolveProviderDisplayLabel(attr.driver, opts.providers)
      : items[0]?.toLabel
        ? resolveProviderDisplayLabel(items[0].toLabel, opts.providers)
        : "";
  const modelPart = resolveModelDisplayLabel(attr?.model, opts.providers);
  const eff = shortEffort(attr?.effort);
  const toLabel = modelPart
    ? `${eff ? `${modelPart} · ${eff}` : modelPart}`
    : provName
      ? eff
        ? `${provName} · ${eff}`
        : provName
      : opts.fallbackLabel || "another provider";

  const figNoun = effectiveOmitted === 1 ? "figure" : "figures";
  const allNonImage = items.length > 0 && items.filter((o) => o.state === "omitted").every((o) => o.kind !== "area" && o.kind !== "image");
  const noun = allNonImage ? (effectiveOmitted === 1 ? "item" : "items") : figNoun;

  const headline =
    !attr?.model && !attr?.driver && !items.length && opts.fallbackLabel
      ? opts.fallbackLabel
      : `Switched to ${toLabel}`;

  const doc = env.doc;
  const popover = h("div.handoff-pop", { role: "dialog", "aria-label": "Omitted attachments", hidden: true });
  let popOpen = false;
  let outsideListener: ((e: Event) => void) | null = null;
  let untrackPop: (() => void) | null = null;

  const closePop = (restore?: HTMLElement | null) => {
    if (!popOpen) return;
    popOpen = false;
    popover.hidden = true;
    reattachBtn?.setAttribute("aria-expanded", "false");
    if (outsideListener) {
      doc.removeEventListener("pointerdown", outsideListener, true);
      outsideListener = null;
    }
    untrackPop?.();
    untrackPop = null;
    restore?.focus?.();
  };

  const paintPop = () => {
    if (!hasPopoverItems) return;
    const fromRaw = items[0]?.fromLabel;
    const toRaw = items[0]?.toLabel;
    const fromName = fromRaw ? resolveProviderDisplayLabel(fromRaw, opts.providers) : "";
    const toName = toRaw ? resolveProviderDisplayLabel(toRaw, opts.providers) : toLabel;
    const sub = fromName ? `Not carried from ${fromName} to ${toName}` : `Not carried to ${toName}`;

    const rows = items.map((o) => {
      const label = formatOmittedLabel(o.label, o.pageLabel);
      const queued = o.state === "queued";
      const unavail = o.state === "unavailable";
      return h(
        `button.handoff-pop__item${queued ? ".handoff-pop__item--queued" : ""}${unavail ? ".handoff-pop__item--unavail" : ""}`,
        {
          type: "button",
          disabled: unavail || queued || undefined,
          title: unavail
            ? "Source image is no longer cached — reselect in PDF"
            : queued
              ? "Queued for next turn"
              : `Re-attach ${label}`,
          onclick: () => {
            if (!unavail && o.state === "omitted") {
              opts.onReattach?.([o.id]);
              closePop(reattachBtn);
            }
          },
        },
        icon(queued ? "check" : o.kind === "area" || o.kind === "image" ? "area" : "plus"),
        h("span.handoff-pop__lbl", null, label),
        unavail ? h("span.handoff-pop__st", null, "Unavailable") : queued ? h("span.handoff-pop__st", null, "Queued") : h("span.handoff-pop__st", null, "Re-attach"),
      );
    });

    const acts: (HTMLElement | null)[] = [];
    if (pendingIds.length > 1 && opts.onReattach) {
      acts.push(
        h(
          "button.btn.btn--sm.btn--solid",
          {
            type: "button",
            onclick: () => {
              opts.onReattach?.(pendingIds);
              closePop(reattachBtn);
            },
          },
          `Re-attach all (${pendingIds.length})`,
        ),
      );
    } else if (pendingIds.length === 1 && opts.onReattach) {
      acts.push(
        h(
          "button.btn.btn--sm.btn--solid",
          {
            type: "button",
            onclick: () => {
              opts.onReattach?.(pendingIds);
              closePop(reattachBtn);
            },
          },
          "Re-attach",
        ),
      );
    }
    if (meta.handoffId && opts.onDismissHandoff) {
      acts.push(
        h(
          "button.btn.btn--sm.btn--quiet",
          {
            type: "button",
            onclick: () => {
              const hid = meta.handoffId!;
              closePop(null);
              opts.onDismissHandoff?.(hid);
            },
          },
          "Dismiss",
        ),
      );
    }

    setKids(
      popover,
      h("div.handoff-pop__head", null, h("span.handoff-pop__t", null, sub)),
      h("div.handoff-pop__list", null, rows),
      acts.length ? h("div.handoff-pop__acts", null, ...acts) : null,
    );
  };

  let reattachBtn: HTMLButtonElement | null = null;
  const openOrReopen = () => {
    if (hasPopoverItems) {
      if (popOpen) {
        closePop(reattachBtn);
        return;
      }
      popOpen = true;
      popover.hidden = false;
      reattachBtn?.setAttribute("aria-expanded", "true");
      paintPop();
      outsideListener = (e: Event) => {
        if (!wrap.isConnected || !e.composedPath().includes(wrap)) closePop(null);
      };
      doc.addEventListener("pointerdown", outsideListener, true);
      untrackPop = trackOverlay(wrap, () => closePop(null));
      (popover.querySelector("button:not(:disabled)") as HTMLElement | null)?.focus?.();
    } else if (meta.handoffId && onReopenOmitted) {
      onReopenOmitted(meta.handoffId);
    }
  };

  if (effectiveOmitted > 0 && (hasPopoverItems || (meta.handoffId && onReopenOmitted))) {
    reattachBtn = h(
      "button.handoff-div__omit",
      {
        type: "button",
        "aria-haspopup": hasPopoverItems ? "dialog" : undefined,
        "aria-expanded": hasPopoverItems ? "false" : undefined,
        onclick: openOrReopen,
      },
      "Re-attach",
    ) as HTMLButtonElement;
  }

  const summary =
    effectiveOmitted > 0
      ? `${headline} · ${effectiveOmitted} ${noun} omitted`
      : headline;

  const pillKids: (Node | string | null)[] = [
    icon("swap"),
    h("span.handoff-div__t", null, summary),
  ];
  if (reattachBtn) {
    pillKids.push(h("span.handoff-div__sep", { "aria-hidden": "true" }, "·"), reattachBtn);
  }

  const wrap = h(
    "div.handoff-div",
    { role: "separator", "aria-label": summary },
    h("div.handoff-div__line", null, h("span.handoff-div__pill", null, ...pillKids)),
    popover,
  );
  wrap.addEventListener("keydown", (e) => {
    if (popOpen && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closePop(reattachBtn);
    }
  });
  return wrap;
}

export function renderPendingBar(
  meta: RowMeta,
  blockedReason: string | undefined,
  onRetryDelivery: (messageId: string) => void,
  onAbandon: (messageId: string) => void,
): HTMLElement | null {
  if (!meta.pending) return null;
  const msgId = meta.messageId;
  if (meta.pending === "sending") {
    return h("div.pending-bar", { role: "status" }, "Sending to T3…");
  }
  const rejected =
    blockedReason === "Delivery rejected" ||
    blockedReason === "Upload interrupted. Restore the draft";
  return h(
    "div.pending-bar.pending-bar--uncertain",
    { role: "status" },
    h("span", null, rejected ? `${blockedReason} — draft can be restored.` : "Delivery uncertain — checking before retrying."),
    msgId && !rejected
      ? h(
          "button.btn.btn--sm",
          { type: "button", onclick: () => onRetryDelivery(msgId) },
          "Retry delivery",
        )
      : null,
    msgId
      ? h(
          "button.btn.btn--sm.btn--quiet",
          {
            type: "button",
            disabled: !rejected || undefined,
            title: rejected ? undefined : "Wait for T3 check to finish before abandoning",
            onclick: () => onAbandon(msgId),
          },
          "Abandon & restore draft",
        )
      : null,
  );
}

// ───────────────────────────── Approval Card ─────────────────────────────

type ApprovalCard = Extract<RequestCard, { kind: "approval" }>;
type QuestionCard = Extract<RequestCard, { kind: "question" }>;

export function requestCardSig(card: RequestCard): string {
  const base = [
    card.requestId,
    card.kind,
    card.status,
    card.actionable,
    card.notActionableReason ?? "",
    card.resolvedWhere ?? "",
  ];
  if (card.kind === "approval") {
    return JSON.stringify([
      ...base,
      card.title,
      card.detail ?? "",
      card.directWrite,
      card.feedbackAllowed,
      card.resolvedDecision ?? "",
      card.options.map((o) => [o.decision, o.label, o.warning ?? ""]),
    ]);
  }
  return JSON.stringify([
    ...base,
    card.dismissable,
    card.answers ?? null,
    card.questions.map((q) => [
      q.id,
      q.header,
      q.question,
      q.multiSelect,
      q.allowCustom,
      q.required,
      q.options.map((o) => [o.value, o.label, o.description ?? ""]),
    ]),
  ]);
}

function decisionLabel(decision: Decision | undefined, where: RequestCard["resolvedWhere"]): string {
  const base =
    decision === "accept"
      ? "Allowed once"
      : decision === "acceptForSession"
        ? "Allowed for session"
        : decision === "acceptAlways"
          ? "Allowed always"
          : decision === "decline"
            ? "Denied"
            : decision === "cancel"
              ? "Cancelled"
              : "Resolved";
  return where === "elsewhere" ? `${base} in T3` : base;
}

function approvalBtnClass(decision: Decision, directWrite: boolean): string {
  if (decision === "decline" || decision === "cancel") {
    return directWrite ? "btn.btn--danger.btn--sm" : "btn.btn--quiet-danger.btn--sm";
  }
  if (decision === "accept" && !directWrite) return "btn.btn--solid.btn--sm";
  return "btn.btn--sm";
}

function approvalOptionLabel(opt: ApprovalCard["options"][number]): string {
  if (opt.label) return opt.label;
  switch (opt.decision) {
    case "accept": return "Allow once";
    case "acceptForSession": return "Allow session";
    case "acceptAlways": return "Allow always";
    case "decline": return "Decline";
    case "cancel": return "Cancel";
  }
}

type AskFocusTarget =
  | { kind: "opt"; index: number }
  | { kind: "custom" }
  | { kind: "prev" }
  | { kind: "next" }
  | { kind: "submit" };

export class T3RequestCardView {
  readonly el: HTMLElement;
  private card!: RequestCard;
  private lastSig = "";
  private focusedOnce = false;
  private declineBtn: HTMLButtonElement | null = null;
  private feedback = "";
  private stepIdx = 0;
  private drafts = new Map<string, { selected: Set<string>; custom: string }>();
  private onRespond: (requestId: string, answer: Answer) => void;
  private onAnnounce: ((s: string) => void) | undefined;
  private onOpenT3: (() => void) | undefined;

  constructor(
    card: RequestCard,
    onRespond: (requestId: string, answer: Answer) => void,
    onAnnounce?: (s: string) => void,
    onOpenT3?: () => void,
  ) {
    this.onRespond = onRespond;
    this.onAnnounce = onAnnounce;
    this.onOpenT3 = onOpenT3;
    this.el = h("div");
    this.update(card);
  }

  update(card: RequestCard): void {
    const sig = requestCardSig(card);
    if (sig === this.lastSig) {
      if (card.kind === "approval") this.maybeFocusDecline(card);
      return;
    }
    const prevStatus = this.card?.status;
    if (this.card?.requestId !== card.requestId) {
      this.focusedOnce = false;
      this.feedback = "";
      this.stepIdx = 0;
      this.drafts.clear();
      this.declineBtn = null;
    }
    this.lastSig = sig;
    this.card = card;
    if (card.kind === "approval") this.paintApproval(card, prevStatus);
    else this.paintQuestion(card, prevStatus);
  }

  private maybeFocusDecline(card: ApprovalCard): void {
    if (card.directWrite && card.actionable && !this.focusedOnce && this.el.isConnected && this.declineBtn) {
      this.focusedOnce = true;
      this.declineBtn.focus?.();
    }
  }

  private paintApproval(card: ApprovalCard, prevStatus: RequestCard["status"] | undefined): void {
    this.declineBtn = null;
    if (card.status !== "pending") {
      this.el.className = "perm perm--t3 perm--done";
      this.el.setAttribute("role", "group");
      this.el.setAttribute("aria-label", card.title);
      const allowed = card.resolvedDecision === "accept" || card.resolvedDecision === "acceptForSession" || card.resolvedDecision === "acceptAlways";
      const summary =
        card.status === "cancelled"
          ? "Cancelled"
          : card.status === "expired"
            ? "Expired"
            : decisionLabel(card.resolvedDecision, card.resolvedWhere);
      setKids(
        this.el,
        icon(card.status === "resolved" ? (allowed ? "check" : "close") : "info"),
        h("span.perm__what", null, card.title),
        h("span.perm__res", null, summary),
      );
      return;
    }

    this.el.className = "perm perm--t3";
    this.el.setAttribute("role", "group");
    this.el.setAttribute("aria-label", `Approval needed: ${card.title}`);

    const directWriteWarn = card.directWrite
      ? h(
          "div.perm__dw",
          { role: "alert" },
          icon("warn"),
          "Direct library write: skips review and undo",
        )
      : null;

    const preview = card.detail ? h("pre.perm__preview", null, card.detail) : null;

    const notActionable = !card.actionable
      ? h("div.perm__na", null, card.notActionableReason || "Waiting — resolve this request in T3 Code.")
      : null;

    const feedbackRow =
      card.feedbackAllowed && card.actionable
        ? h(
            "div.perm__feedback",
            null,
            h("input.input.input--sm", {
              type: "text",
              value: this.feedback,
              placeholder: "Optional feedback when declining…",
              "aria-label": "Feedback for declining",
              oninput: (e: Event) => {
                this.feedback = (e.target as HTMLInputElement).value;
              },
            }),
          )
        : null;

    let hasAcceptAlways = false;
    const optButtons: HTMLElement[] = [];
    for (const opt of card.options) {
      if (opt.decision === "acceptAlways") {
        hasAcceptAlways = true;
        continue;
      }
      const isDecline = opt.decision === "decline" || opt.decision === "cancel";
      const btn = h(
        `button.${approvalBtnClass(opt.decision, card.directWrite)}`,
        {
          type: "button",
          disabled: !card.actionable || undefined,
          title: opt.warning,
          onclick: () => {
            const fb = isDecline ? this.feedback.trim() : "";
            this.onRespond(
              card.requestId,
              fb ? { decision: opt.decision, feedback: fb } : { decision: opt.decision },
            );
          },
        },
        approvalOptionLabel(opt),
      ) as HTMLButtonElement;
      if (opt.decision === "decline" && !this.declineBtn) this.declineBtn = btn;
      optButtons.push(btn);
    }

    if (hasAcceptAlways) {
      optButtons.push(
        this.onOpenT3
          ? h(
              "button.lnk.perm__always",
              { type: "button", onclick: () => this.onOpenT3?.() },
              "Set permanent rules in T3",
            )
          : h("span.perm__always", null, "Set permanent rules in T3"),
      );
    }

    const optsEl = h("div.perm__opts", null, optButtons);

    const warnings = card.options
      .filter((o) => o.warning && o.decision !== "acceptAlways")
      .map((o) => h("div.perm__warn", null, `${approvalOptionLabel(o)}: ${o.warning}`));

    setKids(
      this.el,
      h(
        "div.perm__head",
        null,
        h("div.perm__q", null, icon("shield"), "Approval needed"),
        card.resolvedWhere === "elsewhere"
          ? h("span.origin-ic.perm__origin", { role: "img", "aria-label": "via T3", title: "Resolved via T3" }, icon("external"))
          : null,
      ),
      h("div.perm__what", null, card.title),
      directWriteWarn,
      preview,
      ...warnings,
      feedbackRow,
      notActionable,
      optsEl,
    );

    if (prevStatus !== "pending") {
      this.onAnnounce?.(`Approval needed: ${card.title}`);
    }
    this.maybeFocusDecline(card);
  }

  private stateFor(qId: string): { selected: Set<string>; custom: string } {
    let s = this.drafts.get(qId);
    if (!s) {
      s = { selected: new Set<string>(), custom: "" };
      this.drafts.set(qId, s);
    }
    return s;
  }

  private paintQuestion(
    card: QuestionCard,
    prevStatus: RequestCard["status"] | undefined,
    focusTarget?: AskFocusTarget,
  ): void {
    const qs = card.questions;
    if (card.status !== "pending") {
      this.el.className = "ask ask--done";
      this.el.setAttribute("role", "group");
      this.el.setAttribute("aria-label", "Question resolved");
      if (!qs.length) {
        const resText =
          card.status === "cancelled"
            ? "Skipped"
            : card.status === "expired"
              ? "Expired"
              : card.resolvedWhere === "elsewhere"
                ? "Answered in T3"
                : "Answered";
        setKids(
          this.el,
          icon(card.status === "resolved" ? "check" : "info"),
          h("span.ask__sum", null, "Agent question"),
          h("span.ask__res", null, resText),
        );
        return;
      }
      const rows = qs.map((item) => {
        const ansList = card.answers ? card.answers[item.id] : undefined;
        const rawAns = ansList?.length ? ansList.join(", ") : "";
        const resText =
          card.status === "cancelled"
            ? "Skipped"
            : card.status === "expired"
              ? "Expired"
              : card.resolvedWhere === "elsewhere"
                ? rawAns
                  ? `${rawAns} (in T3)`
                  : "Answered in T3"
                : rawAns || "Answered";
        return h(
          "div.ask--done__row",
          null,
          h("span.ask__sum", null, item.question),
          h("span.ask__res", null, resText),
        );
      });
      setKids(
        this.el,
        icon(card.status === "resolved" ? "check" : "info"),
        h("div.ask--done__list", null, rows),
      );
      return;
    }

    if (!qs.length) {
      this.el.className = "ask";
      setKids(this.el, h("div.ask__head", null, icon("question"), "Agent asks"));
      return;
    }

    this.stepIdx = Math.max(0, Math.min(qs.length - 1, this.stepIdx));
    const q = qs[this.stepIdx]!;
    const st = this.stateFor(q.id);
    this.el.className = "ask";
    this.el.setAttribute("role", "group");
    this.el.setAttribute("aria-label", `Agent asks: ${q.question}`);

    const optRows = q.options.map((opt, idx) => {
      const checked = st.selected.has(opt.value);
      return h(
        `button.ask__opt${checked ? ".ask__opt--on" : ""}`,
        {
          type: "button",
          role: q.multiSelect ? "checkbox" : "radio",
          "aria-checked": String(checked),
          disabled: !card.actionable || undefined,
          onclick: () => {
            if (q.multiSelect) {
              if (st.selected.has(opt.value)) st.selected.delete(opt.value);
              else st.selected.add(opt.value);
            } else {
              st.selected.clear();
              st.selected.add(opt.value);
              st.custom = "";
            }
            this.paintQuestion(card, card.status, { kind: "opt", index: idx });
          },
        },
        h(`span.ask__mark${q.multiSelect ? ".ask__chk" : ""}`, { "aria-hidden": "true" }, checked && q.multiSelect ? icon("check") : null),
        h(
          "span.ask__otx",
          null,
          h("span.ask__ol", null, opt.label),
          opt.description ? h("span.ask__od", null, opt.description) : null,
        ),
      ) as HTMLButtonElement;
    });

    let customRow: HTMLElement | null = null;
    let customInput: HTMLInputElement | null = null;
    if (q.allowCustom) {
      customInput = h("input.input.input--sm", {
        type: "text",
        value: st.custom,
        placeholder: "Other: type custom answer…",
        "aria-label": "Custom answer",
        disabled: !card.actionable || undefined,
        oninput: (e: Event) => {
          st.custom = (e.target as HTMLInputElement).value;
          if (!q.multiSelect && st.custom.trim()) {
            st.selected.clear();
            for (const row of optRows) {
              row.classList.remove("ask__opt--on");
              row.setAttribute("aria-checked", "false");
            }
          }
          syncSubmit();
        },
        onkeydown: (e: KeyboardEvent) => {
          if (e.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (this.stepIdx < qs.length - 1) {
              this.stepIdx++;
              this.paintQuestion(card, card.status, { kind: "custom" });
            } else if (canSubmit()) {
              submit();
            }
          }
        },
      }) as HTMLInputElement;
      customRow = h("div.ask__custom", null, customInput);
    }

    const canSubmit = (): boolean =>
      card.actionable &&
      qs.every((item) => {
        if (!item.required) return true;
        const s = this.drafts.get(item.id);
        return !!s && (s.selected.size > 0 || s.custom.trim().length > 0);
      });

    const submit = () => {
      if (!canSubmit()) return;
      const answers: Record<string, string | readonly string[]> = {};
      for (const item of qs) {
        const s = this.drafts.get(item.id);
        if (!s) continue;
        const raw = [...s.selected];
        if (s.custom.trim()) raw.push(s.custom.trim());
        const vals = [...new Set(raw)];
        if (vals.length) {
          answers[item.id] = item.multiSelect ? vals : vals[0]!;
        }
      }
      this.onRespond(card.requestId, { answers });
    };

    const submitBtn = h(
      "button.btn.btn--sm.btn--solid",
      {
        type: "button",
        disabled: !canSubmit() || undefined,
        onclick: submit,
      },
      "Submit answer",
    ) as HTMLButtonElement;

    const syncSubmit = () => {
      submitBtn.disabled = !canSubmit();
    };

    const prevBtn =
      qs.length > 1
        ? (h(
            "button.btn.btn--sm.btn--quiet",
            {
              type: "button",
              disabled: this.stepIdx === 0 || undefined,
              onclick: () => {
                this.stepIdx--;
                this.paintQuestion(card, card.status, { kind: "prev" });
              },
            },
            "Prev",
          ) as HTMLButtonElement)
        : null;

    const nextBtn =
      qs.length > 1 && this.stepIdx < qs.length - 1
        ? (h(
            "button.btn.btn--sm",
            {
              type: "button",
              onclick: () => {
                this.stepIdx++;
                this.paintQuestion(card, card.status, { kind: "next" });
              },
            },
            "Next",
          ) as HTMLButtonElement)
        : null;

    const skipBtn = card.dismissable
      ? h(
          "button.btn.btn--sm.btn--quiet",
          {
            type: "button",
            disabled: !card.actionable || undefined,
            onclick: () => this.onRespond(card.requestId, { dismiss: true }),
          },
          "Skip",
        )
      : null;

    const notActionable = !card.actionable
      ? h("div.perm__na", null, card.notActionableReason || "Waiting — answer this question in T3 Code.")
      : null;

    setKids(
      this.el,
      h(
        "div.ask__head",
        null,
        icon("question"),
        h("span", null, q.header || "Agent asks"),
        qs.length > 1 ? h("span.ask__step", null, `${this.stepIdx + 1} of ${qs.length}`) : null,
      ),
      h("div.ask__q", null, q.question),
      h(
        "div.ask__opts",
        { role: q.multiSelect ? "group" : "radiogroup", "aria-label": q.question },
        optRows,
        customRow,
      ),
      notActionable,
      h(
        "div.ask__foot",
        null,
        prevBtn,
        nextBtn ?? submitBtn,
        h("span.ask__spacer"),
        nextBtn ? submitBtn : null,
        skipBtn,
      ),
    );

    if (focusTarget) {
      let toFocus: HTMLElement | null = null;
      if (focusTarget.kind === "opt") toFocus = optRows[focusTarget.index] ?? null;
      else if (focusTarget.kind === "custom") toFocus = customInput ?? optRows[0] ?? null;
      else if (focusTarget.kind === "prev") toFocus = prevBtn && !prevBtn.disabled ? prevBtn : (nextBtn ?? optRows[0] ?? submitBtn);
      else if (focusTarget.kind === "next") toFocus = nextBtn ?? (!submitBtn.disabled ? submitBtn : (optRows[0] ?? prevBtn));
      else if (focusTarget.kind === "submit") toFocus = !submitBtn.disabled ? submitBtn : (optRows[0] ?? null);
      toFocus?.focus?.();
    }

    if (prevStatus !== "pending") {
      this.onAnnounce?.(`Agent asks: ${q.question}`);
    }
  }
}
