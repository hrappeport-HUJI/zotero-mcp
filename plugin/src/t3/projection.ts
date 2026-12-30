// Fold visible rows only. Streaming changes replace their records without mutating prior views.
import type { ChatEvent, ChipSummary, ToolKind } from "../types.ts";
import { requestCard } from "./requests.ts";
import { renderedPage } from "./visual.ts";
import type { RequestCard, Decision, Attribution, RowMeta, Sync, Target } from "./contracts.ts";
import { margins, stripMarksBlock, type MarginRow } from "./marks.ts";
import { stripNoteBlock } from "./note-proposal.ts";
import type { Origin, Paper, Pending, Sent } from "./papers.ts";
import { type T3RuntimeConfig, type Attachment, type Args } from "./wire.ts";

interface Item {
  id: string;
  type: string;
  runId?: string | null;
  providerTurnId?: string | null;
  updatedAt: string;
  messageId?: string;
  requestId?: string;
  status: string;
  title?: string;
  text?: string;
  [k: string]: any; // variant-specific display fields, including unknown future item types
}
export interface Row {
  position: number;
  sourceThreadId: string;
  sourceItemId: string;
  item: Item;
}
interface Message {
  id: string;
  text: string;
  role: string;
  attachments?: Attachment[];
  context?: unknown;
  streaming?: boolean;
  updatedAt?: string;
  runId?: string;
}
interface Run {
  id: string;
  status: string;
  userMessageId?: string;
  ordinal?: number;
  activeAttemptId?: string | null;
  contextHandoffId?: string | null;
  freshContext?: boolean;
  providerInstanceId?: string;
  modelSelection?: Target;
}
export interface Projection {
  thread: {
    id: string;
    projectId: string;
    title: string;
    runtimeMode: string;
    modelSelection: Target;
    activeProviderThreadId?: string | null;
    rollbackRequestId?: string;
    rollbackFailure?: { requestId: string; message: string } | null;
    archivedAt?: string | null;
    deletedAt?: string | null;
  };
  visibleTurnItems: Row[];
  messages: Message[];
  runs: Run[];
  runtimeRequests: {
    id: string;
    status: RequestCard["status"];
    decision?: Decision;
    answers?: Record<string, unknown>;
    responseCapability?: { type: string; reason?: string; supportsFeedback?: boolean };
  }[];
  plans?: { id: string; kind: string; status: string; markdown: string }[];
  turnItems?: Item[];
  contextHandoffs?: {
    id: string;
    targetRunId: string;
    status?: string;
    transferId?: string;
    coveredRunOrdinals?: { from: number; to: number };
    history?: { omittedItemIds?: string[] };
    delivery?: { status?: string; omittedItemIds?: string[] };
  }[];
  contextTransfers?: {
    id: string;
    targetRunId?: string;
    sourceProviderInstanceId?: string;
    targetProviderInstanceId?: string;
    status: string;
    resolution?: { strategy: string; contextHandoffId?: string };
  }[];
  checkpointScopes?: {
    id: string;
    repositoryPath?: string | null;
    kind?: string;
  }[];
  checkpoints?: {
    id: string;
    scopeId: string;
    ordinalWithinScope: number;
    appRunOrdinal?: number | null;
    status: string;
    conversationOnly?: true;
  }[];
  providerThreads?: { id: string; driver: string; providerInstanceId: string; providerSessionId?: string | null }[];
  providerTurns?: { id: string; model?: string | null; runAttemptId?: string; providerThreadId?: string }[];
  attempts?: { id: string; driver?: string; runId: string; providerInstanceId?: string; providerThreadId?: string; providerTurnId?: string | null }[];
}
export interface Snapshot {
  projection: Projection;
  snapshotSequence: number;
  hasMoreHistory: boolean;
  historyCursor: string | null;
}
export interface Page {
  items: Row[];
  messages?: Message[];
  nextCursor: string | null;
  hasMoreHistory: boolean;
}
export const rowKey = (config: Pick<T3RuntimeConfig, "environmentId">, threadId: string, r: Row) =>
  JSON.stringify([config.environmentId, threadId, r.sourceThreadId, r.sourceItemId]);
function ordered(rows: Row[]) {
  return [...rows].sort((a, b) => a.position - b.position);
}
export function visible(s: Snapshot, pages: readonly Page[], config: Pick<T3RuntimeConfig, "environmentId"> = { environmentId: "" }) {
  const rows = new Map<string, Row>();
  // Do not sort across windows. Positions start over on every page.
  for (const window of [...pages]
    .reverse()
    .map((p) => p.items)
    .concat([s.projection.visibleTurnItems])) {
    for (const r of ordered(window)) rows.set(rowKey(config, s.projection.thread.id, r), r);
  }
  return rows;
}
export function confirmed(s: Snapshot, pages: readonly Page[], id: string) {
  const p = s.projection;
  const matches = (r: Row) => r.item.type === "user_message" && r.item.messageId === id;
  return (
    p.messages.some((m) => m.id === id && m.role === "user") ||
    p.runs.some((r) => r.userMessageId === id) ||
    p.visibleTurnItems.some(matches) ||
    pages.some((h) => h.items.some(matches) || h.messages?.some((m) => m.id === id && m.role === "user"))
  );
}
function question(text: string, prefixLength = 0) {
  // Local chips already render the quotes. Older native sends recorded zero and only prefixed the link.
  return prefixLength > 0 ? text.slice(prefixLength) : stripContextPrefix(text);
}
function stripContextPrefix(text: string) {
  return text.replace(/^\[[^\]]+\]\(t3-context:\/\/v1\/zotero\/[^)]+\)\s*\n+/, "");
}

function nonemptyContext(context: unknown) {
  if (context && typeof context === "object" && "records" in context && Array.isArray(context.records) && !context.records.length)
    return undefined;
  return context;
}
function formatContext(context: unknown, local?: Sent) {
  if (context != null) return JSON.stringify(context, null, 2);
  if (!local?.contextJson) return;
  try {
    return JSON.stringify(JSON.parse(local.contextJson), null, 2);
  } catch {
    return local.contextJson;
  }
}

export function imageSlots(sent: Sent) {
  return sent.imageSlots ?? sent.chips.flatMap((c, n) => c.kind === "image" || c.kind === "area" ? [n] : []);
}

function summaries(local: Sent | undefined, files: Attachment[]): ChipSummary[] {
  if (!local) return files.map((a, slot) => ({
    id: a.id,
    label: a.name,
    kind: a.type === "image" ? "image" : "item",
    ref: { libraryID: 1 },
    attachmentId: a.id,
    slot,
  }));
  const chips = [...local.chips];
  imageSlots(local).forEach((n, slot) => {
    const chip = chips[n];
    if (chip) chips[n] = { ...chip, slot, attachmentId: (local.attachments ?? files)[slot]?.id };
  });
  return chips;
}

function workspacePrep(r: Row) {
  const i = r.item;
  // Codex emits a synthetic native item, including when its title changes to "Workspace ready".
  if (i.type !== "command_execution") return false;
  if ([r.sourceItemId, i.id].some((id) => /^turn-item:provider:codex:native-item:workspace-preparation(?:%3A|:)/i.test(id)))
    return true;
  // Flattened history can omit the native ID. Require the entire synthetic result.
  return i.createdBy == null && i.creationSource == null && i.title === "Workspace ready" &&
    (i.commandInput ?? i.input) === "Preparing workspace" &&
    (i.commandOutput ?? i.output) === "Workspace preparation completed.";
}

export function pendingText(q: Pending): string {
  const m = q.kind === "send" ? q.payload : (q.payload.initialMessage as Args);
  return question(m.text as string, q.prefixLength);
}
function display(value: unknown): string {
  if (value == null) return "";
  return (typeof value === "string" ? value : JSON.stringify(value)).slice(0, 16000);
}
function attribution(p: Projection, item: Item, run?: Run): Attribution {
  const turn = p.providerTurns?.find((t) => t.id === item.providerTurnId);
  const reported = turn?.model;
  const attempt = p.attempts?.find((a) => (turn?.runAttemptId ? a.id === turn.runAttemptId : a.runId === run?.id));
  const provider = p.providerThreads?.find(
    (t) => t.id === (turn?.providerThreadId ?? attempt?.providerThreadId ?? item.providerThreadId),
  );
  const target = run?.modelSelection;
  const effort = target?.options?.find((o) => ["reasoningEffort", "effort", "thought_level"].includes(o.id))?.value;
  return {
    instanceId:
      provider?.providerInstanceId ?? attempt?.providerInstanceId ?? run?.providerInstanceId ?? target?.instanceId ?? null,
    driver: provider?.driver ?? attempt?.driver ?? null,
    model: reported ?? target?.model ?? null,
    effort: typeof effort === "string" ? effort : undefined,
    basis: reported ? "reported" : target ? "requested" : "unknown",
  };
}
function work(i: Item, turn: string, key: string, text: string): ChatEvent {
  const status =
    i.status === "completed"
      ? "done"
      : ["running", "waiting"].includes(i.status)
        ? "running"
        : ["idle", "pending"].includes(i.status)
          ? "pending"
          : "failed";
  const tool = (kind: ToolKind, name: string, input?: unknown, output?: unknown): ChatEvent => ({
    t: "tool",
    turn,
    id: key,
    title: i.title || name,
    kind,
    status: i.outputIndicatesFailure ? "failed" : status,
    input: display(input),
    output: display(output),
    name,
  });
  const notice = (message: string, level: "info" | "warn" | "error" = "info"): ChatEvent => ({ t: "notice", level, message });
  switch (i.type) {
    case "assistant_message":
      return { t: "text", turn, delta: text };
    case "reasoning":
      return { t: "thought", turn, delta: text };
    case "command_execution":
      return tool(
        "execute",
        i.description || "Command",
        i.input,
        [display(i.output), i.exitCode == null ? "" : "Exit " + i.exitCode].filter(Boolean).join("\n"),
      );
    case "file_change":
      return tool(
        i.operation === "delete" ? "delete" : i.operation === "move" ? "move" : "edit",
        i.fileName || "File change",
        i.oldStr,
        i.diffStr ?? i.newStr,
      );
    case "dynamic_tool":
      return tool("other", i.toolName || "Tool", i.input, i.output);
    case "file_search":
      return tool("search", "File search", i.pattern, i.results);
    case "web_search":
      return tool("fetch", "Web search", i.patterns, i.results);
    case "approval_request":
      return {
        t: "permission",
        turn,
        id: i.requestId ?? key,
        kind: "other",
        title: i.title || "Review in T3",
        input: display(i.prompt ?? i.reason),
        options: [],
        resolved: i.status === "completed" ? "Resolved in T3" : undefined,
      };
    case "user_input_request":
      return tool("other", "Question in T3", i.questions, i.questionAnswer);
    case "proposed_plan":
      return { t: "text", turn, delta: display(i.markdown) };
    case "todo_list":
      return {
        t: "plan",
        turn,
        entries: (i.steps ?? []).map((s: any) => ({
          content: display(s.text),
          status: s.status === "running" ? "in_progress" : s.status === "completed" ? "completed" : "pending",
        })),
      };
    case "checkpoint":
      return tool("read", "Checkpoint", i.filesTotal ?? i.files?.length);
    case "run_interrupt_request":
    case "run_interrupt_result":
      return notice(display(i.message));
    case "system_notice":
      return notice(display(i.message), i.level === "info" || i.level === "error" ? i.level : "warn");
    case "error":
      return notice(display(i.failure?.message) || "T3 run failed", "error");
    case "compaction":
      return { ...notice("Context compacted"), compacted: true } as ChatEvent;
    case "notification":
      return notice([display(i.summary), display(i.detail)].filter(Boolean).join("\n"));
    case "fork":
      return notice("Thread forked in T3");
    case "thread_created":
      return notice("Related thread created in T3");
    case "subagent":
      return tool("other", "Subagent", i.prompt, i.result);
    case "secret_request":
      return notice("Secret request · review in T3", "warn");
    case "link_request":
      return notice("Connection request · review in T3", "warn");
    case "feedback_request":
      return notice("Feedback request · review in T3");
    case "handoff_request":
      return notice("Environment handoff · review in T3", "warn");
    default:
      return notice("Unsupported T3 item · " + display(i.type), "warn");
  }
}
const ASSISTANT_ITEM_TYPES = new Set([
  "assistant_message",
  "reasoning",
  "command_execution",
  "file_change",
  "dynamic_tool",
  "file_search",
  "web_search",
  "approval_request",
  "user_input_request",
  "proposed_plan",
  "todo_list",
  "subagent",
]);

export interface RewindTarget {
  readonly runId: string;
  readonly scopeId: string;
  readonly checkpointId: string;
  readonly targetOrdinal: number;
  readonly laterTurns: number;
}
const LIVE_RUN = new Set(["queued", "preparing", "starting", "running", "waiting"]);
const TERMINAL_RUN = new Set(["completed", "interrupted", "failed", "cancelled"]);
function providerTurnForRun(p: Projection, run: Run) {
  if (run.activeAttemptId === null) return undefined;
  if (run.activeAttemptId) {
    const direct = p.providerTurns?.find((t) => t.runAttemptId === run.activeAttemptId);
    if (direct) return direct;
    const attempt = p.attempts?.find((a) => a.id === run.activeAttemptId);
    return attempt?.providerTurnId ? p.providerTurns?.find((t) => t.id === attempt.providerTurnId) : undefined;
  }
  const attempt = p.attempts?.find((a) => a.runId === run.id);
  if (!attempt) return undefined;
  return p.providerTurns?.find((t) => t.runAttemptId === attempt.id || (!!attempt.providerTurnId && t.id === attempt.providerTurnId));
}
export function rewindTarget(p: Projection, messageId: string): RewindTarget | null {
  if (
    p.thread.archivedAt ||
    p.thread.deletedAt ||
    p.runs.some((r) => LIVE_RUN.has(r.status)) ||
    p.runtimeRequests.some((r) => r.status === "pending")
  )
    return null;
  const activeThread = p.providerThreads?.find((t) => t.id === p.thread.activeProviderThreadId);
  if (!activeThread?.providerSessionId || activeThread.providerInstanceId !== p.thread.modelSelection.instanceId)
    return null;
  const run = p.runs.find((r) => r.userMessageId === messageId && r.status !== "rolled_back");
  if (!run || !TERMINAL_RUN.has(run.status) || !Number.isInteger(run.ordinal) || run.ordinal! < 1) return null;
  const targetOrdinal = run.ordinal! - 1;
  const scopes = new Map((p.checkpointScopes ?? []).map((s) => [s.id, s]));
  const cp = (p.checkpoints ?? []).find((c) => {
    if (!["ready", "missing", "error"].includes(c.status)) return false;
    if ((c.appRunOrdinal ?? c.ordinalWithinScope) !== targetOrdinal) return false;
    const scope = scopes.get(c.scopeId);
    return !!scope && typeof scope.repositoryPath !== "string";
  });
  if (!cp) return null;
  if (cp.conversationOnly === true) {
    if (
      !run.contextHandoffId ||
      !p.contextHandoffs?.some((h) => h.id === run.contextHandoffId && h.delivery?.status === "inline")
    )
      return null;
  } else if (targetOrdinal > 0) {
    const prevRun = p.runs.find((r) => r.ordinal === targetOrdinal && r.status !== "rolled_back");
    if (!prevRun) return null;
    if (providerTurnForRun(p, prevRun)?.providerThreadId !== activeThread.id) return null;
  }
  const laterTurns = p.runs.filter(
    (r) => typeof r.ordinal === "number" && r.ordinal > run.ordinal! && TERMINAL_RUN.has(r.status),
  ).length;
  return { runId: run.id, scopeId: cp.scopeId, checkpointId: cp.id, targetOrdinal, laterTurns };
}

export function project(
  config: T3RuntimeConfig,
  snapshot: Snapshot | null,
  pages: readonly Page[],
  paper: Paper,
  sending = false,
  origin?: Origin,
  canRewind = !sending,
) {
  const rows: MarginRow[] = [];
  const p = snapshot?.projection;
  const events: ChatEvent[] = [],
    meta = new Map<string, RowMeta>();
  const hiddenMarks: Extract<ChatEvent, { t: "text" }>[] = [];
  const requests: RequestCard[] = [];
  const runs = new Map(p?.runs.map((r) => [r.id, r]));
  const active =
    p?.runs.find((r) => ["preparing", "starting", "running", "waiting"].includes(r.status)) ??
    p?.runs.find((r) => r.status === "queued");
  const approval = p?.runtimeRequests.some((r) => r.status === "pending");
  const sync: Sync = approval ? "approval" : active ? "working" : p ? "synced" : "idle";
  const messages = new Map<string, Message>();
  for (const m of [...pages.flatMap((h) => h.messages ?? []), ...(p?.messages ?? [])]) {
    const prev = messages.get(m.id);
    messages.set(m.id, {
      ...m, context: nonemptyContext(m.context) ?? prev?.context,
      attachments: m.attachments?.length ? m.attachments : prev?.attachments,
    });
  }
  const handoffIds = new Map(p?.contextHandoffs?.map((h) => [h.targetRunId, h.id]));
  const shownHandoffs = new Set<string>();
  const seen = new Set<string>(),
    pending = paper.pending;
  const visibleRows = snapshot && p ? [...visible(snapshot, pages, config)] : [];
  const isLocalMsg = (mid: string | undefined) => !!mid && (mid in paper.sent || pending?.messageId === mid);
  const zoteroRuns = new Set<string>();
  const runsWithAssistant = new Set<string>();
  if (p) {
    for (const r of p.runs) if (isLocalMsg(r.userMessageId)) zoteroRuns.add(r.id);
    for (const s of Object.values(paper.sent)) if (s.runId) zoteroRuns.add(s.runId);
    for (const [, r] of visibleRows) {
      const item = r.item;
      if (item.type === "user_message" && isLocalMsg(item.messageId) && item.runId) zoteroRuns.add(item.runId);
      if (item.type === "handoff" && item.runId && item.contextHandoffId) handoffIds.set(item.runId, item.contextHandoffId);
      if (item.runId && runs.get(item.runId)?.status !== "rolled_back" && ASSISTANT_ITEM_TYPES.has(item.type) && !workspacePrep(r))
        runsWithAssistant.add(item.runId);
    }
  }
  let tail: { turn: string; run?: Run; runId?: string | null; source: string; answered: boolean } | undefined;
  let notices = 0;
  function finish(last = false) {
    if (!tail) return;
    const { turn, run } = tail;
    if (last && active && run === active) return;
    const stop =
      run?.status === "failed" ? "error" : ["interrupted", "cancelled"].includes(run?.status ?? "") ? "cancelled" : "end_turn";
    events.push({ t: "turn_end", turn, stop });
    tail = undefined;
  }
  if (snapshot && p)
    for (const [key, r] of visibleRows) {
      const i = r.item,
        id = i.messageId,
        run = runs.get(i.runId ?? "");
      if (run?.status === "rolled_back" || (id && seen.has(id))) continue;
      if (id) seen.add(id);
      const local = id ? paper.sent[id] ?? (pending?.messageId === id ? pending : undefined) : undefined;
      const message = id ? messages.get(id) : undefined;
      const raw = i.text ?? message?.text ?? "";
      const text = i.type === "user_message" ? question(raw, local?.prefixLength) : raw;
      const streaming = !!(i.streaming || message?.streaming || i.status === "running");
      const stripped = i.type === "assistant_message" ? stripMarksBlock(raw, streaming) : undefined;
      const visibleNote = i.type === "assistant_message" ? stripNoteBlock(stripped?.text ?? raw, streaming) : undefined;
      // A single disclosure can contain both fences. Count every note in the original reply
      // even when stripping marks removed that whole disclosure from the visible text.
      const strippedNote = stripped && stripped.text !== raw && raw.includes("za-note") && /<details/i.test(raw)
        ? stripNoteBlock(raw, streaming) : visibleNote;
      const card = requestCard(p, r, key, !!(i.requestId && paper.responses?.includes(i.requestId)));
      if (card) requests.push(card);
      const rowOrigin: RowMeta["origin"] =
        i.type === "user_message"
          ? local
            ? "zotero"
            : "elsewhere"
          : local || (i.runId && zoteroRuns.has(i.runId))
            ? "zotero"
            : "elsewhere";
      const handoffId = i.contextHandoffId ?? run?.contextHandoffId ?? handoffIds.get(i.runId ?? "");
      const firstInRun = (i.type === "user_message" || ASSISTANT_ITEM_TYPES.has(i.type)) && !workspacePrep(r);
      const divider = handoffId && firstInRun && !shownHandoffs.has(handoffId);
      if (divider) shownHandoffs.add(handoffId);
      const rw =
        i.type === "user_message" && id && canRewind && !pending && !active && !approval
          ? rewindTarget(p, id)
          : null;
      const page = r.sourceThreadId === p.thread.id ? renderedPage(p.thread.id, i) : undefined;
      const pictures = i.type === "assistant_message" && r.sourceThreadId === p.thread.id && !streaming
        ? (i.attachments?.length ? i.attachments as Attachment[] : message?.attachments ?? [])
          .filter(a => a.type === "image").map(a => ({ attachmentId: a.id, title: a.name }))
        : [];
      const m: RowMeta = {
        ...(page ? { visuals: [page] } : pictures.length ? { visuals: pictures } : {}),
        handoffId: i.type === "handoff" || divider ? handoffId : undefined,
        sentContext: i.type === "user_message" ? formatContext(nonemptyContext(i.context) ?? message?.context, local) : undefined,
        marksPendingStream: stripped?.hasIncompleteBlock || undefined,
        notePendingStream: strippedNote?.hasIncompleteBlock || undefined,
        noteProposal: !streaming && strippedNote?.proposal ? strippedNote.proposal : undefined,
        ...(rw ? { rewind: { laterTurns: rw.laterTurns } } : {}),
        key,
        at: i.updatedAt,
        origin: rowOrigin,
        messageId: id,
        requestId: i.requestId,
        runId: i.runId ?? undefined,
        anchorIds: [],
        attribution: attribution(p, i, run),
      };
      meta.set(key, m);
      if (
        i.type === "checkpoint" || i.type === "handoff" || workspacePrep(r) ||
        i.type === "run_interrupt_request" ||
        (i.type === "run_interrupt_result" && i.runId && runsWithAssistant.has(i.runId))
      )
        continue;
      if (origin && r.sourceThreadId === p.thread.id && (i.type === "user_message" || i.type === "assistant_message")) {
        const user = i.type === "user_message";
        const sent = user && local ? local : undefined;
        rows.push({
          key,
          id: r.sourceItemId,
          role: user ? "user" : "assistant",
          runId: i.runId ?? sent?.runId ?? (user ? p.runs.find((run) => run.userMessageId === id)?.id : undefined),
          text,
          messageId: id,
          by: m.attribution!,
          complete: i.status === "completed" && !i.streaming && !(id && messages.get(id)?.streaming),
          anchorIds: sent?.anchorIds ?? [],
        });
      }
      if (i.type === "user_message" && id) {
        finish();
        const chips = summaries(local, i.attachments?.length ? i.attachments : message?.attachments ?? []);
        events.push({ t: "user", id, text, chips });
        meta.set(id, m);
        continue;
      }
      // Keep pre-answer tools and the first reply in one bubble. A second answer starts a new segment.
      if (
        tail &&
        (tail.runId !== i.runId || tail.source !== r.sourceThreadId || (tail.answered && i.type === "assistant_message"))
      )
        finish();
      const turn = tail?.turn ?? JSON.stringify([r.sourceThreadId, i.runId ?? key, key]);
      const ev = work(i, turn, key, visibleNote?.text ?? text);
      if (ev.t === "permission" && card?.kind === "approval") {
        ev.options = card.options.map((o) => ({
          id: o.decision,
          name: o.label,
          kind: o.decision.startsWith("accept") ? "allow_once" : "reject_once",
        }));
        ev.resolved = card.status === "pending" ? undefined : (card.resolvedDecision ?? card.status);
      }
      if (ev.t === "notice") {
        finish();
        meta.set("notice-" + ++notices, m);
      } else {
        if (!tail) {
          tail = { turn, run, runId: i.runId, source: r.sourceThreadId, answered: false };
          meta.set(turn, m);
          events.push({ t: "turn_start", turn });
        }
        if (ev.t === "text") {
          tail.answered = true;
          if (origin && r.sourceThreadId === p.thread.id && !streaming && i.status === "completed" && stripped && stripped.text !== raw)
            hiddenMarks.push(ev);
          if (!streaming && i.status === "completed" && strippedNote?.hadBlock && !strippedNote.proposal)
            ev.delta += (ev.delta ? "\n\n" : "") + "Could not parse the suggested vault note.";
          const handoffId = meta.get(turn)?.handoffId;
          meta.set(turn, handoffId ? { ...m, handoffId } : m);
        }
      }
      if ("id" in ev) meta.set(ev.id, m);
      events.push(ev);
    }
  const optimistic = pending && !(snapshot && confirmed(snapshot, pages, pending.messageId));
  finish(!optimistic);
  if (optimistic && pending) {
    const id = pending.messageId;
    events.push({ t: "user", id, text: pendingText(pending), chips: summaries(pending, []) });
    meta.set(id, {
      key: JSON.stringify([config.environmentId, pending.threadId, pending.threadId, id]),
      messageId: id,
      origin: "zotero",
      anchorIds: pending.anchorIds ?? [],
      at: pending.at,
      pending: sending ? "sending" : "uncertain",
      sentContext: formatContext(undefined, pending),
    });
  }
  const hasMoreHistory = (pages.at(-1) ?? snapshot)?.hasMoreHistory ?? false;
  const sidecars = origin && p
    ? margins(origin, p.thread.id, rows, paper, meta, hasMoreHistory)
    : { anchors: paper.anchors ?? [], corrections: paper.corrections ?? [], marks: [] };
  for (const ev of hiddenMarks) {
    if (!meta.get(ev.turn)?.proposalIds?.length)
      ev.delta += (ev.delta ? "\n\n" : "") + "No valid PDF marks were found in this reply.";
  }
  return {
    ...sidecars,
    events,
    requests,
    meta,
    activeRunId: active?.id ?? null,
    sync,
    runtimeMode: p?.thread.runtimeMode ?? null,
    hasMoreHistory,
  };
}

interface Delta {
  sequence: number;
  target: "message" | "turn-item" | "plan";
  id: string;
  chunk: string;
  offset: number;
  occurredAt: string;
  updatedAt?: string;
  mirrorItemId?: string;
  mirrorUpdatedAt?: string;
  done?: true;
}

/** String.length is the protocol's UTF-16 offset. Commit the record and its mirror together. */
export function appendDelta(base: Snapshot, d: Delta): Snapshot | null {
  if (d.sequence <= base.snapshotSequence) return base;
  if (!Number.isSafeInteger(d.sequence) || typeof d.chunk !== "string" || typeof d.id !== "string") return null;
  const p = { ...base.projection };
  const fits = (s: unknown) => typeof s === "string" && s.length === d.offset;
  const time = d.updatedAt ?? d.occurredAt;
  if (d.target === "message") {
    const m = p.messages.find((m) => m.id === d.id);
    if (!m?.streaming || !fits(m.text)) return null;
    p.messages = p.messages.map((x) => (x === m ? { ...m, text: m.text + d.chunk, updatedAt: time, streaming: !d.done } : x));
  } else if (d.target === "plan") {
    const plan = p.plans?.find((x) => x.id === d.id);
    if (!plan || plan.kind !== "proposed_plan" || !["draft", "active"].includes(plan.status) || !fits(plan.markdown)) return null;
    p.plans = p.plans!.map((x) => (x === plan ? { ...plan, markdown: plan.markdown + d.chunk } : x));
  } else if (d.target !== "turn-item") return null;
  const id = d.target === "turn-item" ? d.id : d.mirrorItemId;
  if (id !== undefined) {
    const local = (r: Row) => r.sourceThreadId === p.thread.id && r.sourceItemId === id;
    const visible = p.visibleTurnItems.find(local);
    const item = p.turnItems?.find((i) => i.id === id) ?? visible?.item;
    if (
      !item ||
      !item.streaming ||
      item.status !== "running" ||
      !["assistant_message", "reasoning", "proposed_plan"].includes(item.type)
    )
      return null;
    if (d.target === "message" && (item.type !== "assistant_message" || item.messageId !== d.id)) return null;
    if (d.target === "plan" && (item.type !== "proposed_plan" || item.planId !== d.id)) return null;
    const field = item.type === "proposed_plan" ? "markdown" : "text";
    if (!fits(item[field]) || (visible && visible.item[field] !== item[field])) return null;
    const updatedAt = d.mirrorUpdatedAt ?? time;
    const next = {
      ...item,
      [field]: item[field] + d.chunk,
      updatedAt,
      ...(d.done ? { status: "completed", streaming: false, completedAt: updatedAt } : {}),
    };
    if (p.turnItems) p.turnItems = p.turnItems.map((i) => (i === item ? next : i));
    p.visibleTurnItems = p.visibleTurnItems.map((r) => (local(r) ? { ...r, item: next } : r));
  }
  return { ...base, projection: p, snapshotSequence: d.sequence };
}

export function claims(snapshot: Snapshot, pages: Page[], q: Pending) {
  const id = q.messageId;
  const items = [...snapshot.projection.visibleTurnItems, ...pages.flatMap((h) => h.items)];
  const row = items.find((r) => r.sourceThreadId === q.threadId && r.item.messageId === id && r.item.type === "user_message");
  const m = [...snapshot.projection.messages, ...pages.flatMap((h) => h.messages ?? [])].find(
    (m) => m.id === id && m.role === "user",
  );
  const found: Attachment[] | undefined = m?.attachments?.length ? m.attachments : row?.item.attachments;
  const sent = q.kind === "launch" ? (q.payload.initialMessage as Args) : q.payload;
  const expected = (sent.attachments ?? []) as Attachment[];
  if (
    expected.length &&
    (!found ||
      found.length !== expected.length ||
      expected.some((a, i) => {
        const b = found[i];
        return !b || !b.id || b.name !== a.name || b.type !== a.type || b.sizeBytes !== a.sizeBytes || b.mimeType !== a.mimeType;
      }))
  )
    return null;
  // Persist only durable metadata. T3 can add transient URL fields to a snapshot.
  return (found ?? []).map(({ id, name, type, sizeBytes, mimeType }) => ({ id, name, type, sizeBytes, mimeType }));
}
