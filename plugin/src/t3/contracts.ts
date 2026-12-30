// plugin/src/t3/contracts.ts — CONTRACT v2 adds optional assistant visuals. Additive changes only.
// No Node, Zotero or DOM globals. Everything crossing the UI boundary is readonly and immutable.
import type { ChatEvent, ChipSummary, ContextChip, T3RuntimeMode, ZoteroRef } from "../types.ts";

export const CONTRACT_VERSION = 2 as const;

/** `${libraryID}:${bibliographic parent itemKey}`; a standalone PDF uses its own key until reparented. */
export type PaperKey = `${number}:${string}`;
/** JSON tuple [environmentId, viewingThreadId, sourceThreadId, sourceItemId] (01 "Stable rendering"). */
export type RowKey = string;

/** idle = connected, no thread for this paper yet. */
export type Sync = "idle" | "synced" | "working" | "approval" | "offline";

export interface Target {
  readonly instanceId: string;
  readonly model: string;
  readonly options?: readonly { readonly id: string; readonly value: string | boolean }[];
}

export interface ProviderChoice {
  readonly instanceId: string;
  /** T3 driver as reported ("codex", "claudeAgent", "antigravity", …); never narrowed to an enum. */
  readonly driver: string;
  readonly label: string;
  readonly available: boolean;
  readonly unavailableReason?: string;
  readonly supportedRuntimeModes?: readonly string[];
  readonly models: readonly {
    readonly slug: string;
    readonly name: string;
    readonly isDefault?: boolean;
    /** The model's reasoning descriptor only (role "reasoning", else known ids); absent = no effort control. */
    readonly effort?: { readonly id: string; readonly choices: readonly { readonly id: string; readonly label: string }[]; readonly default?: string };
  }[];
}

export interface Attribution {
  readonly instanceId: string | null;
  readonly driver: string | null;
  readonly model: string | null;
  readonly effort?: string;
  /** reported = providerTurn; requested = run.modelSelection; unknown = historical gap. */
  readonly basis: "reported" | "requested" | "unknown";
}

export interface Draft {
  readonly revision: number;
  readonly text: string;
  readonly chips: readonly ContextChip[];
}

export interface Intent {
  readonly draftRevision: number;
  readonly text: string;
  readonly chips: readonly ContextChip[];
  /** Reply inside a mark's lens: the exchange is linked to this anchor. */
  readonly replyTo?: string;
  readonly target: Target;
}

export interface AttachmentImage {
  readonly mime: "image/png" | "image/jpeg" | "image/webp";
  readonly data: string;
}

export interface Visual {
  readonly attachmentId: string;
  readonly title: string;
  /** Only a completed T3 html_render has a height. */
  readonly height?: number;
}
export type VisualRef = { readonly attachmentId: string } | { readonly path: string };
/** Raster images are base64. SVG text goes through the diagram sanitizer, HTML into a sandboxed frame. */
export type VisualData = AttachmentImage | { readonly mime: "text/html" | "image/svg+xml"; readonly data: string };

export interface FigureCandidate {
  readonly id: string;
  readonly label: string;
  readonly caption?: string;
  readonly pageIndex: number;
  readonly pageLabel: string;
  /** Normalized [x, y, w, h] from top-left (0..1). */
  readonly rect: readonly [number, number, number, number];
  readonly source: "sdt" | "pdfjs" | "page";
  readonly thumbnail?: AttachmentImage;
}

export interface DraggedFigure {
  readonly paperKey: PaperKey;
  readonly pageIndex: number;
  readonly pageLabel: string;
  readonly label: string;
  readonly caption?: string;
  readonly rect: readonly [number, number, number, number];
}

export interface NotebookMatch {
  readonly title: string;
  readonly schema: "literature" | "idea" | "lab" | "project" | "note";
  readonly relativePath: string;
  readonly excerpt: string;
  readonly links: readonly string[];
  readonly matchedBy: "doi" | "zotero_key" | "path" | "title";
  open(): void;
  openLink(linkTarget: string): void;
}
export interface NotebookLookupResult {
  readonly matches: readonly NotebookMatch[];
  readonly openReviewCount: number;
}
export interface NotebookNoteProposal {
  readonly schema: "literature_note_v1" | "idea_v1";
  readonly title: string;
  readonly epistemicStatus: string;
  readonly targetDir: "Library/Literature" | "Library/Ideas";
  readonly why?: string;
  readonly tags: readonly string[];
  readonly links: readonly string[];
  readonly body: string;
}
export interface NotebookSendResult {
  readonly id: string;
  readonly filename: string;
  readonly relativePath: string;
  readonly openReviewCount: number;
  open(): void;
}

/** Sidecar for one ChatEvent; keyed in ReadingView.meta by the event's `id` (user, tool, permission) or `turn` (others). */
export interface RowMeta {
  readonly visuals?: readonly Visual[];
  readonly key: RowKey;
  readonly at: string; // UTC ISO
  readonly origin: "zotero" | "elsewhere";
  readonly messageId?: string;
  readonly runId?: string;
  readonly requestId?: string;
  readonly attribution?: Attribution;
  readonly anchorIds: readonly string[];
  readonly revises?: RowKey;
  readonly revisedBy?: readonly RowKey[];
  readonly handoffId?: string;
  /** Optimistic user row: sending = journaled, not yet confirmed; uncertain = delivery unknown (retryDelivery/abandon). */
  readonly pending?: "sending" | "uncertain";
  readonly proposalIds?: readonly string[];
  /** Formatted hidden context attached to a user message (for `⋯ → View sent context`). */
  readonly sentContext?: string;
  /** True while an assistant turn is streaming an unclosed `za-marks` / `<details>` proposal block. */
  readonly marksPendingStream?: boolean;
  /** Present on user rows eligible for T3 conversation-only rewind (edit/delete from here). */
  readonly rewind?: { readonly laterTurns: number };
  /** Proposed vault note parsed from a complete `za-note` block. */
  readonly noteProposal?: NotebookNoteProposal;
  /** True while an assistant turn is streaming an unclosed `za-note` / `<details>` proposal block. */
  readonly notePendingStream?: boolean;
}

export type Decision = "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel";

export interface AskQuestion {
  readonly id: string;
  readonly header: string;
  readonly question: string;
  readonly options: readonly { readonly label: string; readonly description?: string; readonly value: string }[];
  readonly multiSelect: boolean;
  readonly allowCustom: boolean;
  readonly required: boolean;
}

interface RequestBase {
  readonly requestId: string;
  readonly rowKey: RowKey;
  readonly status: "pending" | "resolved" | "cancelled" | "expired";
  /** false while not live-resumable or another client is resolving; show notActionableReason. */
  readonly actionable: boolean;
  readonly notActionableReason?: string;
  readonly resolvedWhere?: "zotero" | "elsewhere";
}
export type RequestCard =
  | (RequestBase & {
      readonly kind: "approval";
      readonly title: string;
      readonly detail?: string;
      /** The command is a zotero-cli annotation write (D4): warn, focus Decline. */
      readonly directWrite: boolean;
      readonly options: readonly { readonly decision: Decision; readonly label: string; readonly warning?: string }[];
      readonly feedbackAllowed: boolean;
      readonly resolvedDecision?: Decision;
    })
  | (RequestBase & {
      readonly kind: "question";
      readonly questions: readonly AskQuestion[];
      readonly dismissable: boolean;
      readonly answers?: Readonly<Record<string, readonly string[]>>;
    });

export type Answer =
  | { readonly decision: Decision; readonly feedback?: string }
  | { readonly answers: Readonly<Record<string, string | readonly string[]>> }
  | { readonly dismiss: true };

export interface OmittedAttachment {
  readonly id: string;
  readonly handoffId: string;
  readonly label: string;
  readonly kind: "area" | "image" | "selection" | "file";
  readonly pageLabel?: string;
  readonly fromLabel: string;
  readonly toLabel: string;
  readonly state: "omitted" | "queued" | "restored" | "unavailable";
  /** True when the reader previously dismissed this handoff's banner; feed divider can still reopen it. */
  readonly dismissed?: boolean;
}

export interface Anchor {
  readonly id: string;
  /** libraryID, itemKey, attachmentKey, pageIndex, pageLabel, annotationKey? */
  readonly ref: ZoteroRef;
  readonly kind: "selection" | "highlight" | "area" | "note";
  readonly label: string; // "Fig 3B · p.6"
  readonly color?: string;
  readonly quote?: string;
  /** The reader's own annotation comment, read-only, verbatim. */
  readonly readerComment?: string;
  readonly image?: { readonly mime: "image/png"; readonly data: string };
  /** Exchanges linked to this anchor plus rows with an explicit zotero:// link to its annotation key. */
  readonly rowKeys: readonly RowKey[];
  readonly state: "linked" | "orphaned" | "unlinked";
  readonly reason?: string;
}

export interface Correction {
  readonly originalKey: RowKey;
  readonly revisionKey: RowKey;
  readonly anchorId?: string;
  readonly by: "reader" | "reference";
}

export interface AgentMark {
  /** Proposal id: (threadId, sourceItemId, index) encoded. Stable across replays. */
  readonly id: string;
  readonly batchId: string; // = the proposing row
  readonly rowKey: RowKey;
  readonly anchorId?: string;
  readonly kind: "highlight" | "area" | "note";
  readonly ref: ZoteroRef; // attachment + page (+ annotationKey once written)
  readonly quote?: string;
  readonly comment?: string;
  readonly by: Attribution;
  readonly state: "proposed" | "writing" | "written" | "dismissed" | "undone" | "conflict";
  readonly reason?: string;
}

export interface MarkResult {
  readonly done: readonly string[];
  readonly skipped: readonly {
    readonly id: string;
    readonly reason: "edited" | "moved" | "missing" | "conflict" | "stale" | "invalid" | "unsupported";
  }[];
}

export interface ReadingView {
  readonly paperKey: PaperKey;
  readonly paperTitle: string;
  readonly threadId: string | null;
  readonly threadTitle?: string;
  readonly sync: Sync;
  readonly reconciling: boolean;
  readonly retryAt?: number; // epoch ms of next automatic reconnect
  readonly detail?: string;
  readonly canSend: boolean;
  readonly blockedReason?: string; // "Agent is working", "Offline — draft saved", "Thread archived in T3", …
  readonly runtimeMode: string | null;
  readonly configuredRuntimeMode?: string;
  readonly canSetRuntimeMode?: boolean;
  readonly draft: Draft;
  readonly events: readonly ChatEvent[];
  readonly meta: ReadonlyMap<string, RowMeta>;
  readonly hasMoreHistory: boolean;
  readonly providers: readonly ProviderChoice[];
  readonly selected: Target | null;
  readonly activeRunId: string | null;
  readonly requests: readonly RequestCard[];
  readonly omitted: readonly OmittedAttachment[];
  readonly anchors: readonly Anchor[];
  readonly corrections: readonly Correction[];
  readonly marks: readonly AgentMark[];
  readonly agentFilter: "on" | "off" | "unsupported";
}

export interface BackgroundRow {
  readonly paperKey: PaperKey;
  readonly title: string;
  readonly threadId: string;
  readonly state: "working" | "approval" | "ready" | "failed";
}

export interface ContractError {
  readonly code: "unsupported" | "offline" | "busy" | "stale" | "invalid" | "conflict";
  readonly message: string;
  readonly retryable: boolean;
}

export interface ReadingPort {
  /** Resolves the origin to its paper; opens no thread and writes nothing remote. */
  acquire(origin: ZoteroRef): Promise<PaperHandle>;
  background(cb: (rows: readonly BackgroundRow[]) => void): () => void;
  /** Focus (or open) that paper's reader tab. */
  openPaper(paperKey: PaperKey): Promise<void>;
  /** Reader context menu "Open discussion" on a mark. */
  onReveal(cb: (r: { readonly paperKey: PaperKey; readonly anchorId: string }) => void): () => void;
  /** PDF caption shortcut ("Ask about Fig N") attaches a rendered figure chip to the composer. */
  onAttachFigure?(cb: (event: { readonly paperKey: PaperKey; readonly chip: ContextChip }) => void): () => void;
  /** Cross-iframe drag fallback for Gecko 140 when custom MIME types are stripped on PDF-to-composer drops. */
  consumeDraggedFigure?(): DraggedFigure | null;
  /** Live highlighted figure or finished crop on the PDF (auto-attached only when t3AutoAttach is enabled). */
  onLiveFigure?(cb: (event: { readonly paperKey: PaperKey; readonly chip: ContextChip } | null) => void): () => void;
  /** Pointer-drag hover state when dragging a highlighted PDF figure/crop over the chat sidebar. */
  onFigureDragHover?(cb: (active: boolean) => void): () => void;
  /** Optional local Markdown vault lookup (hidden when unconfigured or in Trial profile). */
  lookupNotebook?(ref: ZoteroRef): Promise<NotebookLookupResult | null>;
  /** Write a proposed vault note into the configured review folder (never overwrites). */
  sendNoteToReview?(ref: ZoteroRef, proposal: NotebookNoteProposal): Promise<NotebookSendResult>;
  /** Format a clean Markdown copy of a proposed vault note for clipboard copy. */
  formatNoteMarkdown?(ref: ZoteroRef, proposal: NotebookNoteProposal): Promise<string>;
}

/** Bound to one PaperKey for life. Stale actions reject with ContractError{code:"stale"} and republish state. */
export interface PaperHandle {
  readonly paperKey: PaperKey;
  /** Called at once with the current view, then with each immutable replacement. */
  watch(cb: (view: ReadingView) => void): () => void;
  /** Debounced persistence; never awaited per keystroke. */
  draft(next: Draft): void;
  /** Exact outgoing text (routing prefix + quoted context + question) and chip summaries. */
  compose(intent: Intent): Promise<{ readonly text: string; readonly chips: readonly ChipSummary[] }>;
  /** First send launches the thread; later sends dispatch. Resolves when the user message is reconciled. */
  send(intent: Intent): Promise<{ readonly messageId: string; readonly threadId: string }>;
  retryDelivery(messageId: string): Promise<void>;
  abandon(messageId: string): Promise<void>;
  select(target: Target): Promise<void>;
  setRuntimeMode?(mode: T3RuntimeMode): Promise<void>;
  interrupt(runId: string): Promise<void>;
  respond(requestId: string, answer: Answer): Promise<void>;
  earlier(): Promise<void>;
  reconnect(): Promise<void>;
  openT3(): Promise<void>;
  reattach(omittedIds: readonly string[]): Promise<void>;
  dismissHandoff(handoffId: string): Promise<void>;
  relink(anchorId: string, annotationKey: string | null): Promise<void>;
  correct(edge: { readonly originalKey: RowKey; readonly revisionKey: RowKey }, on: boolean): Promise<void>;
  marks(action: "accept" | "dismiss" | "undo" | "flash", ids: readonly string[]): Promise<MarkResult>;
  agentFilter(on: boolean): Promise<void>;
  loadVisual?(ref: VisualRef): Promise<VisualData | null>;
  loadAttachment?(ref: {
    readonly messageId?: string;
    readonly slot?: number;
    readonly attachmentId?: string;
    readonly annotationKey?: string;
  }): Promise<AttachmentImage | null>;
  listFigures?(opts?: { readonly pageIndex?: number }): Promise<readonly FigureCandidate[]>;
  renderFigure?(candidate: {
    readonly pageIndex: number;
    readonly pageLabel: string;
    readonly label: string;
    readonly caption?: string;
    readonly rect: readonly [number, number, number, number];
  }): Promise<ContextChip>;
  rewind?(
    messageId: string,
    mode: "edit" | "delete",
  ): Promise<{ readonly text: string; readonly chips: readonly ContextChip[] } | void>;
  release(): void;
}
