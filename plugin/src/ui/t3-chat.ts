// Quiet Reading Margin T3 panel controller.
// Binds strictly to ReadingPort / PaperHandle / ReadingView from plugin/src/t3/contracts.ts.
// Which panel shows, this one or the stock ACP one (index.ts), is decided in shell.ts.
import type { ContextChip, MountPanel, PanelHost, ZoteroRef } from "../types.ts";
import type {
  Anchor,
  Answer,
  BackgroundRow,
  Intent,
  MarkResult,
  NotebookMatch,
  NotebookNoteProposal,
  NotebookSendResult,
  PaperHandle,
  PaperKey,
  ReadingPort,
  ReadingView,
  RowKey,
  Target,
} from "../t3/contracts.ts";
import { copyText, env, h, icon, initEnv, setKids } from "./dom.ts";
import { imageChips, imageFiles } from "./images.ts";
import { Feed } from "./messages.ts";
import type { T3FeedHooks } from "./messages.ts";
import { replay, answerText, promptFor } from "./transcript.ts";
import { parseZoteroUri } from "./markdown.ts";
import { answerNote } from "./notes.ts";
import { Look } from "./appearance.ts";
import { STYLES } from "./styles.ts";
import { resolveLanguage, setLanguage } from "../i18n.ts";
import { requestCardSig } from "./t3-cards.ts";
import { BackgroundRail, ConnBanner, HeaderChrome, readingEmptyState } from "./t3-chrome.ts";
import { T3ContextStrip } from "./t3-context.ts";
import { FIGURE_DRAG_MIME, T3FiguresPopover } from "./t3-figures-ui.ts";
import { closeModals, openLightbox, openReadOnlyModal } from "./t3-lightbox.ts";
import type { NormRect } from "./t3-lightbox.ts";
import { T3Picker } from "./t3-picker.ts";
import { MODES } from "./settings-t3.ts";
import {
  FilterBar,
  computeAnchorStats,
  selectedAnnotationKeyFromChips,
} from "./margin-lens.ts";
import { AgentMarksPopover } from "./agent-marks.ts";
import type { MarkAction } from "./agent-marks.ts";
import { NotebookEchoBar, proposalSig } from "./t3-notebook-ui.ts";

/** A figure dragged from the Figures popover or a PDF page handle (the FIGURE_DRAG_MIME JSON), validated; null when malformed. */
export function parseFigureDrag(raw: string): {
  pageIndex: number;
  pageLabel: string;
  label: string;
  caption?: string;
  rect: readonly [number, number, number, number];
} | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const o = parsed as Record<string, unknown>;
  if (typeof o.pageIndex !== "number" || !Number.isInteger(o.pageIndex) || o.pageIndex < 0) return null;
  if (typeof o.pageLabel !== "string" || !o.pageLabel) return null;
  if (typeof o.label !== "string" || !o.label) return null;
  if (o.caption !== undefined && typeof o.caption !== "string") return null;
  if (
    !Array.isArray(o.rect) ||
    o.rect.length !== 4 ||
    !o.rect.every((n) => typeof n === "number" && Number.isFinite(n))
  ) {
    return null;
  }
  const rect = o.rect as [number, number, number, number];
  return {
    pageIndex: o.pageIndex,
    pageLabel: o.pageLabel,
    label: o.label,
    ...(o.caption !== undefined ? { caption: o.caption } : {}),
    rect,
  };
}

/** The open reader's page among the live chips (the reader chip, else any chip on a page), for the Figures popover. */
export function readerPageOf(live: readonly ContextChip[]): { pageIndex?: number; pageLabel?: string; ref?: ContextChip["ref"] } | null {
  const reader = live.find((c) => c.kind === "reader") ?? live.find((c) => c.ref.pageIndex !== undefined);
  if (!reader) return null;
  return {
    ...(reader.ref.pageIndex !== undefined ? { pageIndex: reader.ref.pageIndex } : {}),
    ...(reader.ref.pageLabel ? { pageLabel: reader.ref.pageLabel } : {}),
    ref: reader.ref,
  };
}

/**
 * Run `fn` with `env` set to the window a panel was mounted in. `env` follows the last panel mounted in any window, and
 * the parts of a panel add and remove their document listeners through it: without this, disposing the panel of one
 * window would look for them in another's document.
 */
export function inWindow(doc: Document, win: typeof env.win, fn: () => void): void {
  const before = { ...env };
  Object.assign(env, { doc, win });
  try { fn(); } finally { Object.assign(env, before); }
}

export interface ReadingOptions {
  /** Opens the settings (shell.ts). Absent where there is nowhere to go: a locked build, or a bare mount. */
  onSettings?: (() => void) | undefined;
}

/** `refresh`: settings were saved in this window (the host reports only what is saved elsewhere). */
export function mountReading(root: ShadowRoot, host: PanelHost, port: ReadingPort, opts: ReadingOptions = {}): ReturnType<MountPanel> & { refresh(): void } {
  initEnv(root);
  const { doc, win } = env;
  setLanguage(resolveLanguage(host.getSettings().uiLanguage, host.locale()));
  let handle: PaperHandle | undefined;
  let view: ReadingView | undefined;
  let unwatch: (() => void) | undefined;
  let bgRows: readonly BackgroundRow[] = [];
  let generation = 0;
  let identity = "";
  let removedChipIds = new Set<string>();
  let localAttachedChips = new Map<string, ContextChip>();
  let liveFigureChip: { paperKey: PaperKey; chip: ContextChip } | null = null;
  let figDragHover = false;
  let chipCropRects = new Map<string, NormRect>();
  let lastViewKey = "";
  let lastEventsRef: ReadingView["events"] | undefined;
  let transcript = replay([]);
  let filterAnchorId: string | null = null;
  let pendingReveal: { paperKey: string; anchorId: string } | null = null;
  let pendingAttachFigure: { paperKey: string; chip: ContextChip } | null = null;
  let pendingFocusFilter = false;
  let notebookMatches: readonly NotebookMatch[] = [];
  let openReviewCount = 0;
  let reviewCountEpoch = 0;
  const noteKey = (rowKey: RowKey, proposal: NotebookNoteProposal) => `${rowKey}\0${proposalSig(proposal)}`;
  const sentNotes = new Map<string, NotebookSendResult>();
  const sendingNotes = new Set<string>();
  let lastNoteRef: ZoteroRef | null = null;

  const alertEl = h("div.inlineerr", { role: "alert", hidden: true });
  const showError = (msg: string) => {
    if (!msg) {
      alertEl.hidden = true;
      setKids(alertEl);
      return;
    }
    alertEl.hidden = false;
    setKids(
      alertEl,
      icon("warn"),
      h("div.inlineerr__tx", null, h("div.inlineerr__d", null, msg)),
      h(
        "button.iconbtn.iconbtn--sm",
        { type: "button", "aria-label": "Dismiss error", onclick: () => showError("") },
        icon("close"),
      ),
    );
  };

  function act(fn: (paper: PaperHandle) => Promise<unknown>) {
    const paper = handle;
    if (!paper) return;
    showError("");
    void fn(paper).catch((e) => {
      if (handle === paper) showError(e?.message || "Could not reach T3");
    });
  }

  function saveDraft(text: string, chips: readonly ContextChip[]) {
    const paper = handle;
    const v = view;
    if (!paper || !v) return;
    // Only what the user attached is saved with the draft. What Auto adds from the reader (a live selection, highlight,
    // area or figure) is shown while it is live, but never written: turning Auto off must leave nothing of it behind.
    const explicit = new Set<string>([...v.draft.chips.map((c) => c.id), ...localAttachedChips.keys()]);
    const live = new Set<string>(host.currentContext().filter((c) => AUTO_ATTACH_KINDS.has(c.kind)).map((c) => c.id));
    if (liveFigureChip) live.add(liveFigureChip.chip.id);
    const persisted = chips.filter((c) => explicit.has(c.id) || !live.has(c.id));
    try {
      paper.draft({ revision: v.draft.revision + 1, text, chips: persisted });
    } catch (e) {
      showError(e instanceof Error ? e.message : "Could not save draft");
    }
  }

  const AUTO_ATTACH_KINDS = new Set<ContextChip["kind"]>(["selection", "annotation", "area"]);

  function isAutoAttach(): boolean {
    const s = host.getSettings();
    return !!(s.autoAttach ?? s.t3AutoAttach);
  }

  function effectiveChips(): ContextChip[] {
    const autoOn = isAutoAttach();
    const live = host.currentContext().filter((c) => autoOn || !AUTO_ATTACH_KINDS.has(c.kind));
    const liveFig = autoOn && liveFigureChip && liveFigureChip.paperKey === view?.paperKey ? [liveFigureChip.chip] : [];
    const draftChips = view?.draft.chips ?? [];
    const seen = new Set<string>();
    const out: ContextChip[] = [];
    for (const c of [...live, ...liveFig, ...draftChips, ...localAttachedChips.values()]) {
      if (seen.has(c.id) || removedChipIds.has(c.id)) continue;
      seen.add(c.id);
      out.push(localAttachedChips.get(c.id) ?? c);
    }
    return out;
  }

  function attachChips(chips: readonly ContextChip[]): void {
    if (!chips.length) return;
    for (const chip of chips) {
      removedChipIds.delete(chip.id);
      localAttachedChips.set(chip.id, chip);
      if (chip.ref.rect && chip.ref.rect.length === 4) {
        chipCropRects.set(chip.id, [chip.ref.rect[0], chip.ref.rect[1], chip.ref.rect[2], chip.ref.rect[3]]);
      }
    }
    const next = effectiveChips();
    contextStrip.update(next, view?.paperKey, writtenMarkKeys());
    saveDraft(input.value, next);
    input.focus?.();
  }

  function attachChip(chip: ContextChip, replaceId?: string): void {
    if (replaceId && replaceId !== chip.id) {
      removedChipIds.add(replaceId);
      localAttachedChips.delete(replaceId);
    }
    attachChips([chip]);
  }

  function shortHash(text: string): string {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36).slice(0, 6);
  }

  async function handleDrop(data: DataTransfer): Promise<void> {
    const paper = handle;
    const gen = generation;
    const rawFig = data.getData?.(FIGURE_DRAG_MIME) ?? "";
    const plainText = (data.getData?.("text/plain") ?? "").trim();
    const isFigureSentinel = plainText === "zotero-figure-drag";
    let figPayload = parseFigureDrag(rawFig);
    let consumedFigureMismatch = false;
    if (!rawFig || isFigureSentinel) {
      const dragged = port.consumeDraggedFigure?.() ?? null;
      if (dragged && !figPayload) {
        if (dragged.paperKey === view?.paperKey) {
          figPayload = {
            pageIndex: dragged.pageIndex,
            pageLabel: dragged.pageLabel,
            label: dragged.label,
            ...(dragged.caption ? { caption: dragged.caption } : {}),
            rect: dragged.rect,
          };
        } else {
          consumedFigureMismatch = true;
        }
      }
    }
    const files = imageFiles(data);
    const added: ContextChip[] = [];

    // 1. Custom figure card drag from Figures popover or PDF page figure handle
    if (figPayload && paper?.renderFigure) {
      try {
        const chip = await paper.renderFigure(figPayload);
        if (handle === paper && generation === gen) {
          chipCropRects.set(chip.id, [
            figPayload.rect[0],
            figPayload.rect[1],
            figPayload.rect[2],
            figPayload.rect[3],
          ]);
          added.push(chip);
        }
      } catch (e) {
        if (handle === paper && generation === gen) {
          showError(e instanceof Error ? e.message : "Could not attach figure");
        }
      }
    }

    // 2. Host-level drop (PDF selections, highlights, area crops, sidebar annotations, library items)
    if (!(figPayload && added.length) && !isFigureSentinel && typeof host.dropChips === "function") {
      try {
        const hostChips = await host.dropChips(data);
        if (handle === paper && generation === gen && hostChips.length) {
          added.push(...hostChips);
        }
      } catch (e) {
        if (handle === paper && generation === gen) {
          showError(e instanceof Error ? e.message : "Could not attach dropped item");
        }
      }
    }

    // 3. Dropped image files
    if (files.length) {
      const imgs = await imageChips(files);
      if (handle === paper && generation === gen && imgs.length) {
        added.push(...imgs);
      }
    }

    // 4. Plain-text fallback -> quote chip (instead of dumping raw text into textarea)
    if (!added.length && !figPayload && !consumedFigureMismatch && plainText && !isFigureSentinel) {
      const cur = currentReaderPage();
      const ref = cur?.ref ? { ...cur.ref } : { libraryID: 0 };
      const pageSuffix = cur?.pageLabel ? ` · p.${cur.pageLabel}` : "";
      added.push({
        id: `drop:sel:${Date.now()}:${shortHash(plainText)}`,
        kind: "selection",
        label: `Quote${pageSuffix}`,
        text: plainText,
        auto: false,
        pinned: true,
        ref,
      });
    }

    // 5. Batch attach all dropped chips (single draft save)
    if (handle === paper && generation === gen && added.length) {
      attachChips(added);
    }
  }

  function matchAnchorByRef(
    anchors: readonly Anchor[],
    libraryID: number,
    attachmentKey: string,
    annotationKey: string,
  ): Anchor | undefined {
    const att = attachmentKey.toUpperCase();
    return anchors.find(
      (a) =>
        a.ref.libraryID === libraryID &&
        (a.ref.attachmentKey ?? "").toUpperCase() === att &&
        a.ref.annotationKey === annotationKey,
    );
  }

  function writtenMarkKeys(v: ReadingView | undefined = view): Set<string> {
    const out = new Set<string>();
    if (!v) return out;
    for (const m of v.marks) {
      if (m.state === "written" && m.ref.annotationKey) out.add(m.ref.annotationKey);
    }
    return out;
  }

  function filteredAnchor(v: ReadingView | undefined = view): Anchor | null {
    if (!v || !filterAnchorId) return null;
    return v.anchors.find((a) => a.id === filterAnchorId) ?? null;
  }

  function setFilter(anchorId: string | null, focusBar = false): void {
    const v = view;
    if (!v) return;
    if (anchorId) {
      if (!v.anchors.some((a) => a.id === anchorId)) return;
      filterAnchorId = anchorId;
      pendingFocusFilter = focusBar;
      const anc = v.anchors.find((a) => a.id === anchorId);
      feed.announce(anc ? `Filtering discussion for ${anc.label}` : "Filtering discussion");
    } else {
      filterAnchorId = null;
      pendingFocusFilter = false;
      feed.announce("Showing all messages");
    }
    paint(v, true);
    if (focusBar && filterAnchorId) {
      filterBar.focus();
      pendingFocusFilter = false;
    }
  }

  function buildIntent(target: Target): Intent {
    const v = view!;
    const active = filteredAnchor(v);
    return {
      draftRevision: v.draft.revision,
      text: input.value,
      chips: effectiveChips(),
      ...(active ? { replyTo: active.id } : {}),
      target,
    };
  }

  function runMarkAction(action: MarkAction, ids: readonly string[]): Promise<MarkResult> {
    const paper = handle;
    if (!paper) return Promise.resolve({ done: [], skipped: [] });
    showError("");
    return paper.marks(action, ids).catch((e) => {
      if (handle === paper) showError(e?.message || "Could not update agent marks");
      throw e;
    });
  }

  function inspectOutgoing(anchorEl: HTMLElement): void {
    const paper = handle;
    const v = view;
    if (!paper || !v) return;
    const target = v.selected;
    if (!target) {
      openReadOnlyModal({
        root: app,
        title: "Exact outgoing message",
        subtitle: "Select a model before inspecting the outgoing payload.",
        text: "",
        emptyText: "No model selected.",
        returnFocusTo: anchorEl,
      });
      return;
    }
    const modal = openReadOnlyModal({
      root: app,
      title: "Exact outgoing message",
      subtitle: "Read-only preview of what will be sent to T3",
      text: "",
      loading: true,
      emptyText: "(empty message)",
      returnFocusTo: anchorEl,
    });
    void paper.compose(buildIntent(target)).then(
      (res) => modal.setContent({ text: res.text, loading: false }),
      (e) => modal.setContent({ error: `Could not compose: ${e instanceof Error ? e.message : String(e)}`, loading: false }),
    );
  }

  const openT3 = () => act((p) => p.openT3());
  const reconnect = () => (handle ? act((p) => p.reconnect()) : change());

  const agentMarksPopover = new AgentMarksPopover({
    onAction: runMarkAction,
    onJump: (ref) => void host.open(ref),
    onAgentFilter: (on) => act((p) => p.agentFilter(on)),
  });

  const header = new HeaderChrome({
    onClose: () =>
      root.host.dispatchEvent(new win.CustomEvent("zmc-close", { bubbles: true, composed: true })),
    onOpenT3: openT3,
    onOpenStatus: () => {
      if (!handle || view?.sync === "offline") reconnect();
      else if (view?.threadId) openT3();
    },
    onReconnect: reconnect,
    onOpenAgentMarks: (anchorEl) => {
      if (view) agentMarksPopover.update(view.marks, view.agentFilter);
      agentMarksPopover.toggle(anchorEl);
    },
    onInspectOutgoing: inspectOutgoing,
    onToggleSettings: opts.onSettings,
    onDraftNote: () =>
      prefill(
        "Draft a vault note for this paper (literature_note_v1 or idea_v1) grounded in our discussion and the paper's evidence, linking relevant existing notes in my vault.",
      ),
  });

  const bgRail = new BackgroundRail({
    onOpenPaper: (paperKey) => void port.openPaper(paperKey).catch((e) => showError(e?.message || "Could not switch paper")),
  });

  const connBanner = new ConnBanner({
    onRetryNow: reconnect,
    onOpenT3: openT3,
    onSettings: opts.onSettings,
  });

  const filterBar = new FilterBar({
    onJumpPdf: (ref) => void host.open(ref),
    onShowAll: () => setFilter(null),
    onRelink: (anchorId, annotationKey) => act((p) => p.relink(anchorId, annotationKey)),
  });

  /** Put an editable prompt in the composer (append to an existing draft); never sends. */
  function prefill(prompt: string): void {
    input.value = input.value.trim() ? `${input.value}\n\n${prompt}` : prompt;
    autosize();
    syncSendButton();
    saveDraft(input.value, effectiveChips());
    input.focus?.();
  }

  const notebookEcho = new NotebookEchoBar({
    onDiscuss: (m) =>
      prefill(
        `Regarding my note "${m.title}"${m.excerpt ? `: "${m.excerpt}"` : ""}\n\nHow does the evidence in this paper support, complicate, or leave this unresolved?`,
      ),
  });

  const t3Hooks: T3FeedHooks = {
    meta: (id) => view?.meta.get(id),
    request: (requestId) => view?.requests.find((r) => r.requestId === requestId),
    omittedCount: (handoffId) =>
      view?.omitted.filter((o) => o.handoffId === handoffId && o.state === "omitted").length ?? 0,
    omittedItems: (handoffId) => view?.omitted.filter((o) => o.handoffId === handoffId) ?? [],
    providers: () => view?.providers ?? [],
    sync: () => view?.sync ?? "idle",
    blockedReason: () => view?.blockedReason,
    respond: (requestId: string, answer: Answer) => act((p) => p.respond(requestId, answer)),
    reattach: (ids) => {
      for (const id of ids) removedChipIds.delete(id);
      act((p) => p.reattach(ids));
    },
    dismissHandoff: (hid) => act((p) => p.dismissHandoff(hid)),
    retryDelivery: (messageId: string) => act((p) => p.retryDelivery(messageId)),
    abandon: (messageId: string) => act((p) => p.abandon(messageId)),
    hasDraft: () => !!input.value.trim() || effectiveChips().some((c) => c.kind !== "reader" && c.kind !== "paper"),
    rewind: async (messageId: string, mode: "edit" | "delete") => {
      const paper = handle;
      if (!paper?.rewind) return;
      const gen = generation;
      showError("");
      try {
        const restored = await paper.rewind(messageId, mode);
        if (mode === "edit" && restored && handle === paper && generation === gen) {
          removedChipIds.clear();
          localAttachedChips.clear();
          chipCropRects.clear();
          for (const chip of restored.chips) {
            if (chip.ref.rect && chip.ref.rect.length === 4) {
              chipCropRects.set(chip.id, [chip.ref.rect[0], chip.ref.rect[1], chip.ref.rect[2], chip.ref.rect[3]]);
            }
          }
          input.value = restored.text;
          autosize();
          contextStrip.update(effectiveChips(), view?.paperKey, writtenMarkKeys());
          syncSendButton();
          input.focus?.();
          input.setSelectionRange?.(restored.text.length, restored.text.length);
        }
      } catch (e) {
        if (handle === paper) showError(e instanceof Error ? e.message : "Could not rewind conversation");
        throw e;
      }
    },
    openT3,
    anchorById: (id) => view?.anchors.find((a) => a.id === id),
    anchorByAnnotationKey: (key) => view?.anchors.find((a) => a.ref.annotationKey === key),
    anchorByRef: (libraryID, attachmentKey, annotationKey) =>
      view ? matchAnchorByRef(view.anchors, libraryID, attachmentKey, annotationKey) : undefined,
    modelName: (slug) => {
      if (!slug || !view) return undefined;
      for (const p of view.providers) {
        const match = p.models.find((m) => m.slug === slug);
        if (match?.name) return match.name;
      }
      const norm = slug.replace(/\./g, "-");
      for (const p of view.providers) {
        const match = p.models.find((m) => m.slug.replace(/\./g, "-") === norm);
        if (match?.name) return match.name;
      }
      return undefined;
    },
    filterMark: (anchorId) => setFilter(anchorId, true),
    marksForRow: (rowKey: RowKey) => view?.marks.filter((m) => m.rowKey === rowKey) ?? [],
    markAction: runMarkAction,
    loadAttachment: (ref) => (handle?.loadAttachment ? handle.loadAttachment(ref) : Promise.resolve(null)),
    loadVisual: (ref) => handle?.loadVisual?.(ref) ?? Promise.resolve(null),
    exportFigure: host.reading?.exportFigure,
    lightboxRoot: () => app,
    noteSent: (rowKey, proposal) => sentNotes.get(noteKey(rowKey, proposal)),
    noteSending: (rowKey, proposal) => sendingNotes.has(noteKey(rowKey, proposal)),
    openReviewCount: () => openReviewCount,
    ...(port.sendNoteToReview
      ? {
          sendNoteToReview: async (rowKey: RowKey, proposal: NotebookNoteProposal) => {
            const ref = lastNoteRef;
            if (!port.sendNoteToReview || !ref) throw new Error("Vault is not configured");
            const k = noteKey(rowKey, proposal);
            const existing = sentNotes.get(k);
            if (existing) return existing;
            if (sendingNotes.has(k)) throw new Error("Already sending to Review");
            const gen = generation;
            sendingNotes.add(k);
            if (view) paint(view, true);
            try {
              const result = await port.sendNoteToReview(ref, proposal);
              if (gen !== generation) throw new Error("The selected paper changed");
              sentNotes.set(k, result);
              reviewCountEpoch++;
              openReviewCount = result.openReviewCount;
              return result;
            } finally {
              if (gen === generation) {
                sendingNotes.delete(k);
                if (view) paint(view, true);
              }
            }
          },
        }
      : {}),
    copyNoteMarkdown: async (proposal: NotebookNoteProposal) => {
      const ref = lastNoteRef;
      const md = port.formatNoteMarkdown && ref
        ? await port.formatNoteMarkdown(ref, proposal)
        : `# ${proposal.title}\n\n${proposal.body}`;
      if (!(await copyText(md))) throw new Error("Clipboard unavailable");
    },
    lensMode: () => {
      const v = view;
      const anchor = filteredAnchor(v);
      if (!v || !anchor) return null;
      return {
        active: true,
        totalTurns: transcript.messages.length,
        onViewFullThread: () => setFilter(null),
      };
    },
  };

  const feed = new Feed({
    copy: (text) => void copyText(text),
    open: (target) => {
      if (typeof target === "string" && view) {
        const parsed = parseZoteroUri(target);
        if (parsed?.annotationKey) {
          const matched = matchAnchorByRef(view.anchors, parsed.libraryID, parsed.itemKey, parsed.annotationKey);
          if (matched?.state === "orphaned") {
            setFilter(matched.id, true);
            return;
          }
        }
      }
      void host.open(target);
    },
    answer: () => openT3(),
    checkSetup: openT3,
    retry: () => {
      const id = uncertainId();
      if (id) act((p) => p.retryDelivery(id));
    },
    explain: () => {
      const v = view;
      if (v?.canSend && v.selected) {
        act((p) =>
          p.send({
            draftRevision: v.draft.revision,
            text: "Explain that again more simply.",
            chips: [],
            target: v.selected!,
          }),
        );
      }
    },
    saveFile: host.saveFile,
    saveNote: host.saveNote,
    async saveAnswer(id) {
      const m = transcript.messages.find((x) => x.id === id);
      if (m?.role !== "assistant") throw new Error("Answer unavailable");
      const paper = handle;
      const note = await answerNote(answerText(m), promptFor(transcript, id)?.text);
      if (paper !== handle) throw new Error("The selected paper changed");
      return host.saveNote(note);
    },
  });
  feed.setT3(t3Hooks);

  let loadingEarlier = false;
  const earlierBtn = h(
    "button.btn.btn--sm.btn--quiet",
    {
      type: "button",
      onclick: () => {
        const paper = handle;
        if (!paper || loadingEarlier) return;
        loadingEarlier = true;
        earlierBtn.disabled = true;
        earlierBtn.textContent = "Loading…";
        showError("");
        void paper.earlier().then(
          () => {
            if (handle === paper) {
              loadingEarlier = false;
              earlierBtn.disabled = false;
              earlierBtn.textContent = "Load earlier messages";
            }
          },
          (e) => {
            if (handle === paper) {
              loadingEarlier = false;
              earlierBtn.disabled = false;
              earlierBtn.textContent = "Load earlier messages";
              showError(e?.message || "Could not load earlier messages");
            }
          },
        );
      },
    },
    "Load earlier messages",
  ) as HTMLButtonElement;
  const earlierBar = h("div.earlier-bar", { hidden: true }, earlierBtn);
  feed.setTopSlot(earlierBar);

  function currentReaderPage(): { pageIndex?: number; pageLabel?: string; ref?: ContextChip["ref"] } | null {
    return readerPageOf(host.currentContext());
  }

  function applyChipCrop(chip: ContextChip, rect: NormRect): void {
    const paper = handle;
    if (!paper?.renderFigure || chip.ref.pageIndex == null) {
      showError("Cropping is unavailable for this document.");
      return;
    }
    const gen = generation;
    const pageIndex = chip.ref.pageIndex;
    const pageLabel = chip.ref.pageLabel ?? String(pageIndex + 1);
    showError("");
    void paper
      .renderFigure({
        pageIndex,
        pageLabel,
        label: chip.label || "Figure",
        ...(chip.text ? { caption: chip.text } : {}),
        rect,
      })
      .then(
        (cropped) => {
          if (handle === paper && generation === gen) {
            chipCropRects.set(cropped.id, [rect[0], rect[1], rect[2], rect[3]]);
            attachChip(cropped, chip.id);
          }
        },
        (e) => {
          if (handle === paper && generation === gen) {
            showError(e?.message || "Could not crop figure");
          }
        },
      );
  }

  function startChipCrop(chip: ContextChip, from: HTMLElement): void {
    const paper = handle;
    if (!paper?.renderFigure || chip.ref.pageIndex == null) {
      showError("Cropping is unavailable for this document.");
      return;
    }
    const gen = generation;
    const pageIndex = chip.ref.pageIndex;
    const pageLabel = chip.ref.pageLabel ?? String(pageIndex + 1);
    showError("");
    void paper
      .renderFigure({
        pageIndex,
        pageLabel,
        label: chip.label || "Figure",
        ...(chip.text ? { caption: chip.text } : {}),
        rect: [0, 0, 1, 1],
      })
      .then(
        (pageChip) => {
          if (handle !== paper || generation !== gen) return;
          if (!pageChip.image?.data) {
            showError("Could not render page for cropping.");
            return;
          }
          const src = `data:${pageChip.image.mime};base64,${pageChip.image.data}`;
          const initialCrop = chipCropRects.get(chip.id) ?? chip.ref.rect ?? ([0, 0, 1, 1] as const);
          openLightbox({
            root: app,
            src,
            label: chip.label || "Figure",
            pageLabel,
            caption: chip.text,
            ref: pageChip.ref,
            exportFigure: host.reading?.exportFigure,
            initialCrop,
            startCropping: true,
            onOpen: (ref) => void host.open(ref),
            onAdjustCrop: (rect) => applyChipCrop(chip, rect),
            returnFocusTo: from,
          });
        },
        (e) => {
          if (handle === paper && generation === gen) {
            showError(e?.message || "Could not render page for cropping.");
          }
        },
      );
  }

  const contextStrip = new T3ContextStrip({
    exportFigure: host.reading?.exportFigure,
    onOpen: (ref) => void host.open(ref),
    onRemoveChip: (chip) => {
      removedChipIds.add(chip.id);
      localAttachedChips.delete(chip.id);
      chipCropRects.delete(chip.id);
      const next = effectiveChips();
      contextStrip.update(next, view?.paperKey, writtenMarkKeys());
      saveDraft(input.value, next);
    },
    canAdjustCrop: () => !!handle?.renderFigure,
    onStartCrop: startChipCrop,
    onAdjustCrop: applyChipCrop,
    getLightboxRoot: () => app,
  });

  const input = h("textarea.cin", {
    rows: "1",
    placeholder: "Ask about this paper or selection…",
    "aria-label": "Question",
  }) as HTMLTextAreaElement;

  const composerEl = h("div.composer");
  const picker = new T3Picker(composerEl, {
    onSelect: (target) => act((p) => p.select(target)),
  });
  const figuresPopover = new T3FiguresPopover(composerEl, {
    exportFigure: host.reading?.exportFigure,
    listFigures: (opts) => (handle?.listFigures ? handle.listFigures(opts) : Promise.resolve([])),
    renderFigure: (candidate) => {
      if (!handle?.renderFigure) return Promise.reject(new Error("Figure rendering is unavailable."));
      return handle.renderFigure(candidate);
    },
    getCurrentPage: currentReaderPage,
    onAttach: (chip, rect) => {
      if (rect) chipCropRects.set(chip.id, [rect[0], rect[1], rect[2], rect[3]]);
      attachChip(chip);
    },
    onOpenRef: (ref) => void host.open(ref),
    getLightboxRoot: () => app,
  });
  figuresPopover.setAvailable(false);

  const autoAttachBtn = h(
    "button.cauto",
    {
      type: "button",
      "aria-label": "Automatically attach PDF selections",
      "aria-pressed": "false",
      onclick: () => {
        const next = !isAutoAttach();
        const p = host.setSettings({ autoAttach: next, t3AutoAttach: next });
        syncAutoAttachButton();
        contextStrip.update(effectiveChips(), view?.paperKey, writtenMarkKeys());
        void Promise.resolve(p).then(
          () => {
            syncAutoAttachButton();
            contextStrip.update(effectiveChips(), view?.paperKey, writtenMarkKeys());
          },
          (e) => {
            syncAutoAttachButton();
            contextStrip.update(effectiveChips(), view?.paperKey, writtenMarkKeys());
            showError(e instanceof Error ? e.message : "Could not update auto-attach setting");
          },
        );
      },
    },
    icon("link"),
    h("span.cauto__t", null, "Attach selections"),
  ) as HTMLButtonElement;

  function syncAutoAttachButton(): void {
    const on = isAutoAttach();
    autoAttachBtn.setAttribute("aria-pressed", String(on));
    autoAttachBtn.title = on
      ? "Auto-attach PDF selections & highlights: On"
      : "Auto-attach PDF selections & highlights: Off — drag or click Add to chat instead";
  }

  const modeLabel = h("span.chat-mode__value");
  const modes = MODES.map(m => h("option", { value: m.id }, m.label) as HTMLOptionElement);
  const fullAccess = h("option", { value: "full-access", disabled: true }, "Full access") as HTMLOptionElement;
  const modeSelect = h("select", {
    "aria-label": "Permissions for this chat",
    onchange: () => {
      const next = MODES.find(m => m.id === modeSelect.value);
      modeSelect.value = view?.runtimeMode ?? view?.configuredRuntimeMode ?? "";
      if (!modeSelect.disabled && next) act(p => p.setRuntimeMode!(next.id));
    },
  }, modes, fullAccess) as HTMLSelectElement;
  const permissions = h("label.pick.chat-mode", { hidden: true },
    icon("shield"), h("span.chat-mode__title", null, "Permissions"), modeLabel, icon("chevDown"), modeSelect);

  function syncPermissions(v: ReadingView) {
    const mode = v.runtimeMode ?? (!v.threadId && v.configuredRuntimeMode);
    const current = MODES.find(m => m.id === mode);
    permissions.hidden = !mode;
    if (!mode) return;
    const supported = v.providers.find(p => p.instanceId === v.selected?.instanceId)?.supportedRuntimeModes;
    modes.forEach(o => { o.disabled = !!supported && !supported.includes(o.value); });
    fullAccess.hidden = mode !== "full-access";
    modeSelect.value = mode;
    modeLabel.textContent = current?.short ?? (mode === "full-access" ? "Full access" : mode);
    modeSelect.disabled = !handle?.setRuntimeMode || !(v.canSetRuntimeMode ?? v.canSend);
    modeSelect.title = `Permissions for this chat · ${current?.label ?? modeLabel.textContent}` +
      (modeSelect.disabled && v.blockedReason ? ` · ${v.blockedReason}` : "");
  }

  const sendBtn = h(
    "button.send",
    { type: "button", "aria-label": "Send", onclick: () => submit(true) },
    icon("send"),
  ) as HTMLButtonElement;
  const statusDetail = h("span.stat__t", { style: "text-align:right;font-size:var(--fs-1);color:var(--ink-muted)" });
  const toolsRow = h(
    "div.ctools",
    null,
    picker.button,
    figuresPopover.button,
    autoAttachBtn,
    h("span.ctools__fill"),
    statusDetail,
    permissions,
    sendBtn,
  );
  composerEl.append(contextStrip.el, input, toolsRow);

  composerEl.appendChild(h("div.dropveil", { "aria-hidden": "true" }, icon("plus"), "Drop to attach"));
  let dragDepth = 0;
  const clearDrop = () => {
    dragDepth = 0;
    composerEl.classList.toggle("composer--drop", figDragHover);
  };
  composerEl.addEventListener("dragenter", (e) => {
    e.preventDefault();
    dragDepth++;
    composerEl.classList.add("composer--drop");
  });
  composerEl.addEventListener("dragover", (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  });
  composerEl.addEventListener("dragleave", () => {
    if (--dragDepth <= 0) clearDrop();
  });
  composerEl.addEventListener("drop", (e) => {
    e.preventDefault();
    clearDrop();
    if (e.dataTransfer) void handleDrop(e.dataTransfer);
  });

  const dock = h("div.dock", null, alertEl, composerEl);
  const app = h(
    "div.zmc",
    { dataset: { theme: host.theme(), view: "chat" } },
    header.el,
    agentMarksPopover.el,
    bgRail.el,
    connBanner.el,
    filterBar.el,
    notebookEcho.el,
    h("div.body", null, h("div.chat", null, feed.el, dock)),
  );

  const look = new Look(app, host);
  look.apply();
  const styleEl = h("style", { text: STYLES });
  root.append(styleEl, app);

  function uncertainId(): string | undefined {
    return [...(view?.meta.values() ?? [])].find((m) => m.pending === "uncertain")?.messageId;
  }

  function lastTurnInstanceId(v: ReadingView): string | null {
    for (let i = transcript.messages.length - 1; i >= 0; i--) {
      const m = transcript.messages[i];
      if (m?.role === "assistant") {
        const inst = v.meta.get(m.id)?.attribution?.instanceId;
        if (inst) return inst;
      }
    }
    return null;
  }

  function autosize() {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 168)}px`;
  }

  function syncSendButton() {
    const v = view;
    if (!v) {
      sendBtn.disabled = true;
      return;
    }
    const stop = !!v.activeRunId;
    sendBtn.disabled = stop ? v.sync === "offline" || v.reconciling : !v.canSend || !input.value.trim();
    sendBtn.title = stop
      ? "Stop"
      : v.blockedReason ?? (v.sync === "offline" ? "Waiting for T3 — draft saved (won't double-send)" : "Send");
    sendBtn.setAttribute("aria-label", stop ? "Stop" : "Send");
    sendBtn.classList.toggle("send--stop", stop);
    setKids(sendBtn, icon(stop ? "stop" : "send"));
  }

  function submit(allowStop: boolean) {
    const v = view;
    if (!v) return;
    const run = v.activeRunId;
    const target = v.selected;
    if (run && allowStop) {
      act((p) => p.interrupt(run));
      return;
    }
    if (v.canSend && target && input.value.trim()) {
      const intent = buildIntent(target);
      const paper = handle;
      if (!paper) return;
      showError("");
      void paper.send(intent).then(
        () => {
          if (handle === paper) {
            removedChipIds.clear();
            localAttachedChips.clear();
            if (view) contextStrip.update(effectiveChips(), view.paperKey, writtenMarkKeys());
          }
        },
        (e) => {
          if (handle === paper) showError(e?.message || "Could not reach T3");
        },
      );
    }
  }

  input.addEventListener("input", () => {
    autosize();
    syncSendButton();
    saveDraft(input.value, effectiveChips());
  });
  input.addEventListener("paste", (e) => {
    const files = imageFiles(e.clipboardData);
    if (!files.length) return;
    e.preventDefault();
    const paper = handle;
    const gen = generation;
    void imageChips(files).then((chips) => {
      if (handle === paper && generation === gen && chips.length) {
        attachChips(chips);
      }
    });
  });
  input.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const enterToSend = host.getSettings().enterToSend;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === "Enter" && (enterToSend ? !e.shiftKey && !e.altKey && !mod : mod)) {
      e.preventDefault();
      submit(false);
    } else if (e.key === "Escape" && view?.activeRunId) {
      e.preventDefault();
      act((p) => p.interrupt(view!.activeRunId!));
    }
  });

  function paint(v: ReadingView, force = false) {
    view = v;
    if (pendingReveal && pendingReveal.paperKey === v.paperKey) {
      filterAnchorId = pendingReveal.anchorId;
      pendingFocusFilter = true;
      pendingReveal = null;
      force = true;
    }
    if (filterAnchorId && !v.anchors.some((a) => a.id === filterAnchorId)) {
      filterAnchorId = null;
      pendingFocusFilter = false;
    }
    input.disabled = false;
    if (input.value !== v.draft.text) {
      input.value = v.draft.text;
      autosize();
    }
    if (pendingAttachFigure && pendingAttachFigure.paperKey === v.paperKey) {
      const chip = pendingAttachFigure.chip;
      pendingAttachFigure = null;
      attachChip(chip);
      if (view !== v) return;
      force = true;
    }

    const state = replay(v.events);
    transcript = {
      ...state,
      messages: state.messages.map((m) =>
        m.role === "notice" ? { ...m, id: v.meta.get(m.id)?.key ?? m.id } : m,
      ),
    };

    const liveChips = host.currentContext();
    const selAnnKey = selectedAnnotationKeyFromChips(liveChips);
    const activeFilter = filteredAnchor(v);
    const stats = activeFilter ? computeAnchorStats(activeFilter, v.meta, transcript.messages) : null;

    header.update({
      paperTitle: v.paperTitle,
      threadTitle: v.threadTitle,
      hasThread: !!v.threadId,
      sync: v.sync,
      reconciling: v.reconciling,
      detail: v.detail,
      runtimeMode: v.runtimeMode,
      configuredRuntimeMode: v.threadId ? undefined : v.configuredRuntimeMode,
      markCount: v.marks.length,
      canDraftNote: !!port.sendNoteToReview,
    });
    agentMarksPopover.update(v.marks, v.agentFilter);
    bgRail.update(bgRows, v.paperKey);
    connBanner.update({
      visible: v.sync === "offline",
      reconciling: v.reconciling,
      hasThread: !!v.threadId,
      retryAt: v.retryAt,
      detail: v.detail,
    });
    filterBar.update(activeFilter, stats?.exchangeCount ?? 0, selAnnKey);
    if (pendingFocusFilter && activeFilter) {
      pendingFocusFilter = false;
      filterBar.focus();
    }
    contextStrip.update(effectiveChips(), v.paperKey, writtenMarkKeys(v));
    figuresPopover.setAvailable(!!handle?.listFigures);
    earlierBar.hidden = !v.hasMoreHistory || !!activeFilter;

    statusDetail.textContent = statusDetail.title = v.detail || v.blockedReason || "";
    syncPermissions(v);
    syncSendButton();

    picker.update(v.providers, v.selected, lastTurnInstanceId(v));

    const displayed =
      activeFilter && stats
        ? {
            ...transcript,
            messages: transcript.messages.filter((m) => {
              const rk = v.meta.get(m.id)?.key;
              return !!rk && stats.rowKeys.has(rk);
            }),
          }
        : transcript;

    const viewKey = JSON.stringify([
      v.paperKey,
      v.threadId,
      v.sync,
      v.reconciling,
      v.detail,
      filterAnchorId ?? "",
      selAnnKey ?? "",
      v.requests.map((r) => requestCardSig(r)),
      v.omitted.map((o) => [o.id, o.state, o.dismissed ?? false]),
      v.anchors.map((a) => [a.id, a.state, a.label, a.color ?? "", a.rowKeys.length]),
      v.marks.map((m) => [m.id, m.state, m.rowKey, m.ref.annotationKey ?? ""]),
      v.blockedReason,
      openReviewCount,
      [...v.meta.values()].map((m) => [
        m.key,
        m.pending,
        m.handoffId,
        m.origin,
        m.anchorIds,
        m.sentContext ?? "",
        m.marksPendingStream ?? false,
        m.rewind?.laterTurns ?? -1,
        m.notePendingStream ?? false,
        m.noteProposal ? proposalSig(m.noteProposal) : "",
        m.noteProposal ? (sentNotes.get(noteKey(m.key, m.noteProposal))?.id ?? "") : "",
        m.noteProposal ? sendingNotes.has(noteKey(m.key, m.noteProposal)) : false,
        m.attribution?.driver ?? "",
        m.attribution?.model ?? "",
        m.attribution?.effort ?? "",
      ]),
    ]);
    if (!force && viewKey === lastViewKey && lastEventsRef === v.events) return;
    lastViewKey = viewKey;
    lastEventsRef = v.events;

    feed.setEmpty(
      readingEmptyState({
        paperTitle: v.paperTitle,
        hasThread: !!v.threadId,
        reconciling: v.reconciling,
        detail: v.detail,
      }),
    );
    feed.update(displayed, false);
    feed.setPending(v.sync === "working" && !transcript.running ? "Agent is working" : null);
  }

  function detach() {
    generation++;
    unwatch?.();
    handle?.release();
    unwatch = handle = view = undefined;
    lastViewKey = "";
    lastEventsRef = undefined;
    filterAnchorId = null;
    pendingFocusFilter = false;
    removedChipIds.clear();
    localAttachedChips.clear();
    chipCropRects.clear();
    figDragHover = false;
    composerEl.classList.remove("composer--drop");
    loadingEarlier = false;
    earlierBtn.disabled = false;
    earlierBtn.textContent = "Load earlier messages";
    transcript = replay([]);
    feed.update(transcript, false);
    feed.setPending(null);
    feed.clear();
    earlierBar.hidden = true;
    filterBar.update(null, 0, null);
    notebookMatches = [];
    openReviewCount = 0;
    reviewCountEpoch = 0;
    sentNotes.clear();
    sendingNotes.clear();
    lastNoteRef = null;
    notebookEcho.update([]);
    agentMarksPopover.reset();
    figuresPopover.close(false);
    figuresPopover.setAvailable(false);
    input.value = "";
    input.disabled = true;
    sendBtn.disabled = true;
    statusDetail.textContent = "";
    permissions.hidden = true;
    modeSelect.disabled = true;
    showError("");
    connBanner.update({ visible: false, reconciling: false });
    contextStrip.update([], undefined, new Set());
    picker.close(false);
    header.update({
      paperTitle: "",
      hasThread: false,
      sync: "idle",
      reconciling: false,
      runtimeMode: null,
      markCount: 0,
    });
  }

  function change() {
    const chips = host.currentContext();
    const ref = (chips.find((c) => c.kind === "reader") ?? chips.find((c) => c.kind === "item"))?.ref;
    const next = JSON.stringify([ref?.libraryID, ref?.itemKey, ref?.attachmentKey]);
    if (identity === next) {
      if (view) paint(view, true);
      return;
    }
    detach();
    identity = next;
    feed.setEmpty(
      readingEmptyState({
        paperTitle: "",
        hasThread: false,
        reconciling: !!ref,
        detail: ref ? "Opening paper…" : "Open a PDF or select a paper in Zotero.",
      }),
    );
    if (!ref) return;
    const title = host.paperTitle(chips) ?? "";
    header.update({
      paperTitle: title,
      hasThread: false,
      sync: "idle",
      reconciling: true,
      detail: "Opening paper…",
      runtimeMode: null,
      markCount: 0,
    });
    const gen = generation;
    lastNoteRef = ref;
    if (port.lookupNotebook) {
      // The vault may be offline or missing: a failed lookup just leaves the echo bar hidden.
      const countEpoch = reviewCountEpoch;
      void port.lookupNotebook(ref).then(
        (res) => {
          if (generation !== gen || !res) return;
          notebookMatches = res.matches;
          if (reviewCountEpoch === countEpoch) openReviewCount = res.openReviewCount;
          notebookEcho.update(notebookMatches);
          if (view) paint(view, true);
        },
        () => {},
      );
    }
    void port
      .acquire(ref)
      .then((paper) => {
        if (generation !== gen) {
          paper.release();
          return;
        }
        handle = paper;
        unwatch = paper.watch(paint);
      })
      .catch((e) => {
        if (generation === gen) {
          identity = "";
          const msg = e?.message || "Paper unavailable";
          header.update({
            paperTitle: title,
            hasThread: false,
            sync: "offline",
            reconciling: false,
            detail: msg,
            runtimeMode: null,
            markCount: 0,
          });
          const retryBtn = h("button.btn.btn--sm", { type: "button", onclick: () => change() }, "Retry");
          feed.setEmpty(
            h("div.empty.empty--reading", null, h("p.empty__hint", null, msg), h("div.shell__acts", null, retryBtn,
              opts.onSettings ? h("button.btn.btn--sm.btn--quiet", { type: "button", onclick: () => opts.onSettings?.() }, "Settings") : null)),
          );
        }
      });
  }

  const unsubBg = port.background((rows) => {
    bgRows = rows;
    bgRail.update(rows, view?.paperKey);
  });

  const unsubReveal = port.onReveal(({ paperKey, anchorId }) => {
    if (view?.paperKey === paperKey) {
      filterAnchorId = anchorId;
      pendingFocusFilter = true;
      paint(view, true);
    } else {
      pendingReveal = { paperKey, anchorId };
      const chips = host.currentContext();
      const ref = (chips.find((c) => c.kind === "reader") ?? chips.find((c) => c.kind === "item"))?.ref;
      const keyPart = ref?.itemKey ?? ref?.attachmentKey;
      const currentKey = ref && keyPart ? `${ref.libraryID}:${keyPart}` : null;
      if (currentKey === paperKey) return;
      void port.openPaper(paperKey).catch((e) => {
        pendingReveal = null;
        showError(e?.message || "Could not open paper");
      });
    }
  });

  const unsubAttachFigure = port.onAttachFigure
    ? port.onAttachFigure((event) => {
        if (view?.paperKey === event.paperKey) {
          attachChip(event.chip);
        } else {
          pendingAttachFigure = event;
          const chips = host.currentContext();
          const ref = (chips.find((c) => c.kind === "reader") ?? chips.find((c) => c.kind === "item"))?.ref;
          const keyPart = ref?.itemKey ?? ref?.attachmentKey;
          const currentKey = ref && keyPart ? `${ref.libraryID}:${keyPart}` : null;
          if (currentKey === event.paperKey) return;
          void port.openPaper(event.paperKey).catch((e) => {
            pendingAttachFigure = null;
            showError(e?.message || "Could not open paper");
          });
        }
      })
    : undefined;

  const unsubLiveFigure = port.onLiveFigure
    ? port.onLiveFigure((event) => {
        liveFigureChip = event;
        if (event?.chip) {
          removedChipIds.delete(event.chip.id);
          if (event.chip.ref.rect && event.chip.ref.rect.length === 4) {
            chipCropRects.set(event.chip.id, [
              event.chip.ref.rect[0],
              event.chip.ref.rect[1],
              event.chip.ref.rect[2],
              event.chip.ref.rect[3],
            ]);
          }
        }
        if (view) contextStrip.update(effectiveChips(), view.paperKey, writtenMarkKeys());
      })
    : undefined;

  const unsubFigureDragHover = port.onFigureDragHover
    ? port.onFigureDragHover((active) => {
        figDragHover = active;
        composerEl.classList.toggle("composer--drop", figDragHover || dragDepth > 0);
      })
    : undefined;

  let seenImage = host.getSettings().appearance?.image;
  const refresh = () => {
    const image = host.getSettings().appearance?.image;
    if (image !== seenImage) { seenImage = image; look.setImage(null); } else look.apply(); // a new picture is read again
    feed.setOptions(host.getSettings());
    syncAutoAttachButton();
    contextStrip.update(effectiveChips(), view?.paperKey, writtenMarkKeys());
  };

  const off = [
    unsubBg,
    unsubReveal,
    ...(unsubAttachFigure ? [unsubAttachFigure] : []),
    ...(unsubLiveFigure ? [unsubLiveFigure] : []),
    ...(unsubFigureDragHover ? [unsubFigureDragHover] : []),
    host.onContextChange(change),
    host.onThemeChange(() => {
      app.dataset.theme = host.theme();
    }),
    host.onSettingsChange(refresh),
  ];
  feed.setOptions(host.getSettings());
  syncAutoAttachButton();
  change();

  return {
    refresh,
    focusComposer: () => input.focus(),
    runPrompt: () => input.focus(),
    dispose() {
      inWindow(doc, win, () => {
        for (const dispose of off) dispose();
        closeModals(app);
        header.dispose();
        agentMarksPopover.dispose();
        bgRail.dispose();
        connBanner.dispose();
        contextStrip.dispose();
        figuresPopover.dispose();
        picker.dispose();
        detach();
      });
      // Only what is ours: the shell's settings may lie over it.
      styleEl.remove();
      app.remove();
    },
  };
}
