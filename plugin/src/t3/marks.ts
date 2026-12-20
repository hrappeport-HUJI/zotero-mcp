import type { ZoteroRef } from "../types.ts";
import type { AgentMark, Anchor, Attribution, Intent, MarkResult, ReadingView, RowMeta } from "./contracts.ts";
import type { Origin, Paper } from "./papers.ts";
import { codeFences, fault } from "./wire.ts";

export interface SavedAnchor extends Anchor {
  readonly pdfHash?: string;
  readonly position?: string;
  /** The displayed quote is cached evidence, not text observed on the current annotation. */
  readonly cachedQuoteOnly?: boolean;
  readonly imageHash?: string;
}
export interface Proposal extends AgentMark {
  readonly rect?: readonly number[];
  readonly at?: readonly number[];
}
export interface Journal {
  state: Exclude<AgentMark["state"], "proposed">;
  batchId: string;
  ref: ZoteroRef;
  fingerprint?: string;
  version?: string;
  reason?: string;
}
export type Skip = MarkResult["skipped"][number]["reason"];
export interface LiveMark {
  ref: ZoteroRef;
  tagged: boolean;
  fingerprint: string;
  version: string;
}
export interface Prepared {
  key: string;
  fingerprint: string;
  save(): Promise<void>;
}
export interface NativeMarks {
  hash(ref: ZoteroRef): Promise<string>;
  annotation(
    origin: Origin,
    key: string,
    includeImage?: boolean,
  ): Promise<Omit<SavedAnchor, "id" | "state" | "rowKeys"> | undefined>;
  prepare(mark: Proposal): Promise<Prepared>;
  read(ref: ZoteroRef): Promise<LiveMark | undefined>;
  guard?(): Promise<void>;
  erase(entry: Journal): Promise<Skip | undefined>;
  flash(mark: Proposal): Promise<void>;
  filter(origin: Origin, on?: boolean): ReadingView["agentFilter"];
}

const itemKey = /^[A-Z0-9]{8}$/;
export function belongs(origin: Origin, ref: ZoteroRef) {
  const [library, parent] = origin.key.split(":");
  return (
    ref.libraryID === Number(library) &&
    (!ref.itemKey || ref.itemKey === parent) &&
    !!ref.attachmentKey &&
    itemKey.test(ref.attachmentKey) &&
    (ref.attachmentKey === origin.attachmentKey || !!origin.attachments?.includes(ref.attachmentKey))
  );
}

function geometry(value: unknown, length: number) {
  return Array.isArray(value) && value.length === length && value.every((n) => Number.isFinite(n) && n >= 0 && n <= 1);
}
function validMark(m: any) {
  if (!m || !Number.isSafeInteger(m.page) || m.page < 1) return false;
  if (m.comment !== undefined && (typeof m.comment !== "string" || m.comment.length > 2048)) return false;
  if (m.quote !== undefined && (typeof m.quote !== "string" || m.quote.length > 1024 || !m.quote.trim())) return false;
  if (m.kind === "highlight") return !!m.quote && m.at === undefined && m.rect === undefined;
  if (m.kind === "note") return geometry(m.at, 2) && m.rect === undefined && m.quote === undefined;
  if (m.kind !== "area" || !geometry(m.rect, 4) || m.at !== undefined || m.quote !== undefined) return false;
  const [x, y, w, h] = m.rect;
  return w > 0 && h > 0 && x < 1 && y < 1 && x + w <= 1.01 && y + h <= 1.01;
}

function isMarks(fence: { marker: string; info: string }) {
  return fence.marker === "```" && fence.info === "za-marks";
}

// Parse HTML wrappers only outside code. Nested unrelated disclosures and examples
// in ordinary Markdown fences must survive intact.
export function stripMarksBlock(text: string, streaming: boolean): { text: string; hasIncompleteBlock: boolean } {
  const details: { start: number; marks: boolean; hint: boolean }[] = [];
  const remove: { start: number; end: number }[] = [];
  let cursor = 0, hasIncompleteBlock = false;
  function tags(until: number) {
    const outside = text.slice(cursor, until);
    let from = 0;
    function hint(to: number) {
      const open = details.at(-1);
      if (!open || !streaming || open.hint) return;
      const part = outside.slice(from, to);
      const suggested = part.search(/\bsuggested\b/i);
      if (/za-marks/i.test(part) || (suggested >= 0 && /\bmarks?\b/i.test(part.slice(suggested)))) open.hint = true;
    }
    // Stop at the next tag even if the current opening tag is malformed.
    for (const tag of outside.matchAll(/<details(?:\s[^<>]*)?>|<\/details\s*>/gi)) {
      hint(tag.index);
      from = tag.index + tag[0].length;
      if (tag[0][1] !== "/") details.push({ start: cursor + tag.index, marks: false, hint: false });
      else {
        const open = details.pop();
        if (open?.marks) remove.push({ start: open.start, end: cursor + from });
      }
    }
    hint(outside.length);
  }
  for (const fence of codeFences(text)) {
    tags(fence.start);
    cursor = fence.end;
    if (!isMarks(fence) || (fence.close === undefined && !streaming)) continue;
    const wrapper = details.at(-1);
    if (wrapper) wrapper.marks = true;
    if (fence.close === undefined) hasIncompleteBlock = true;
    remove.push(fence);
  }
  tags(text.length);
  if (streaming) {
    for (const open of details) {
      if (open.marks || open.hint) {
        remove.push({ start: open.start, end: text.length });
        hasIncompleteBlock = true;
        break;
      }
    }
  }
  if (!remove.length) return { text, hasIncompleteBlock };
  const parts = [];
  const trimBlankLines = (part: string) => part.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, "");
  cursor = 0;
  for (const { start, end } of remove.sort((a, b) => a.start - b.start)) {
    if (start > cursor) parts.push(trimBlankLines(text.slice(cursor, start)));
    cursor = Math.max(cursor, end);
  }
  parts.push(trimBlankLines(text.slice(cursor)));
  return { text: parts.filter(Boolean).join("\n\n"), hasIncompleteBlock };
}

// Only a completed assistant row may call this. Never spread untrusted JSON into native fields.
export function parseMarks(
  text: string,
  origin: Origin,
  threadId: string,
  sourceItemId: string,
  rowKey: string,
  by: Attribution,
) {
  const marks: Proposal[] = [];
  for (const fence of codeFences(text)) {
    if (!isMarks(fence) || fence.close === undefined) continue;
    let block;
    try {
      block = JSON.parse(text.slice(fence.body, fence.close));
    } catch {
      continue;
    }
    if (block?.v !== 1 || !Array.isArray(block.marks)) continue;
    const [library, parent] = origin.key.split(":");
    const ref = { libraryID: Number(library), itemKey: parent, attachmentKey: block.attachmentKey };
    if (typeof block.attachmentKey !== "string" || !belongs(origin, ref)) continue;
    const seen = new Set<string>();
    for (const [index, m] of block.marks.entries()) {
      if (marks.length === 50) break;
      if (!validMark(m)) continue;
      const key = JSON.stringify([ref.attachmentKey, m.kind, m.page, m.quote ?? m.rect ?? m.at, m.comment ?? ""]);
      if (seen.has(key)) continue;
      seen.add(key);
      const id = JSON.stringify([threadId, sourceItemId, index]);
      marks.push({
        id,
        rowKey,
        batchId: rowKey,
        by,
        state: "proposed",
        kind: m.kind,
        ref: { ...ref, pageIndex: m.page - 1, pageLabel: String(m.page) },
        quote: m.quote,
        comment: m.comment,
        rect: m.rect,
        at: m.at,
      });
    }
    break; // D4 allows one valid block per assistant row.
  }
  return marks;
}

export async function linkIntent(origin: Origin, paper: Paper, intent: Intent, uuid: () => string, host?: NativeMarks) {
  const anchors = [...(paper.anchors ?? [])];
  const ids = new Set<string>();
  if (intent.replyTo) {
    if (!anchors.some((a) => a.id === intent.replyTo)) throw fault("invalid", "Unknown discussion");
    ids.add(intent.replyTo);
  }
  for (const c of intent.chips) {
    if (!["area", "selection", "annotation"].includes(c.kind)) continue;
    const ref = {
      ...c.ref,
      attachmentKey: c.ref.attachmentKey ?? origin.attachmentKey,
      itemKey: c.ref.itemKey ?? origin.key.split(":")[1],
    };
    if (!belongs(origin, ref)) continue; // A pin from another paper remains context only.
    const key = ref.annotationKey;
    const old = anchors.find(
      (a) =>
        a.state === "linked" &&
        a.ref.attachmentKey === ref.attachmentKey &&
        (key
          ? a.ref.annotationKey === key
          : !a.ref.annotationKey && a.ref.pageIndex === ref.pageIndex && a.quote === c.text && a.image?.data === c.image?.data),
    );
    if (old) {
      ids.add(old.id);
      continue;
    }
    // Only a successful lookup can establish absence. A failed read is retried by reconcileAnchor.
    const native = key && host ? await host.annotation(origin, key, !c.image).catch(() => null) : undefined;
    const mismatch = !!key && !!host && native !== null && native?.ref.attachmentKey !== ref.attachmentKey;
    const pdfHash = await host?.hash(ref).catch(() => undefined);
    const id = uuid();
    anchors.push({
      id,
      ref,
      kind: c.kind === "area" ? "area" : c.kind === "selection" ? "selection" : "highlight",
      ...(!mismatch ? native : {}),
      label: c.label,
      image: c.image ?? (!mismatch ? native?.image : undefined),
      quote: !mismatch && native ? native.quote : c.text,
      cachedQuoteOnly: native === null || undefined,
      pdfHash,
      rowKeys: [],
      state: mismatch ? "orphaned" : "linked",
      reason: mismatch ? "Annotation missing or moved" : native === null || (host && !pdfHash) ? unavailable : undefined,
    });
    ids.add(id);
  }
  return { anchors, anchorIds: [...ids] };
}

const unavailable = "PDF or annotation temporarily unavailable";

export async function reconcileAnchor(origin: Origin, a: SavedAnchor, host: NativeMarks): Promise<SavedAnchor> {
  if (a.state !== "linked") return a;
  const orphan = (reason: string): SavedAnchor => ({ ...a, state: "orphaned", reason });
  if (!belongs(origin, a.ref)) return orphan("Attachment no longer belongs to this paper");
  try {
    const hash = await host.hash(a.ref);
    if (a.pdfHash && hash !== a.pdfHash) return orphan("PDF contents changed");
    if (a.ref.annotationKey) {
      const live = await host.annotation(origin, a.ref.annotationKey, false);
      if (!live) return orphan("Annotation deleted or moved");
      if (live.ref.attachmentKey !== a.ref.attachmentKey || live.ref.libraryID !== a.ref.libraryID)
        return orphan("Annotation moved to another attachment");
      if (a.position && a.position !== live.position) return orphan("Annotation position changed");
      if (a.quote && !a.cachedQuoteOnly && a.kind === "highlight" && live.quote !== a.quote)
        return orphan("Highlighted text changed");
      if (a.cachedQuoteOnly && !a.position && live.position) {
        // Establish the baseline that was unavailable when the chip was linked.
        return {
          ...a,
          ...live,
          label: a.label,
          image: a.image,
          pdfHash: hash,
          reason: undefined,
          quote: live.quote ?? a.quote,
          cachedQuoteOnly: !live.quote || undefined,
        };
      }
    }
    return a.pdfHash && !a.reason ? a : { ...a, pdfHash: hash, reason: undefined };
  } catch {
    return a.reason === unavailable ? a : { ...a, reason: unavailable };
  }
}

export async function relink(
  origin: Origin,
  a: SavedAnchor,
  key: string | null,
  host?: NativeMarks,
  anchors: readonly SavedAnchor[] = [],
): Promise<SavedAnchor> {
  if (key === null) return { ...a, state: "unlinked", reason: undefined };
  if (!host || !itemKey.test(key)) throw fault("invalid", "Select an annotation on this paper");
  if (anchors.some((other) => other.id !== a.id && other.state === "linked" && other.ref.annotationKey === key))
    throw fault("invalid", "This annotation already has a discussion");
  const live = await host.annotation(origin, key);
  if (!live || !belongs(origin, live.ref) || live.ref.annotationKey !== key)
    throw fault("invalid", "Select an annotation on this paper");
  return {
    ...live,
    id: a.id,
    rowKeys: a.rowKeys,
    quote: live.quote ?? a.quote,
    cachedQuoteOnly: (!live.quote && !!a.quote) || undefined,
    image: live.image ?? a.image,
    imageHash: live.image ? undefined : a.imageHash,
    pdfHash: await host.hash(live.ref),
    state: "linked",
  };
}

export type MarginRow = {
  key: string;
  id: string;
  text: string;
  role: "assistant" | "user";
  runId?: string;
  messageId?: string;
  anchorIds: readonly string[];
  by: Attribution;
  complete: boolean;
};

function cites(text: string, a: Anchor, origin: Origin) {
  if (!a.ref.annotationKey || a.state === "unlinked" || !belongs(origin, a.ref)) return false;
  for (const m of text.matchAll(/zotero:\/\/open-pdf\/(library|groups\/\d+)\/items\/([A-Z0-9]{8})\?([^\s<>"')\]]+)/g)) {
    if (m[1] !== (origin.libraryPath ?? (a.ref.libraryID === 1 ? "library" : undefined)) || m[2] !== a.ref.attachmentKey)
      continue;
    const keys = m[3]!.split("&").filter((p) => p.startsWith("annotation="));
    if (keys.length === 1 && keys[0]!.match(/^annotation=([A-Z0-9]{8})[.,]*$/)?.[1] === a.ref.annotationKey) return true;
  }
  return false;
}

export function pairId(original: string, revision: string) {
  return JSON.stringify([original, revision]);
}

// The transcript is authoritative. Rebuild sidecars for all aliases, including user IDs and grouped turns.
export function margins(
  origin: Origin,
  threadId: string,
  rows: MarginRow[],
  paper: Paper,
  meta: Map<string, RowMeta>,
  hasMoreHistory = false,
) {
  const anchors = paper.anchors ?? [];
  const corrections = [...(paper.corrections ?? [])];
  const marks: Proposal[] = [];
  const linked = new Map(anchors.map((a) => [a.id, new Set(a.rowKeys)]));
  const byRun = new Map<string, Set<string>>();
  const memberships = new Map<string, Set<string>>();
  const proposals = new Map<string, string[]>();
  let last: Set<string> | undefined;
  for (const row of rows) {
    if (row.role === "user") last = new Set();
    const ids =
      (row.runId && byRun.get(row.runId)) || (row.runId && row.role !== "user" ? new Set<string>() : (last ?? new Set<string>()));
    if (row.runId) byRun.set(row.runId, ids);
    last = ids;
    for (const id of row.anchorIds) if (linked.has(id)) ids.add(id);
    for (const a of anchors) if (linked.get(a.id)!.has(row.key) || (row.complete && cites(row.text, a, origin))) ids.add(a.id);
    memberships.set(row.key, ids);
  }
  const earlier: MarginRow[] = [];
  const marker = /^(?:\*\*)?(?:correction|revised answer|revision)\s*[:—]/i;
  for (const row of rows) {
    if (!row.complete || row.role !== "assistant") continue;
    const ids = memberships.get(row.key)!;
    const same = (old: MarginRow) => [...memberships.get(old.key)!].filter((id) => ids.has(id));
    let candidates: MarginRow[] = [];
    // A partial transcript can make an ambiguous reference look unique.
    if (!hasMoreHistory && marker.test(row.text.trimStart())) {
      const tokens = new Set(row.text.split(/[\s"'\x60,()<>\[\]]+/).map((t) => t.replace(/[.:]+$/, "")));
      // A row key includes a source ID. Its other components must match too.
      const rowKey = /\[\s*"/.test(row.text);
      const named = earlier.filter((old) =>
        rowKey ? row.text.includes(old.key) : tokens.has(old.id) || (!!old.messageId && tokens.has(old.messageId)),
      );
      // Never resolve an unloaded T3 identifier by proximity to another answer.
      const explicit =
        /\b(?:turn-item:|(?:row|message|msg|sourceItem|turnItem)(?:Key|Id)?(?:\b|_)|[MR]\d+\b)|[\x60\[][\w:-]+[\x60\]]/i;
      const hasId = [...tokens].some((t) => /^[\w:-]{8,}$/.test(t) && /[_:\d]/.test(t));
      candidates =
        named.length || rowKey || hasId || explicit.test(row.text) ? named : earlier.filter((old) => same(old).length === 1);
    }
    const old = candidates.length === 1 ? candidates[0] : undefined;
    if (old && !corrections.some((c) => c.revisionKey === row.key) && !paper.unpaired?.includes(pairId(old.key, row.key))) {
      const shared = same(old);
      const previous = [...memberships.get(old.key)!];
      const anchorId = shared.length === 1 ? shared[0] : !ids.size && previous.length === 1 ? previous[0] : undefined;
      if (anchorId) {
        corrections.push({ originalKey: old.key, revisionKey: row.key, anchorId, by: "reference" });
        ids.add(anchorId);
      }
    }
    earlier.push(row);
    const batch = parseMarks(row.text, origin, threadId, row.id, row.key, row.by);
    if (batch.length)
      proposals.set(
        row.key,
        batch.map((m) => m.id),
      );
    for (const m of batch) {
      const entry = paper.agentMarks?.[m.id];
      marks.push({
        ...m,
        anchorId: ids.size === 1 ? [...ids][0] : undefined,
        ...(entry && entry.batchId === row.key ? { state: entry.state, ref: entry.ref, reason: entry.reason } : {}),
      });
    }
  }
  for (const [key, ids] of memberships) for (const id of ids) linked.get(id)?.add(key);
  const updated = anchors.map((a) => {
    const keys = linked.get(a.id)!;
    return keys.size === a.rowKeys.length ? a : { ...a, rowKeys: [...keys] };
  });
  for (const [alias, m] of meta) {
    const ids = memberships.get(m.key) ?? (m.runId && byRun.get(m.runId)) ?? undefined;
    const revises = corrections.find((c) => c.revisionKey === m.key)?.originalKey;
    const revisedBy = corrections.filter((c) => c.originalKey === m.key).map((c) => c.revisionKey);
    const proposalIds = proposals.get(m.key);
    if ((ids && ids.size) || revises || revisedBy.length || proposalIds)
      meta.set(alias, {
        ...m,
        anchorIds: ids ? [...ids] : m.anchorIds,
        ...(revises && { revises }),
        ...(revisedBy.length && { revisedBy }),
        ...(proposalIds && { proposalIds }),
      });
  }
  return { anchors: updated, corrections, marks };
}

// Older journals stored [sync version, dateModified]. Sync alone does not edit an annotation.
function modified(version: string) {
  if (!version.startsWith("[")) return version;
  try {
    const pair = JSON.parse(version);
    if (Array.isArray(pair) && pair.length === 2 && typeof pair[1] === "string") return pair[1];
  } catch {
    /* An unreadable version must never authorize erase. */
  }
  return undefined;
}

export function mismatch(entry: Journal, live?: LiveMark): Skip | undefined {
  if (!live) return "missing";
  const a = entry.ref,
    b = live.ref;
  if (!a.annotationKey || a.annotationKey !== b.annotationKey) return "conflict";
  if (a.libraryID !== b.libraryID || a.attachmentKey !== b.attachmentKey || a.itemKey !== b.itemKey) return "moved";
  const date = live.version && modified(live.version);
  if (!date) return "conflict";
  if (!live.tagged || live.fingerprint !== entry.fingerprint || (entry.version && modified(entry.version) !== date))
    return "edited";
  if (!entry.fingerprint || (entry.state !== "writing" && !entry.version)) return "conflict";
}

export async function recoverWrite(entry: Journal, host: NativeMarks): Promise<Journal> {
  const live = await host.read(entry.ref);
  return !live || mismatch(entry, live)
    ? { ...entry, state: "conflict", reason: "Could not verify the saved annotation" }
    : { ...entry, state: "written", version: live.version };
}

const interrupted = "Undo interrupted. Check the annotation";

export async function recoverUndo(entry: Journal, host: NativeMarks): Promise<Journal> {
  // Conflicts from failed saves or key collisions must never confer ownership.
  if (
    entry.state !== "conflict" ||
    entry.reason !== interrupted ||
    !entry.ref.annotationKey ||
    !entry.version ||
    !entry.fingerprint
  )
    return entry;
  const live = await host.read(entry.ref);
  if (live && mismatch(entry, live)) return entry;
  return { ...entry, state: live ? "written" : "undone", reason: undefined };
}

export async function applyMark(
  action: "accept" | "dismiss" | "undo" | "flash",
  mark: Proposal,
  entry: Journal | undefined,
  host: NativeMarks | undefined,
  journal: (next: Journal) => Promise<void>,
): Promise<Skip | undefined> {
  const { ref, batchId, state } = mark;
  if ((action === "undo" ? state !== "written" : state !== "proposed") && action !== "flash")
    return state === "conflict" || state === "writing" ? "conflict" : "stale";
  if (action === "dismiss") {
    await journal({ ref, batchId, state: "dismissed" });
    return;
  }
  if (!host) return "unsupported";
  if (action === "flash") {
    if (state !== "proposed" && state !== "written") return "stale";
    await host.flash(mark);
    return;
  }
  if (action === "undo") {
    if (!entry || entry.state !== "written" || entry.batchId !== batchId) return "conflict";
    const skip = mismatch(entry, await host.read(entry.ref));
    if (skip) return skip;
    // A crash between erase and the final journal write must never authorize a second erase.
    await host.guard?.();
    await journal({ ...entry, state: "conflict", reason: interrupted });
    const changed = await host.erase(entry);
    await journal(changed ? entry : { ...entry, state: "undone" });
    return changed;
  }
  if (action !== "accept" || entry) return "conflict";
  const plan = await host.prepare(mark);
  if (!itemKey.test(plan.key) || !plan.fingerprint) return "invalid";
  const writing: Journal = { ref: { ...ref, annotationKey: plan.key }, batchId, fingerprint: plan.fingerprint, state: "writing" };
  if (await host.read(writing.ref)) return "conflict";
  await journal(writing);
  try {
    await plan.save();
  } catch (e: any) {
    if (e?.code === "invalid" || e?.code === "conflict") {
      await journal({ ...writing, state: "conflict", reason: "Attachment or key changed before save" });
      return "conflict";
    }
    // A failed acknowledgement is not evidence that the save failed. Only a verified
    // absence permits a single same-key retry. The host checks freshness at commit too.
    if (!(await host.read(writing.ref))) await plan.save().catch(() => {});
  }
  const result = await recoverWrite(writing, host);
  await journal(result);
  return result.state === "written" ? undefined : "conflict";
}
