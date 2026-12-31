// The transcript's DOM. `Feed.update(state)` walks the messages, and only a message whose object changed
// (applyEvent keeps untouched ones identical) is patched; inside it only the blocks that changed.
// A streamed token therefore costs one MdView.set on the last block, whatever the length of the chat.
import type { ChipSummary, ReadingHost } from "../types.ts";
import type {
  AgentMark,
  Anchor,
  Answer,
  AttachmentImage,
  MarkResult,
  NotebookNoteProposal,
  NotebookSendResult,
  OmittedAttachment,
  PaperHandle,
  ProviderChoice,
  RequestCard,
  RowKey,
  RowMeta,
} from "../t3/contracts.ts";
import type { AssistantMessage, Message, NoticeMessage, TranscriptState, UserMessage } from "./transcript.ts";
import { answerText, textsOf } from "./transcript.ts";
import { linkCallouts, takeCalloutsDirty } from "./callout.ts";
import { collectSources, parseZoteroUri } from "./markdown.ts";
import type { CitedSource } from "./markdown.ts";
import { dots, glint, permSeg, planSeg, stepsSeg, t3ReqSeg, textSeg, thoughtSeg, toSegs } from "./parts.ts";
import type { Ctx, MsgActions, SegView } from "./parts.ts";
import { CHIP_ICON, clear, clip, env, flashCheck, fmtTokens, h, icon, setKids } from "./dom.ts";
import { noteLine, trySave } from "./notes.ts";
import type { NoteState } from "./notes.ts";
import { Pacer, thinkOf } from "./think.ts";
import { START, intentUp, isUpKey, pinned, scrolled } from "./follow.ts";
import type { Follow } from "./follow.ts";
import type { Think } from "./think.ts";
import { t } from "../i18n.ts";
import type { Key } from "../i18n.ts";
import { formatDayLabel, renderAttributionMeta, renderDayDivider, renderHandoffDivider, renderPendingBar, requestCardSig } from "./t3-cards.ts";
import { renderFullThreadLink } from "./margin-lens.ts";
import { InlineMarksCard } from "./agent-marks.ts";
import type { MarkAction } from "./agent-marks.ts";
import { InlineNoteCard, proposalSig } from "./t3-notebook-ui.ts";
import { formatPageBadge, hasGenuinePdfRef, openLightbox, openReadOnlyModal } from "./t3-lightbox.ts";
import { inlineVisual, visualSeg } from "./t3-visual.ts";

export type { MsgActions };

/** Without T3: sent pictures saved by the host (ChipSummary.imageId), shown as lazy thumbnails in the bubble. */
export interface ReadingFeedHooks {
  exportFigure?: ReadingHost["exportFigure"];
  loadSentImage(imageId: string): Promise<AttachmentImage | null>;
  lightboxRoot?(): HTMLElement | null;
}

/** What a sent-picture thumbnail needs: T3's hooks, or the stock adapter over ReadingFeedHooks. */
type ThumbHooks = Pick<T3FeedHooks, "loadAttachment" | "lightboxRoot" | "sync" | "exportFigure">;

export interface T3FeedHooks {
  exportFigure?: ReadingHost["exportFigure"];
  loadVisual?: PaperHandle["loadVisual"];
  meta(id: string): RowMeta | undefined;
  request(requestId: string): RequestCard | undefined;
  omittedCount(handoffId: string): number;
  blockedReason(): string | undefined;
  respond(requestId: string, answer: Answer): void;
  reopenHandoff?(handoffId: string): void;
  retryDelivery(messageId: string): void;
  abandon(messageId: string): void;
  rewind?(messageId: string, mode: "edit" | "delete"): Promise<void>;
  hasDraft?(): boolean;
  openT3?(): void;
  // Quiet Reading Margin optional hooks
  omittedItems?(handoffId: string): readonly OmittedAttachment[];
  providers?(): readonly ProviderChoice[];
  sync?(): string;
  reattach?(ids: readonly string[]): void;
  dismissHandoff?(handoffId: string): void;
  anchorById?(id: string): Anchor | undefined;
  anchorByAnnotationKey?(key: string): Anchor | undefined;
  anchorByRef?(libraryID: number, attachmentKey: string, annotationKey: string): Anchor | undefined;
  modelName?(modelSlug: string | null | undefined): string | undefined;
  filterMark?(anchorId: string): void;
  marksForRow?(rowKey: RowKey): readonly AgentMark[];
  markAction?(action: MarkAction, ids: readonly string[]): Promise<MarkResult>;
  loadAttachment?(ref: {
    readonly messageId?: string;
    readonly slot?: number;
    readonly attachmentId?: string;
    readonly annotationKey?: string;
    readonly imageId?: string;
  }): Promise<AttachmentImage | null>;
  lightboxRoot?(): HTMLElement | null;
  lensMode?(): { active: boolean; totalTurns: number; onViewFullThread: () => void } | null;
  noteSent?(rowKey: RowKey, proposal: NotebookNoteProposal): NotebookSendResult | undefined;
  noteSending?(rowKey: RowKey, proposal: NotebookNoteProposal): boolean;
  openReviewCount?(): number;
  sendNoteToReview?(rowKey: RowKey, proposal: NotebookNoteProposal): Promise<NotebookSendResult>;
  copyNoteMarkdown?(proposal: NotebookNoteProposal): Promise<void>;
}

function decorateOrphanCites(container: HTMLElement, t3: T3FeedHooks | null): void {
  if (!t3?.anchorByRef && !t3?.anchorByAnnotationKey) return;
  const cites = container.querySelectorAll("button.cite");
  for (const cite of cites) {
    const el = cite as HTMLElement;
    const href = el.dataset.href || "";
    const parsed = parseZoteroUri(href);
    const anchor = parsed?.annotationKey
      ? t3.anchorByRef
        ? t3.anchorByRef(parsed.libraryID, parsed.itemKey, parsed.annotationKey)
        : t3.anchorByAnnotationKey?.(parsed.annotationKey)
      : undefined;
    const isOrphan = anchor?.state === "orphaned";
    const prev = el.dataset.orphanState;
    const next = isOrphan ? "1" : "0";
    if (prev === next) continue;
    el.dataset.orphanState = next;
    el.classList.toggle("cite--orphan", isOrphan);
    if (isOrphan) {
      if (el.dataset.origTitle === undefined) el.dataset.origTitle = el.title;
      el.title = "Mark not found in PDF — click to view preserved quote or re-link";
      const inner = el.querySelector(".cite__t");
      if (inner && !el.querySelector(".cite__unlink")) {
        inner.insertBefore(icon("unlink", "cite__unlink"), inner.firstChild);
      }
    } else {
      if (el.dataset.origTitle !== undefined) {
        el.title = el.dataset.origTitle;
        delete el.dataset.origTitle;
      }
      el.querySelector(".cite__unlink")?.remove();
    }
  }
}

interface PatchFlags { live: boolean; canRetry: boolean; showThinking: boolean; expandTools: boolean; showUsage: boolean }

// ───────────────────────────── the working line ─────────────────────────────

/** The one working line (the Feed has one): the dot matrix, whose pattern is `data-s`, and the glinting label
 * (styles-think.ts). It sits under the running answer, or under the last message while the agent starts. */
class WorkLine {
  readonly el: HTMLElement;
  private t = h("span.working__t.glint");
  constructor() { this.el = h("div.working", { role: "status" }, dots(), this.t); }
  show(t: Think): void { this.el.dataset.s = t.state; glint(this.t, t.label); }
}

const CLOCK = { now: () => Date.now(), set: (fn: () => void, ms: number) => env.win.setTimeout(fn, ms), clear: (t: unknown) => env.win.clearTimeout(t as number) };

// ───────────────────────────── assistant message ─────────────────────────────

const STOP_NOTE: Record<string, Key> = { cancelled: "stop.cancelled", max_tokens: "stop.maxTokens", refusal: "stop.refusal" };

class AssistantView {
  readonly el: HTMLElement;
  private metaSlot = h("div.msg__meta-slot", { hidden: true });
  private parts = h("div.parts");
  private foot = h("div.foot", { hidden: true });
  private marksCard: InlineMarksCard;
  private noteCard: InlineNoteCard;
  private segs: SegView[] = [];
  private sourcesOpen = false;
  private sourcesFor: AssistantMessage | null = null;
  private sources: CitedSource[] = [];
  private note: NoteState | null = null;
  private saving = false;
  private msg!: AssistantMessage;
  private lastMeta: RowMeta | undefined;
  private lastReqKey = "";
  private lastP4Key = "";
  private lastMetaSig = "";
  private lastT3Mode = false;
  private currentT3: T3FeedHooks | null = null;
  private flags: PatchFlags = { live: false, canRetry: false, showThinking: true, expandTools: false, showUsage: false };

  /** A thought is streaming and shown: its row carries the indicator (parts.ts thoughtSeg), so the working line hides. */
  get thinkingInRow(): boolean { return this.flags.live && this.flags.showThinking && this.msg.blocks.at(-1)?.type === "thought"; }

  private actions: MsgActions;
  private announce: (s: string) => void;

  constructor(actions: MsgActions, announce: (s: string) => void) {
    this.actions = actions;
    this.announce = announce;
    this.marksCard = new InlineMarksCard({
      onAction: (action, ids) =>
        this.currentT3?.markAction
          ? this.currentT3.markAction(action, ids)
          : Promise.resolve({ done: [], skipped: [] }),
      onJump: (ref) => this.actions.open(ref),
    });
    this.noteCard = new InlineNoteCard({
      onSendToReview: (p) => {
        const t3 = this.currentT3;
        const key = this.lastMeta?.key;
        if (!t3?.sendNoteToReview || !key) return Promise.reject(new Error("Vault is not configured"));
        return t3.sendNoteToReview(key, p);
      },
      onCopyMarkdown: (p) =>
        this.currentT3?.copyNoteMarkdown ? this.currentT3.copyNoteMarkdown(p) : Promise.reject(new Error("Unavailable")),
    });
    this.el = h("div.msg.msg--assistant", { role: "article" }, this.metaSlot, this.parts, this.foot, this.marksCard.el, this.noteCard.el);
  }

  dispose(): void {
    this.marksCard.dispose();
    this.noteCard.dispose();
  }

  patch(msg: AssistantMessage, flags: PatchFlags, t3: T3FeedHooks | null): void {
    this.currentT3 = t3;
    const isT3 = t3 !== null;
    const meta = t3?.meta(msg.id);
    const reqForBlock = t3
      ? (blockId: string) => {
          const rid = t3.meta(blockId)?.requestId ?? blockId;
          return rid ? t3.request(rid) : undefined;
        }
      : undefined;
    const reqKey = t3
      ? msg.blocks
          .filter((b) => b.type === "tool" || b.type === "permission")
          .map((b) => {
            const rid = t3.meta(b.id)?.requestId ?? b.id;
            const c = rid ? t3.request(rid) : undefined;
            return c ? requestCardSig(c) : "";
          })
          .join("|")
      : "";
    const resolvedAnchors: Anchor[] = [];
    if (meta && t3?.anchorById) {
      for (const aid of meta.anchorIds) {
        const a = t3.anchorById(aid);
        if (a) resolvedAnchors.push(a);
      }
    }
    const rowMarks = meta && t3?.marksForRow ? t3.marksForRow(meta.key) : [];
    const marksPendingStream = !!meta?.marksPendingStream;
    const noteProp = meta?.noteProposal;
    const noteSent = meta && noteProp && t3?.noteSent ? t3.noteSent(meta.key, noteProp) : undefined;
    const noteSending = !!(meta && noteProp && t3?.noteSending?.(meta.key, noteProp));
    const reviewOpen = t3?.openReviewCount?.() ?? 0;
    const p4Key = t3
      ? JSON.stringify([
          resolvedAnchors.map((a) => [a.id, a.label, a.color ?? "", a.state]),
          marksPendingStream,
          rowMarks.map((m) => [m.id, m.state, m.kind, m.quote ?? "", m.comment ?? "", m.reason ?? "", m.ref.pageLabel ?? "", m.ref.annotationKey ?? ""]),
          !!meta?.notePendingStream,
          noteProp ? proposalSig(noteProp) : "",
          noteSent?.id ?? "",
          noteSending,
          reviewOpen,
          !!t3.sendNoteToReview,
        ])
      : "";
    const sameMsg = this.msg === msg;
    const f = this.flags;
    const sameOpts = f.showThinking === flags.showThinking && f.expandTools === flags.expandTools && f.showUsage === flags.showUsage;
    const sameT3 = this.lastT3Mode === isT3 && this.lastMeta === meta && this.lastReqKey === reqKey && this.lastP4Key === p4Key;
    if (sameMsg && sameOpts && sameT3 && f.live === flags.live && f.canRetry === flags.canRetry) return;
    this.msg = msg;
    this.flags = flags;
    this.lastT3Mode = isT3;
    this.lastMeta = meta;
    this.lastReqKey = reqKey;
    this.lastP4Key = p4Key;
    this.el.dataset.state = msg.done ? msg.stop ?? "end_turn" : "running";
    if (meta) {
      this.el.dataset.rowKey = meta.key;
      const attr = meta.attribution;
      const curModelLabel = attr?.model && t3?.modelName ? t3.modelName(attr.model) : undefined;
      const metaSig = JSON.stringify([
        meta.key,
        meta.at,
        meta.origin,
        attr ? [attr.instanceId ?? "", attr.driver ?? "", attr.model ?? "", attr.effort ?? "", attr.basis] : null,
        curModelLabel ?? "",
        resolvedAnchors.map((a) => [a.id, a.label, a.color ?? "", a.state]),
      ]);
      if (metaSig !== this.lastMetaSig) {
        this.lastMetaSig = metaSig;
        const mEl = renderAttributionMeta(meta, {
          modelLabel: curModelLabel,
          anchors: resolvedAnchors,
          onJumpPdf: (ref) => this.actions.open(ref),
          onFilterMark: t3?.filterMark ? (id) => t3.filterMark?.(id) : undefined,
        });
        this.metaSlot.hidden = !mEl;
        setKids(this.metaSlot, mEl);
      }
      this.marksCard.update(rowMarks, marksPendingStream);
      this.noteCard.update({
        proposal: noteProp,
        pendingStream: !!meta.notePendingStream,
        sentResult: noteSent,
        sending: noteSending,
        openReviewCount: reviewOpen,
        canSend: !!t3?.sendNoteToReview,
      });
    } else {
      delete this.el.dataset.rowKey;
      if (this.lastMetaSig !== "") {
        this.lastMetaSig = "";
        this.metaSlot.hidden = true;
        setKids(this.metaSlot);
      }
      this.marksCard.update([], false);
      this.noteCard.update({});
    }
    const ctx: Ctx = { msg, live: flags.live && !msg.done, expandTools: flags.expandTools, actions: this.actions, announce: this.announce };
    if (!sameMsg || !sameOpts || !sameT3) {
      this.patchParts(msg, ctx, reqForBlock, t3);
      decorateOrphanCites(this.parts, t3);
    }
    this.paintFoot(msg, flags, isT3);
  }

  private patchParts(
    msg: AssistantMessage,
    ctx: Ctx,
    reqForBlock: ((blockId: string) => RequestCard | undefined) | undefined,
    t3: T3FeedHooks | null,
  ): void {
    const segs = toSegs(msg.blocks, this.flags.showThinking, reqForBlock, id => t3?.meta(id)?.visuals?.[0]);
    // Text rows may carry native image attachments. Render tools already have their own segment above.
    if (this.lastMeta?.messageId) for (const visual of this.lastMeta.visuals ?? []) segs.push({ kind: "visual", visual });
    segs.forEach((seg, i) => {
      let v = this.segs[i];
      if (v && v.kind !== seg.kind) { // a different kind at this position: replace it and everything after
        for (const old of this.segs.splice(i)) old.el.remove();
        v = undefined;
      }
      if (!v) {
        v = seg.kind === "text" ? textSeg(ctx, t3?.loadVisual
          ? (path, alt, svg) => inlineVisual(t3, { path }, alt || path.split("/").pop() || "Image", undefined, svg)
          : undefined)
          : seg.kind === "visual" ? visualSeg(t3!)
          : seg.kind === "thought" ? thoughtSeg()
          : seg.kind === "steps" ? stepsSeg()
          : seg.kind === "plan" ? planSeg()
          : seg.kind === "t3req" ? t3ReqSeg(seg.card, (rid, ans) => t3?.respond(rid, ans), ctx.announce, t3?.openT3 ? () => t3.openT3?.() : undefined)
          : permSeg();
        this.segs[i] = v;
        this.parts.appendChild(v.el);
      }
      v.update(seg, ctx);
    });
    for (const old of this.segs.splice(segs.length)) old.el.remove();
  }

  /** The Feed's working line goes under this answer, above its foot. */
  host(line: HTMLElement): void { if (line.parentNode !== this.el) this.el.insertBefore(line, this.foot); }

  private paintFoot(msg: AssistantMessage, f: PatchFlags, isT3 = this.lastT3Mode): void {
    if (!msg.done) { this.foot.hidden = true; return; }
    this.foot.hidden = false;
    if (this.sourcesFor !== msg) {
      this.sourcesFor = msg;
      this.sources = collectSources(textsOf(msg));
    }
    const text = answerText(msg);
    const copyBtn = h("button.iconbtn.iconbtn--sm", { type: "button", "aria-label": t("answer.copy"), title: t("common.copy"), disabled: text ? null : true }, icon("copy"));
    copyBtn.addEventListener("click", () => { this.actions.copy(text); flashCheck(copyBtn); });
    const noteBtn = h("button.iconbtn.iconbtn--sm", { type: "button", "aria-label": t("answer.saveNoteLabel"), title: t("answer.saveNote"), disabled: text && !this.saving ? null : true, onclick: () => void this.saveNote() }, icon("note"));
    // The last answer only: asking again is about what was just said.
    const explainBtn = f.canRetry && text
      ? h("button.iconbtn.iconbtn--sm", { type: "button", "aria-label": t("answer.explainLabel"), title: t("answer.explainTip"), onclick: () => this.actions.explain() }, icon("bulb"))
      : null;
    const retryBtn = f.canRetry
      ? h("button.iconbtn.iconbtn--sm", { type: "button", "aria-label": t("common.tryAgain"), title: t("common.tryAgain"), onclick: () => this.actions.retry(msg.id) }, icon("retry"))
      : null;
    const u = msg.usage;
    // Tokens and cost are off by default: a running price under every answer makes people hesitate to ask.
    const usage = f.showUsage && u && (u.inputTokens || u.outputTokens || u.costUsd)
      ? [u.inputTokens ? t("usage.in", { n: fmtTokens(u.inputTokens) }) : "", u.outputTokens ? t("usage.out", { n: fmtTokens(u.outputTokens) }) : "", u.costUsd ? `$${u.costUsd.toFixed(u.costUsd < 0.1 ? 3 : 2)}` : ""].filter(Boolean).join(" · ")
      : "";
    const n = this.sources.length;
    const srcBtn = n
      ? h("button.foot__src", { type: "button", "aria-expanded": String(this.sourcesOpen), onclick: () => { this.sourcesOpen = !this.sourcesOpen; this.paintFoot(msg, f, isT3); } },
        icon("chev", "foot__chev"), t("answer.sources", { n }))
      : null;
    const list = n && this.sourcesOpen
      ? h("ul.sources", null, this.sources.map((s) => h("li", null,
        h("button.source", { type: "button", onclick: () => this.actions.open(s.href), title: s.href.replace(/^zotero:\/\//, "") },
          icon("item"), h("span.source__t", null, s.label),
          s.pages.length ? h("span.source__p", null, t(s.pages.length === 1 ? "answer.page" : "answer.pages", { pages: s.pages.join(", ") })) : null))))
      : null;
    const stop = STOP_NOTE[msg.stop ?? "end_turn"];
    const stopEl = stop
      ? isT3 && msg.stop === "cancelled"
        ? h("div.stopnote.stopnote--quiet", null, "· Stopped before finishing")
        : h(`div.stopnote.stopnote--${msg.stop}`, null, icon(msg.stop === "cancelled" ? "stop" : "warn"), t(stop))
      : null;
    this.foot.className = `foot${this.sourcesOpen ? " foot--open" : ""}`;
    setKids(this.foot,
      stopEl,
      h("div.foot__row", null, srcBtn, h("span.foot__fill"), usage ? h("span.foot__usage", null, usage) : null, h("span.foot__acts", null, copyBtn, noteBtn, explainBtn, retryBtn)),
      this.note ? noteLine(this.note, (uri) => this.actions.open(uri)) : null,
      list);
  }

  private async saveNote(): Promise<void> {
    this.saving = true;
    this.paintFoot(this.msg, this.flags);
    this.note = await trySave(() => this.actions.saveAnswer(this.msg.id));
    this.saving = false;
    this.paintFoot(this.msg, this.flags);
    this.announce("ok" in this.note ? t("note.saved") : t("note.saveFailedShort"));
  }
}

// ───────────────────────────── user and notice ─────────────────────────────

type AttachmentCacheEntry = {
  state: "loading" | "ok" | "missing";
  src?: string;
  promise?: Promise<{ src: string | null; retryable: boolean }>;
  retryable?: boolean;
};

/** `quotes`: a quote with no annotation behind it opens its page with the text to flash. */
function chipRow(chips: ChipSummary[], actions: MsgActions, quotes = false): HTMLElement {
  return h("div.ubub__chips", null, chips.map((c) => {
    const isBareItem = c.kind === "item" && !c.ref.itemKey && !c.ref.attachmentKey;
    const disabled = c.kind === "image" || isBareItem;
    const ref = quotes && c.kind === "selection" && !c.ref.annotationKey && c.text ? { ...c.ref, quote: c.text } : c.ref;
    return h("button.chip.chip--sm", { type: "button", title: c.text ? `${c.label}: ${c.text.slice(0, 300)}` : c.label, ...(disabled ? { disabled: true } : { onclick: () => actions.open(ref) }) },
      h("span.chip__i", null, icon(CHIP_ICON[c.kind] ?? "item")), h("span.chip__t", null, c.label));
  }));
}

function attachmentCacheKey(
  meta: RowMeta | undefined,
  chip: ChipSummary,
  slot: number,
): string {
  return JSON.stringify([meta?.messageId ?? "", slot, chip.attachmentId ?? "", chip.ref.annotationKey ?? "", chip.imageId ?? ""]);
}

function renderUserThumb(
  chip: ChipSummary,
  slot: number,
  meta: RowMeta | undefined,
  t3: ThumbHooks,
  actions: MsgActions,
  cache: Map<string, AttachmentCacheEntry>,
  fallbackRoot: () => HTMLElement | null,
): HTMLElement {
  const label = chip.label || (chip.kind === "image" ? "Image" : "Figure");
  const pg = formatPageBadge(chip.ref);
  const frame = h("span.uthumb__frame");
  const baseTitle = pg ? `${label} (${pg})` : label;
  const btn = h(
    "button.uthumb",
    {
      type: "button",
      "aria-label": `Open ${label} preview`,
      title: baseTitle,
    },
    frame,
    h("span.uthumb__lbl", null, clip(label, 14)),
  ) as HTMLButtonElement;

  let loadedSrc: string | null = null;
  let inFlight = false;

  const paintState = (state: "loading" | "ok" | "missing", src?: string) => {
    loadedSrc = src ?? null;
    inFlight = state === "loading";
    btn.classList.toggle("uthumb--loading", state === "loading");
    btn.classList.toggle("uthumb--missing", state === "missing");
    if (state === "missing" && t3.loadAttachment) {
      btn.title = `${baseTitle} — unavailable, click to retry`;
      btn.setAttribute("aria-label", `Retry loading ${label}`);
    } else {
      btn.title = baseTitle;
      btn.setAttribute("aria-label", `Open ${label} preview`);
    }
    const pgBadge = pg ? h("span.thumb__pg", null, pg) : null;
    if (state === "ok" && src) {
      setKids(frame, h("img.uthumb__img", { src, alt: label }), pgBadge);
    } else if (state === "loading") {
      setKids(frame, h("span.uthumb__shimmer", { "aria-hidden": "true" }), pgBadge);
    } else {
      setKids(
        frame,
        h("span.uthumb__unavail", null, icon("area"), h("span", null, "Unavailable")),
        pgBadge,
      );
    }
  };

  const load = () => {
    if (!t3.loadAttachment || inFlight) return;
    const key = attachmentCacheKey(meta, chip, slot);
    paintState("loading");
    const req = {
      ...(meta?.messageId ? { messageId: meta.messageId } : {}),
      slot,
      ...(chip.attachmentId ? { attachmentId: chip.attachmentId } : {}),
      ...(chip.ref.annotationKey ? { annotationKey: chip.ref.annotationKey } : {}),
      ...(chip.imageId ? { imageId: chip.imageId } : {}),
    };
    const promise = t3
      .loadAttachment(req)
      .then((img) => ({
        src: img?.data ? `data:${img.mime};base64,${img.data}` : null,
        retryable: !img?.data && t3.sync?.() === "offline",
      }))
      .catch(() => ({ src: null, retryable: true }));
    const entry: AttachmentCacheEntry = { state: "loading", promise };
    cache.set(key, entry);
    void promise.then(({ src, retryable }) => {
      if (cache.get(key) !== entry) return;
      if (src) cache.set(key, { state: "ok", src });
      else if (retryable) cache.set(key, { state: "missing", retryable: true });
      else cache.set(key, { state: "missing", retryable: false });
      paintState(src ? "ok" : "missing", src ?? undefined);
    });
  };

  btn.addEventListener("click", () => {
    if (loadedSrc) {
      const root = t3.lightboxRoot?.() ?? fallbackRoot();
      if (!root) return;
      const ref = chip.kind !== "image" && hasGenuinePdfRef(chip.ref) ? chip.ref : undefined;
      openLightbox({
        root,
        src: loadedSrc,
        label,
        pageLabel: chip.ref.pageLabel,
        caption: chip.text,
        ref,
        exportFigure: t3.exportFigure,
        onOpen: (target) => actions.open(target),
        returnFocusTo: btn,
      });
      return;
    }
    if (t3.loadAttachment) load();
  });

  if (!t3.loadAttachment) {
    paintState("missing");
  } else {
    const key = attachmentCacheKey(meta, chip, slot);
    const cached = cache.get(key);
    if (cached?.state === "ok" && cached.src) {
      paintState("ok", cached.src);
    } else if (cached?.state === "missing") {
      paintState("missing");
    } else if (cached?.state === "loading" && cached.promise) {
      paintState("loading");
      void cached.promise.then(({ src }) => {
        if (!btn.isConnected && !btn.parentNode) return;
        paintState(src ? "ok" : "missing", src ?? undefined);
      });
    } else {
      load();
    }
  }

  return btn;
}

function renderUserQuoteCard(
  chip: ChipSummary,
  t3: T3FeedHooks,
  actions: MsgActions,
): HTMLElement {
  const anchor =
    chip.ref.annotationKey
      ? t3.anchorByRef && chip.ref.attachmentKey
        ? t3.anchorByRef(chip.ref.libraryID, chip.ref.attachmentKey, chip.ref.annotationKey)
        : t3.anchorByAnnotationKey?.(chip.ref.annotationKey)
      : undefined;
  const quoteText = chip.text || anchor?.quote || chip.label;
  const readerNote = anchor?.readerComment;
  const pg = formatPageBadge(chip.ref);
  const canGoSource = hasGenuinePdfRef(chip.ref);
  let expanded = false;

  const extra = h("div.uquote__extra", { hidden: true });
  const textEl = h("span.uquote__text", null, `“${quoteText}”`);
  const toggleBtn = h(
    "button.uquote__toggle",
    {
      type: "button",
      "aria-expanded": "false",
      title: expanded ? "Collapse quote" : "Expand quote",
    },
    h("span.uquote__body", null, textEl),
    pg ? h("span.uquote__pg", null, pg) : null,
  );
  const card = h("div.uquote", null, toggleBtn, extra);

  const paintExtra = () => {
    card.classList.toggle("uquote--open", expanded);
    toggleBtn.setAttribute("aria-expanded", String(expanded));
    toggleBtn.title = expanded ? "Collapse quote" : "Expand quote";
    extra.hidden = !expanded;
    if (!expanded) {
      setKids(extra);
      return;
    }
    const noteEl = readerNote
      ? h("div.uquote__note", null, h("span.uquote__note-lbl", null, "Note: "), readerNote)
      : null;
    const goBtn = canGoSource
      ? h(
          "button.lnk.uquote__go",
          {
            type: "button",
            onclick: (e: Event) => {
              e.stopPropagation();
              actions.open({
                ...chip.ref,
                ...(!chip.ref.annotationKey && chip.text ? { quote: chip.text } : {}),
              });
            },
          },
          icon("external"),
          pg ? `Go to source (${pg})` : "Go to source",
        )
      : null;
    const filterBtn =
      anchor && t3.filterMark
        ? h(
            "button.lnk.uquote__filter",
            {
              type: "button",
              onclick: (e: Event) => {
                e.stopPropagation();
                t3.filterMark?.(anchor.id);
              },
            },
            icon("link"),
            "Filter discussion",
          )
        : null;
    setKids(extra, noteEl, goBtn || filterBtn ? h("div.uquote__acts", null, goBtn, filterBtn) : null);
  };

  toggleBtn.addEventListener("click", () => {
    expanded = !expanded;
    paintExtra();
  });

  return card;
}

function userView(
  m: UserMessage,
  actions: MsgActions,
  t3: T3FeedHooks | null,
  cache: Map<string, AttachmentCacheEntry>,
  fallbackRoot: () => HTMLElement | null,
  reading: ReadingFeedHooks | null = null,
): HTMLElement {
  if (!t3) {
    // With reading hooks, pictures saved with the chat are thumbnails (lightbox, Go to source); everything else is a chip.
    const pics = reading ? m.chips.filter((c) => c.imageId) : [];
    const rest = m.chips.filter((c) => !pics.includes(c));
    const hooks: ThumbHooks = { loadAttachment: (q) => reading!.loadSentImage(q.imageId ?? ""), lightboxRoot: () => reading?.lightboxRoot?.() ?? null, exportFigure: reading?.exportFigure };
    const bubble = h("div.ubub", null,
      pics.length ? h("div.ubub__thumbs", null, pics.map((c, i) => renderUserThumb(c, c.slot ?? i, undefined, hooks, actions, cache, fallbackRoot))) : null,
      rest.length ? chipRow(rest, actions, !!reading) : null, h("p.ubub__text", null, m.text));
    return h("div.msg.msg--user", null, bubble);
  }
  const meta = t3.meta(m.id);
  // Skip redundant reader chips and hidden paper chips inside sent bubbles in T3 reading mode.
  const visibleChips = m.chips.filter((c) => c.kind !== "reader" && c.kind !== "paper");
  const picChips: { chip: ChipSummary; slot: number }[] = [];
  const quoteChips: ChipSummary[] = [];
  const otherChips: ChipSummary[] = [];
  let slotCounter = 0;
  for (const c of visibleChips) {
    if (c.kind === "area" || c.kind === "image") {
      const slot = c.slot ?? slotCounter;
      slotCounter++;
      picChips.push({ chip: c, slot });
    } else if (c.kind === "selection" || c.kind === "annotation") {
      quoteChips.push(c);
    } else {
      otherChips.push(c);
    }
  }

  const thumbsEl = picChips.length
    ? h("div.ubub__thumbs", null, picChips.map(({ chip, slot }) => renderUserThumb(chip, slot, meta, t3, actions, cache, fallbackRoot)))
    : null;
  const quotesEl = quoteChips.length
    ? h("div.ubub__quotes", null, quoteChips.map((chip) => renderUserQuoteCard(chip, t3, actions)))
    : null;
  const othersEl = otherChips.length ? chipRow(otherChips, actions) : null;

  const bubble = h("div.ubub", null, thumbsEl, quotesEl, othersEl, h("p.ubub__text", null, m.text));
  if (!meta) {
    return h("div.msg.msg--user", null, bubble);
  }
  const originEl =
    meta.origin === "elsewhere"
      ? h("span.origin-ic.ubub__origin", { role: "img", "aria-label": "via T3", title: "Sent from T3" }, icon("external"))
      : null;
  const sentCtxBtn = meta.sentContext
    ? h(
        "button.iconbtn.iconbtn--sm.ubub__ctx-btn",
        {
          type: "button",
          title: "View sent context",
          "aria-label": "View sent context",
          onclick: (e: Event) => {
            const root = t3.lightboxRoot?.() ?? fallbackRoot();
            if (!root) return;
            openReadOnlyModal({
              root,
              title: "Sent context",
              subtitle: "Context sent with this message",
              text: meta.sentContext ?? "",
              returnFocusTo: e.currentTarget as HTMLElement,
            });
          },
        },
        icon("more"),
      )
    : null;
  const rewindInfo = meta.rewind;
  const canRewind = !!rewindInfo && !!t3.rewind;
  let editBtn: HTMLButtonElement | null = null;
  let deleteBtn: HTMLButtonElement | null = null;
  let confirmEl: HTMLElement | null = null;
  let confirmMode: "edit" | "delete" | null = null;
  let busy = false;
  let wrapEl: HTMLElement | null = null;

  const closeConfirm = (restoreFocus = false) => {
    const prev = confirmMode;
    confirmMode = null;
    wrapEl?.classList.remove("msg--confirming");
    if (confirmEl) {
      confirmEl.hidden = true;
      setKids(confirmEl);
    }
    if (restoreFocus && prev) {
      (prev === "edit" ? editBtn : deleteBtn)?.focus?.();
    }
  };

  const renderConfirm = (mode: "edit" | "delete") => {
    if (!confirmEl || !rewindInfo || !t3.rewind) return;
    const later = rewindInfo.laterTurns;
    const laterText = later === 1 ? "turn" : "turns";
    const draftNote = mode === "edit" && t3.hasDraft?.() ? " Replaces your current draft." : "";
    const msg =
      mode === "edit"
        ? (later === 0
            ? "Edit this message? Removes its reply so you can resend."
            : `Edit this message? Removes its reply and ${later} later ${laterText}.`) + draftNote
        : later === 0
          ? "Delete this message and its reply?"
          : `Delete this message, its reply, and ${later} later ${laterText}?`;
    const confirmBtn = h(
      `button.btn.btn--sm${mode === "delete" ? ".btn--danger.ubub__confirm-del" : ""}`,
      {
        type: "button",
        onclick: () => {
          if (busy || !t3.rewind) return;
          busy = true;
          confirmBtn.disabled = true;
          cancelBtn.disabled = true;
          if (editBtn) editBtn.disabled = true;
          if (deleteBtn) deleteBtn.disabled = true;
          confirmBtn.textContent = "Rewinding…";
          void t3.rewind(m.id, mode).catch(() => {
            busy = false;
            if (editBtn) editBtn.disabled = false;
            if (deleteBtn) deleteBtn.disabled = false;
            closeConfirm(false);
          });
        },
      },
      mode === "edit" ? "Edit" : "Delete",
    ) as HTMLButtonElement;
    const cancelBtn = h(
      "button.btn.btn--sm.btn--quiet",
      { type: "button", onclick: () => { if (!busy) closeConfirm(true); } },
      "Cancel",
    ) as HTMLButtonElement;
    confirmEl.hidden = false;
    wrapEl?.classList.add("msg--confirming");
    setKids(
      confirmEl,
      h("span.ubub__confirm-tx", null, msg),
      h("div.ubub__confirm-acts", null, confirmBtn, cancelBtn),
    );
    cancelBtn.focus?.();
  };

  const toggleConfirm = (mode: "edit" | "delete") => {
    if (busy) return;
    if (confirmMode === mode) closeConfirm(false);
    else {
      confirmMode = mode;
      renderConfirm(mode);
    }
  };

  if (canRewind) {
    editBtn = h(
      "button.iconbtn.iconbtn--sm.ubub__act-btn.ubub__edit-btn",
      {
        type: "button",
        title: "Edit and resend",
        "aria-label": "Edit and resend",
        onclick: () => toggleConfirm("edit"),
      },
      icon("pencil"),
    ) as HTMLButtonElement;
    deleteBtn = h(
      "button.iconbtn.iconbtn--sm.ubub__act-btn.ubub__del-btn",
      {
        type: "button",
        title: "Delete from here",
        "aria-label": "Delete from here",
        onclick: () => toggleConfirm("delete"),
      },
      icon("trash"),
    ) as HTMLButtonElement;
    confirmEl = h("div.ubub__confirm", { hidden: true });
    confirmEl.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !busy && confirmMode) {
        e.preventDefault();
        e.stopPropagation();
        closeConfirm(true);
      }
    });
  }

  const actionsRow =
    originEl || editBtn || deleteBtn || sentCtxBtn
      ? h("div.ubub__meta", null, originEl, editBtn, deleteBtn, sentCtxBtn)
      : null;
  const pendingEl = renderPendingBar(meta, t3.blockedReason(), (id) => t3.retryDelivery(id), (id) => t3.abandon(id));
  wrapEl = h(
    `div.msg.msg--user.msg--user-wrap${meta.pending ? ".msg--pending" : ""}`,
    { dataset: { rowKey: meta.key } },
    actionsRow,
    bubble,
    confirmEl,
    pendingEl,
  );
  return wrapEl;
}

function noticeView(m: NoticeMessage, actions: MsgActions): HTMLElement {
  const bad = m.level !== "info";
  return h(`div.msg.notice.notice--${m.level}`, { role: m.level === "error" ? "alert" : "status" },
    h("span.notice__i", null, icon(m.level === "info" ? "info" : "warn")),
    h("div.notice__body", null,
      h("div.notice__msg", null, m.message),
      m.hint ? h("div.notice__hint", null, m.hint) : null,
      bad ? h("div.notice__acts", null, h("button.btn.btn--sm", { type: "button", onclick: () => actions.checkSetup() }, t("common.checkSetup"))) : null));
}

// ───────────────────────────── the feed ─────────────────────────────

export class Feed {
  readonly el: HTMLElement;
  private scroller: HTMLElement;
  private inner: HTMLElement;
  private line = new WorkLine();
  private pace = new Pacer((t) => this.line.show(t), CLOCK);
  private pending: string | null = null;
  private jump: HTMLElement;
  private live: HTMLElement;
  private views = new Map<string, { msg: Message; el: HTMLElement; asst?: AssistantView; t3Sig?: string }>();
  /** Whether new content scrolls the feed (follow.ts): only until the reader moves up. */
  private follow: Follow = START;
  private empty: HTMLElement | null = null;
  private topSlot: HTMLElement | null = null;
  private lensFootSlot: HTMLElement | null = null;
  private lensFootTurns: number | null = null;
  private onLensFootClick: (() => void) | null = null;
  private t3: T3FeedHooks | null = null;
  private reading: ReadingFeedHooks | null = null;
  private dividers = new Map<string, HTMLElement[]>();
  private dividerSigs = new Map<string, string>();
  private lastState: TranscriptState | null = null;
  private lastRetry = false;
  private lastLensActive = false;
  private lastOrderKey = "";
  private flashTimers = new WeakMap<HTMLElement, number>();
  private attachmentCache = new Map<string, AttachmentCacheEntry>();
  private lastOffline = false;
  private retryEpoch = 0;
  private opts = { showThinking: true, expandTools: false, showUsage: false };

  private actions: MsgActions;

  constructor(actions: MsgActions) {
    this.actions = actions;
    this.inner = h("div.feed__inner");
    this.scroller = h("div.feed", { tabindex: "0", role: "log", "aria-label": t("feed.label"), "aria-live": "off" }, this.inner);
    this.jump = h("button.jump", { type: "button", hidden: true, "aria-label": t("feed.jump"), title: t("feed.jumpTip"), onclick: () => this.toBottom(true) }, icon("down"));
    this.live = h("div.sr", { role: "status", "aria-live": "polite" });
    this.el = h("div.feedwrap", null, this.scroller, this.jump, this.live);
    this.scroller.addEventListener("scroll", () => this.take(scrolled(this.follow, this.scroller)));
    // The scroll event comes a frame late, and a token rendered in that gap would snap a reader back down. Intent to read
    // upward (wheel up, PageUp, Home, arrow up, a finger dragging down) lets go of the bottom at once; only coming back
    // down to the bottom (or the jump button) takes it again — never a band near the bottom, which trapped a trackpad.
    const letGo = () => this.take(intentUp(this.follow, this.scroller));
    this.scroller.addEventListener("wheel", (e) => { if (e.deltaY < 0) letGo(); }, { passive: true });
    this.scroller.addEventListener("keydown", (e) => { if (isUpKey(e)) letGo(); });
    let touchY: number | null = null;
    this.scroller.addEventListener("touchstart", (e) => { touchY = e.touches[0]?.clientY ?? null; }, { passive: true });
    this.scroller.addEventListener("touchmove", (e) => {
      const y = e.touches[0]?.clientY;
      if (y != null && touchY != null && y > touchY + 2) letGo();
      if (y != null) touchY = y;
    }, { passive: true });
    const RO = env.win.ResizeObserver;
    if (RO) {
      const ro = new RO(() => { if (this.follow.on) this.toBottom(false); });
      ro.observe(this.inner);
      ro.observe(this.scroller); // the feed itself shrinking (the composer grew)
    }
  }

  /** Optional T3 hooks for metadata, inline approvals/questions, dividers, and pending recovery. */
  setT3(hooks: T3FeedHooks | null): void {
    this.t3 = hooks;
  }

  /** Optional stock (non-T3) hooks: thumbnails of pictures sent in this chat. */
  setReading(hooks: ReadingFeedHooks | null): void {
    this.reading = hooks;
  }

  /** Optional slot at the top of the scrolling feed (e.g. "Load earlier messages"). */
  setTopSlot(node: HTMLElement | null): void {
    if (this.topSlot && this.topSlot !== node) this.topSlot.remove();
    this.topSlot = node;
    if (node && node.parentNode !== this.inner) {
      this.inner.insertBefore(node, this.inner.firstChild);
    }
  }

  /** Content shown when the transcript is empty (the empty state); removed as soon as a message exists. */
  setEmpty(node: HTMLElement | null): void {
    if (this.empty && this.empty !== node) this.empty.remove();
    this.empty = node;
    this.syncEmpty();
  }
  private syncEmpty(): void {
    const has = this.views.size > 0;
    if (this.empty) {
      if (!has && this.empty.parentNode !== this.inner) this.inner.insertBefore(this.empty, this.topSlot?.parentNode === this.inner ? this.topSlot.nextSibling : this.inner.firstChild);
      if (has && this.empty.parentNode === this.inner) this.empty.remove();
    }
    this.inner.classList.toggle("feed__inner--empty", !has && !!this.empty);
  }

  announce(s: string): void { this.live.textContent = s; }

  /** What the working line says before the turn runs ("Starting Claude Code", "Sending"); null: nothing is starting. */
  setPending(label: string | null): void {
    this.pending = label;
    this.syncLine();
    if (label !== null && this.follow.on) this.toBottom(false);
  }

  /** The one indicator: under the running answer (hidden while that answer's thought row carries it), else under the last
   * message while something starts, else nowhere (no timer, no animation). */
  private syncLine(): void {
    const el = this.line.el;
    const run = this.lastState?.running ? this.views.get(this.lastState.running) : undefined;
    if (run?.asst && run.msg.role === "assistant" && !run.msg.done) {
      const started = el.classList.contains("working--pending");
      run.asst.host(el);
      el.classList.remove("working--pending");
      el.hidden = run.asst.thinkingInRow;
      if (started) this.pace.jump(thinkOf(run.msg.blocks)); else this.pace.push(thinkOf(run.msg.blocks));
    } else if (this.pending !== null) {
      if (el.parentNode !== this.inner || el.nextSibling) this.inner.appendChild(el);
      el.classList.add("working--pending");
      el.hidden = false;
      this.pace.push({ state: "thinking", label: this.pending });
    } else {
      el.remove();
      this.pace.drop();
    }
  }

  toBottom(smooth: boolean): void {
    const s = this.scroller;
    const reduce = env.win.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (smooth && !reduce) s.scrollTo({ top: s.scrollHeight, behavior: "smooth" });
    else s.scrollTop = s.scrollHeight;
    this.take(pinned(s));
  }

  private take(f: Follow): void {
    this.follow = f;
    this.jump.hidden = f.on;
  }

  /** Scroll to and briefly flash the message matching `rowKey`, setting temporary programmatic focus. */
  flashRow(rowKey: string): boolean {
    let target: HTMLElement | null = null;
    for (const v of this.views.values()) {
      if (v.el.dataset.rowKey === rowKey) {
        target = v.el;
        break;
      }
    }
    if (!target) return false;
    target.scrollIntoView?.({ block: "nearest" });
    const prevTimer = this.flashTimers.get(target);
    if (prevTimer !== undefined) env.win.clearTimeout(prevTimer);
    target.classList.remove("cb--flash");
    void target.offsetWidth;
    target.classList.add("cb--flash");
    if (target.dataset.tempTabindex !== "1" && target.getAttribute("tabindex") === null) {
      target.dataset.tempTabindex = "1";
      target.setAttribute("tabindex", "-1");
    }
    target.focus?.();
    const tid = env.win.setTimeout(() => {
      target!.classList.remove("cb--flash");
      if (target!.dataset.tempTabindex === "1") {
        target!.removeAttribute("tabindex");
        delete target!.dataset.tempTabindex;
      }
      this.flashTimers.delete(target!);
    }, 1800);
    this.flashTimers.set(target, tid);
    return true;
  }

  /** Re-render after the state changed. `canRetry`: the last answer may offer "Try again". */
  update(state: TranscriptState, canRetry: boolean): void {
    this.lastState = state;
    this.lastRetry = canRetry;
    const isOffline = this.t3?.sync?.() === "offline";
    if (this.lastOffline && !isOffline) {
      let cleared = false;
      for (const [k, entry] of this.attachmentCache) {
        if (entry.state === "missing" && entry.retryable) {
          this.attachmentCache.delete(k);
          cleared = true;
        }
      }
      if (cleared) this.retryEpoch++;
    }
    this.lastOffline = isOffline;
    const lens = this.t3?.lensMode?.() ?? null;
    const lensActive = !!lens?.active;
    this.el.dataset.lens = lensActive ? "mark" : "paper";

    const msgs = state.messages;
    const orderKey = lensActive ? msgs.map((m) => m.id).join("|") : "";
    const firstExistingId = this.views.keys().next().value as string | undefined;
    const prependIndex = !lensActive && firstExistingId ? msgs.findIndex((m) => m.id === firstExistingId) : -1;
    const isPrepend = !lensActive && this.views.size > 0 && prependIndex > 0 && msgs.length > this.views.size;

    // A different conversation or filter toggle: rebuild cleanly.
    if (
      this.views.size &&
      (lensActive !== this.lastLensActive ||
        (lensActive && orderKey !== this.lastOrderKey) ||
        (!isPrepend && (msgs[0]?.id !== firstExistingId || msgs.length < this.views.size)))
    ) {
      this.reset();
    }
    this.lastLensActive = lensActive;
    this.lastOrderKey = orderKey;

    const prevHeight = isPrepend ? this.scroller.scrollHeight : 0;
    const prevTop = isPrepend ? this.scroller.scrollTop : 0;
    const anchorEl = isPrepend && firstExistingId ? this.views.get(firstExistingId)?.el ?? null : null;
    const anchorFirstDiv = isPrepend && firstExistingId ? this.dividers.get(firstExistingId)?.[0] ?? anchorEl : null;

    const lastAsst = msgs.findLastIndex((m) => m.role === "assistant");
    let prevIso: string | undefined;

    msgs.forEach((m, i) => {
      const meta = this.t3?.meta(m.id);
      const blocked = this.t3?.blockedReason();
      const userSig = m.role === "user" && this.t3
        ? JSON.stringify([
            m.text,
            m.chips.map((c) => [c.id, c.label, c.kind, c.text ?? "", c.attachmentId ?? "", c.slot ?? ""]),
            meta?.origin ?? "",
            meta?.pending ?? "",
            meta?.messageId ?? "",
            meta?.at ?? "",
            meta?.sentContext ?? "",
            meta?.pending ? (blocked ?? "") : "",
            meta?.rewind ? meta.rewind.laterTurns : -1,
            !!this.t3.rewind,
            this.retryEpoch,
          ])
        : "";
      const isHandoffNotice = m.role === "notice" && !!meta?.handoffId;
      const omitted = meta?.handoffId && this.t3 ? this.t3.omittedCount(meta.handoffId) : 0;
      const omittedItems = meta?.handoffId && this.t3?.omittedItems ? this.t3.omittedItems(meta.handoffId) : undefined;
      const omittedSig = omittedItems ? omittedItems.map((o) => [o.id, o.state, o.label, o.pageLabel ?? ""]) : omitted;
      const noticeSig = m.role === "notice"
        ? JSON.stringify([
            m.level,
            m.message,
            m.hint ?? "",
            meta?.handoffId ?? "",
            omittedSig,
            meta?.attribution?.driver ?? "",
            meta?.attribution?.model ?? "",
            meta?.attribution?.effort ?? "",
          ])
        : "";
      const entrySig = m.role === "user" ? userSig : noticeSig;

      let v = this.views.get(m.id);
      if (!v) {
        v = this.create(m, meta, omitted);
        v.t3Sig = entrySig;
        this.views.set(m.id, v);
        const before =
          isPrepend && i < prependIndex
            ? anchorFirstDiv
            : this.line.el.parentNode === this.inner
              ? this.line.el
              : this.lensFootSlot?.parentNode === this.inner
                ? this.lensFootSlot
                : null;
        this.inner.insertBefore(v.el, before);
      }
      if (v.asst && m.role === "assistant") {
        v.asst.patch(m, { live: state.running === m.id, canRetry: canRetry && i === lastAsst && m.done, ...this.opts }, this.t3);
      } else if (m.role === "notice" || (m.role === "user" && this.t3) ? v.t3Sig !== entrySig : (v.msg !== m || v.t3Sig !== entrySig)) {
        const fresh = this.create(m, meta, omitted).el;
        v.el.replaceWith(fresh);
        v.el = fresh;
        v.t3Sig = entrySig;
      }
      v.msg = m;

      // T3 session date & inline handoff dividers directly above the message element.
      if (this.t3) {
        const dayLabel = formatDayLabel(prevIso, meta?.at);
        const showHandoffDiv = !!meta?.handoffId && !isHandoffNotice;
        const divSig = JSON.stringify([
          dayLabel ?? "",
          showHandoffDiv ? meta!.handoffId! : "",
          showHandoffDiv ? omittedSig : 0,
          showHandoffDiv ? (meta?.attribution?.driver ?? "") : "",
          showHandoffDiv ? (meta?.attribution?.model ?? "") : "",
          showHandoffDiv ? (meta?.attribution?.effort ?? "") : "",
        ]);
        const prevDivSig = this.dividerSigs.get(m.id);
        if (prevDivSig !== divSig) {
          for (const oldDiv of this.dividers.get(m.id) ?? []) oldDiv.remove();
          const nextDivs: HTMLElement[] = [];
          if (dayLabel) nextDivs.push(renderDayDivider(dayLabel));
          if (showHandoffDiv && meta) {
            nextDivs.push(
              renderHandoffDivider(meta, omitted, this.t3.reopenHandoff ? (hid) => this.t3?.reopenHandoff?.(hid) : undefined, {
                omittedItems,
                providers: this.t3.providers?.(),
                onReattach: this.t3.reattach ? (ids) => this.t3?.reattach?.(ids) : undefined,
                onDismissHandoff: this.t3.dismissHandoff ? (hid) => this.t3?.dismissHandoff?.(hid) : undefined,
              }),
            );
          }
          for (const d of nextDivs) this.inner.insertBefore(d, v.el);
          this.dividers.set(m.id, nextDivs);
          this.dividerSigs.set(m.id, divSig);
        }
        if (meta?.at) prevIso = meta.at;
      }
    });
    if (isPrepend) {
      const reordered = new Map<string, { msg: Message; el: HTMLElement; asst?: AssistantView; t3Sig?: string }>();
      for (const m of msgs) {
        const entry = this.views.get(m.id);
        if (entry) reordered.set(m.id, entry);
      }
      this.views = reordered;
    }

    // Bottom link when filtering to a highlight discussion.
    if (lensActive && lens) {
      this.onLensFootClick = lens.onViewFullThread;
      if (!this.lensFootSlot) {
        this.lensFootSlot = renderFullThreadLink(lens.totalTurns, () => this.onLensFootClick?.());
        this.inner.appendChild(this.lensFootSlot);
        this.lensFootTurns = lens.totalTurns;
      } else {
        if (this.lensFootSlot.parentNode !== this.inner || this.lensFootSlot.nextSibling) {
          this.inner.appendChild(this.lensFootSlot);
        }
        if (this.lensFootTurns !== lens.totalTurns) {
          this.lensFootTurns = lens.totalTurns;
          const btn = this.lensFootSlot.querySelector(".mark-lens-foot__btn");
          if (btn) {
            btn.textContent = `Show all messages (${lens.totalTurns} ${lens.totalTurns === 1 ? "turn" : "turns"})`;
          }
        }
      }
    } else if (this.lensFootSlot) {
      this.lensFootSlot.remove();
      this.lensFootSlot = null;
      this.lensFootTurns = null;
      this.onLensFootClick = null;
    }

    this.syncLine();
    this.syncEmpty();
    if (takeCalloutsDirty()) linkCallouts(this.inner);
    if (isPrepend) {
      const delta = this.scroller.scrollHeight - prevHeight;
      this.scroller.scrollTop = prevTop + Math.max(0, delta);
      this.take({ on: false, top: this.scroller.scrollTop, height: this.scroller.scrollHeight });
    } else if (this.follow.on) {
      this.toBottom(false);
    }
  }

  private create(m: Message, meta?: RowMeta, omitted = 0): { msg: Message; el: HTMLElement; asst?: AssistantView; t3Sig?: string } {
    if (m.role === "assistant") {
      const asst = new AssistantView(this.actions, (s) => this.announce(s));
      return { msg: m, el: asst.el, asst };
    }
    if (m.role === "notice" && meta?.handoffId && this.t3) {
      const omittedItems = this.t3.omittedItems ? this.t3.omittedItems(meta.handoffId) : undefined;
      return {
        msg: m,
        el: renderHandoffDivider(meta, omitted, this.t3.reopenHandoff ? (hid) => this.t3?.reopenHandoff?.(hid) : undefined, {
          omittedItems,
          providers: this.t3.providers?.(),
          onReattach: this.t3.reattach ? (ids) => this.t3?.reattach?.(ids) : undefined,
          onDismissHandoff: this.t3.dismissHandoff ? (hid) => this.t3?.dismissHandoff?.(hid) : undefined,
          fallbackLabel: m.message,
        }),
      };
    }
    const fallbackRoot = () => (this.el.closest(".zmc") as HTMLElement | null) ?? this.el;
    return { msg: m, el: m.role === "user" ? userView(m, this.actions, this.t3, this.attachmentCache, fallbackRoot, this.reading) : noticeView(m, this.actions) };
  }

  private reset(): void {
    for (const v of this.views.values()) v.asst?.dispose();
    this.views.clear();
    this.dividers.clear();
    this.dividerSigs.clear();
    this.lensFootSlot?.remove();
    this.lensFootSlot = null;
    this.lensFootTurns = null;
    this.onLensFootClick = null;
    for (const k of [...this.inner.children]) if (k !== this.empty && k !== this.topSlot) k.remove();
    this.line.el.remove();
    this.pace.drop();
    this.follow = START;
  }

  /** The chat settings that change how messages look; applied to what is already shown too. */
  setOptions(o: { showThinking: boolean; expandTools: boolean; showUsage: boolean }): void {
    if (o.showThinking === this.opts.showThinking && o.expandTools === this.opts.expandTools && o.showUsage === this.opts.showUsage) return;
    this.opts = o;
    if (this.lastState) this.update(this.lastState, this.lastRetry);
  }

  clear(): void { this.reset(); this.attachmentCache.clear(); this.lastOffline = false; this.retryEpoch = 0; clear(this.live); this.syncEmpty(); }
}
