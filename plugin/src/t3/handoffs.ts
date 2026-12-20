import type { ChipSummary } from "../types.ts";
import type { Handoff, Missing, Paper, Pending } from "./papers.ts";
import { visible, type Page, type Snapshot } from "./projection.ts";
import type { Attachment } from "./wire.ts";

export const sourceKey = (message: string, slot: number) => JSON.stringify([message, slot]);

// A picker change by itself says nothing about what was transferred. Reconstruct portable
// boundaries from the authoritative records, also when the divider is outside the window.
export function handoffs(s: Snapshot, pages: Page[], paper: Paper) {
  const p = s.projection;
  const rows = [...visible(s, pages).values()].filter((r) => r.sourceThreadId === p.thread.id);
  const dividers = rows.filter((r) => r.item.type === "handoff");
  const result = { ...paper.handoffs };
  const ids = new Set([
    ...dividers.map((r) => r.item.contextHandoffId),
    ...(p.contextHandoffs ?? []).map((h) => h.id),
    ...(p.contextTransfers ?? []).map((t) => t.resolution?.contextHandoffId),
    ...p.runs.map((r) => r.contextHandoffId),
  ]);
  for (const id of ids) {
    if (typeof id !== "string" || !id) continue;
    const h = p.contextHandoffs?.find((h) => h.id === id);
    const divider = dividers.find((r) => r.item.contextHandoffId === id);
    const i = divider?.item;
    const transfer = p.contextTransfers?.find((t) => t.resolution?.contextHandoffId === id || t.id === h?.transferId);
    if (
      transfer?.status === "resolved_native" ||
      transfer?.resolution?.strategy === "native_fork" ||
      h?.status === "failed" ||
      h?.status === "superseded" ||
      i?.strategy === "native_fork"
    ) {
      delete result[id];
      continue;
    }
    const targetRunId = h?.targetRunId ?? transfer?.targetRunId ?? p.runs.find((r) => r.contextHandoffId === id)?.id ?? i?.runId;
    const run = p.runs.find((r) => r.id === targetRunId);
    const to =
      i?.toProviderInstanceId ?? transfer?.targetProviderInstanceId ?? run?.providerInstanceId ?? run?.modelSelection?.instanceId;
    const earlier = p.runs.filter((r) => run?.ordinal && r.ordinal && r.ordinal < run.ordinal);
    const from =
      i?.fromProviderInstanceIds?.find((x: string) => x !== to) ??
      transfer?.sourceProviderInstanceId ??
      earlier.at(-1)?.providerInstanceId ??
      earlier.at(-1)?.modelSelection?.instanceId;
    if (!from || !to || from === to) continue;
    const previous = Object.hasOwn(result, id) ? result[id] : undefined;
    const coverage = h?.coveredRunOrdinals;
    const reset = earlier
      .filter((r) => r.freshContext || rows.some((row) => row.item.runId === r.id && row.item.freshContext))
      .reduce((n, r) => Math.max(n, r.ordinal ?? 0), 0);
    const omitted = [...(previous?.omitted ?? [])];
    const add = (message: string, slot: number, a?: Attachment, chip?: ChipSummary) => {
      const key = sourceKey(message, slot);
      if (omitted.some((o) => o.sourceKey === key)) return;
      const kind = chip?.kind === "area" ? "area" : chip?.kind === "selection" ? "selection" : a?.type === "file" ? "file" : "image";
      omitted.push({
        id: JSON.stringify([id, key]),
        handoffId: id,
        sourceKey: key,
        slot,
        chip,
        kind,
        label: chip?.label ?? a?.name ?? "Attachment",
        pageLabel: chip?.ref.pageLabel,
        fromLabel: from,
        toLabel: to,
        state: "omitted",
      });
    };
    const omittedItems = new Set([...(h?.history?.omittedItemIds ?? []), ...(h?.delivery?.omittedItemIds ?? [])]);
    const index = (message: string, runId: string | undefined, attachments: readonly Attachment[], rowIndex = -1) => {
      if (!message || (targetRunId && runId === targetRunId)) return;
      const source = p.runs.find((r) => r.id === runId || r.userMessageId === message);
      if (source?.status === "rolled_back" || (source?.id === targetRunId && targetRunId)) return;
      if (source?.ordinal && run?.ordinal) {
        if (source.ordinal >= run.ordinal || source.ordinal < reset) return;
        if (
          coverage &&
          (source.ordinal < coverage.from || source.ordinal > coverage.to) &&
          !omittedItems.has(rows[rowIndex]?.sourceItemId ?? "")
        )
          return;
      } else if (rowIndex < 0 || !divider || rowIndex >= rows.indexOf(divider)) return;
      const sent = paper.sent[message];
      const images = sent?.imageSlots?.map((n) => sent.chips[n]) ?? sent?.chips.filter((c) => c.kind === "area" || c.kind === "image");
      attachments.forEach((a, n) => add(message, n, a, images?.[n]));
      const row = rows[rowIndex];
      if (row && omittedItems.has(row.sourceItemId))
        sent?.chips.forEach((c, n) => {
          if (c.kind === "selection" && c.text) add(message, -n - 1, undefined, c);
        });
    };
    rows.forEach(({ item: i }, n) => {
      if (i.type === "user_message" && i.messageId) index(i.messageId, i.runId ?? undefined, i.attachments ?? [], n);
      if (i.type === "user_input_request" && i.requestId) {
        const files = Object.values(i.questionAnswer?.attachmentsByQuestionId ?? {}).flat() as Attachment[];
        index(i.requestId, i.runId ?? undefined, files, n);
      }
    });
    for (const m of p.messages) if (m.role === "user" && m.attachments?.length) index(m.id, m.runId, m.attachments);
    for (const [mid, sent] of Object.entries(paper.sent)) if (sent.attachments?.length) index(mid, sent.runId, sent.attachments);
    result[id] = { targetRunId: targetRunId ?? "", omitted, dismissed: previous?.dismissed ?? false };
  }
  return result;
}

export function updateMissing(records: Record<string, Handoff> | undefined, change: (o: Missing) => Missing) {
  return Object.fromEntries(Object.entries(records ?? {}).map(([id, h]) => [id, { ...h, omitted: h.omitted.map(change) }]));
}
export function restored(p: Paper, q: Pending) {
  return updateMissing(p.handoffs, (o) =>
    o.state === "queued" && q.chips.some((c) => c.id === o.id) ? { ...o, state: "restored", restoredByMessageId: q.messageId } : o,
  );
}
