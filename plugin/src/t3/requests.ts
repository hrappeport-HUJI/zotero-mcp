import type { Answer, Decision, RequestCard } from "./contracts.ts";
import type { Projection, Row } from "./projection.ts";
import { fault, type Args } from "./wire.ts";

const decisions = ["accept", "acceptForSession", "decline", "cancel"];
const directWritePattern = /\bzotero-cli\b[^\n;|&]*?\bannotations\b[^\n;|&]*?\b(create|update|delete|batch)\b/i;
function commandText(input: unknown): string {
  if (typeof input === "string") return input.replace(/\\\r?\n/g, " ");
  if (Array.isArray(input)) return input.map(commandText).join(" ");
  if (input && typeof input === "object") return Object.values(input).map(commandText).join(" ");
  return "";
}
export function requestCard(p: Projection, row: Row, rowKey: string, local = false): RequestCard | undefined {
  const i = row.item;
  if (!i.requestId || !["approval_request", "user_input_request"].includes(i.type)) return;
  const runtime = row.sourceThreadId === p.thread.id ? p.runtimeRequests.find((r) => r.id === i.requestId) : undefined;
  const cap = runtime?.responseCapability;
  const status = runtime?.status ?? (i.status === "completed" ? "resolved" : i.status === "cancelled" ? "cancelled" : "expired");
  const inWindow = p.visibleTurnItems.some(
    (r) => r.sourceThreadId === p.thread.id && r.sourceItemId === row.sourceItemId && r.item.requestId === i.requestId,
  );
  const reason =
    status !== "pending"
      ? "Request closed"
      : !inWindow
        ? "Request outside recent history. Open in T3"
        : cap?.type === "not_resumable"
          ? cap.reason || "Not resumable"
          : cap?.type !== "live" && cap?.type !== "message"
            ? "Review in T3"
            : undefined;
  const base = {
    requestId: i.requestId,
    rowKey,
    status,
    actionable: !reason,
    notActionableReason: reason,
    resolvedWhere: status === "pending" ? undefined : local ? ("zotero" as const) : ("elsewhere" as const),
  };
  if (i.type === "approval_request") {
    const detail = [i.prompt, i.reason, i.command].filter(Boolean).join("\n");
    const directWrite = [i.title, i.prompt, i.reason, i.command, i.input].some((part) => directWritePattern.test(commandText(part)));
    // T3 0.1.x ComposerPendingApprovalActions supplies these only when options are absent (Codex).
    const options = (
      i.options ?? [
        { decision: "decline", label: "Decline" },
        { decision: "cancel", label: "Cancel" },
        { decision: "accept", label: "Approve once" },
        { decision: "acceptForSession", label: "Allow for this session" },
      ]
    )
      .filter((o: any) => decisions.includes(o.decision) && !(directWrite && o.decision === "acceptForSession"))
      .map((o: any) => ({
        decision: o.decision as Decision,
        label: o.label,
        warning: o.warning,
      }));
    return {
      ...base,
      kind: "approval",
      title: i.title || "Approval requested",
      detail,
      directWrite,
      options,
      actionable: !reason && options.length > 0,
      notActionableReason: reason ?? (!options.length ? "Review in T3" : undefined),
      feedbackAllowed: cap?.type === "live" && !!cap.supportsFeedback,
      resolvedDecision: runtime?.decision,
    };
  }
  const questions = (i.questions ?? []).map((q: any) => ({
    id: q.id,
    header: q.header ?? "",
    question: q.question,
    multiSelect: !!q.multiSelect,
    allowCustom: q.allowCustomAnswer ?? !q.options?.length,
    required: q.required !== false,
    options: (q.options ?? []).map((o: any) => ({ label: o.label, description: o.description, value: o.value ?? o.label })),
  }));
  const raw = runtime?.answers ?? i.questionAnswer?.answers;
  const answers =
    raw &&
    Object.fromEntries(
      Object.entries(raw).map(([id, a]: [string, any]) => [
        id,
        typeof a === "string" ? [a] : Array.isArray(a) ? a : (a?.answers ?? []),
      ]),
    );
  return { ...base, kind: "question", questions, answers, dismissable: cap?.type === "message" };
}

// Both the controller and the child validate against the offered, still-live request.
export function response(card: RequestCard | undefined, value: Answer): Args {
  if (!card?.actionable || card.status !== "pending") throw fault("conflict", "Request is no longer available");
  const command = { type: "runtime-request.respond", requestId: card.requestId };
  const invalid = () => fault("invalid", "Use one of the offered responses");
  if (card.kind === "approval") {
    if (!("decision" in value)) throw invalid();
    if (value.decision === "acceptAlways") throw fault("unsupported", "Grant project-wide access in T3");
    if (!card.options.some((o) => o.decision === value.decision)) throw invalid();
    const feedback = value.feedback?.trim();
    if (feedback && (value.decision !== "decline" || !card.feedbackAllowed)) throw invalid();
    return { ...command, decision: value.decision, ...(feedback ? { feedback } : {}) };
  }
  if ("dismiss" in value && value.dismiss && card.dismissable) return { ...command, type: "thread.user-input.dismiss" };
  if (!("answers" in value) || Object.keys(value.answers).some((id) => !card.questions.some((q) => q.id === id))) throw invalid();
  for (const q of card.questions) {
    const a = value.answers[q.id];
    const list = a === undefined ? [] : typeof a === "string" ? [a] : a;
    if (
      !Array.isArray(list) ||
      (q.required && !list.length) ||
      (!q.multiSelect && list.length > 1) ||
      new Set(list).size !== list.length ||
      list.some((v) => typeof v !== "string" || !v.trim() || (!q.allowCustom && !q.options.some((o) => o.value === v)))
    )
      throw invalid();
  }
  return { ...command, answers: value.answers };
}
