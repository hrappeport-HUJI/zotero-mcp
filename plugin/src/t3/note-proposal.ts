import type { NotebookNoteProposal } from "./contracts.ts";
import { codeFences } from "./wire.ts";

export interface NoteSourceRef {
  title: string;
  locator?: string;
  doi?: string;
  url?: string;
  zoteroKey?: string;
  storageRoot?: string;
  relativePath?: string;
  lastSeen?: string;
  accessNote?: string;
  kind?: string;
}

const controls = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
const statuses = ["source_claim", "interpretation", "uncertainty", "hypothesis", "open_question"];

function parseProposal(json: string): NotebookNoteProposal | undefined {
  let value;
  try {
    value = JSON.parse(json);
  } catch {
    return;
  }
  if (value?.v !== 1) return;
  const { schema = "literature_note_v1", title, body, why, tags = [], links = [] } = value;
  if (schema !== "literature_note_v1" && schema !== "idea_v1") return;
  const idea = schema === "idea_v1";
  const { targetDir = idea ? "Library/Ideas" : "Library/Literature",
    epistemic_status: epistemicStatus = idea ? "hypothesis" : "source_claim" } = value;
  if (targetDir !== "Library/Ideas" && targetDir !== "Library/Literature") return;
  if (!statuses.includes(epistemicStatus)) return;
  if (typeof title !== "string" || controls.test(title) || !title.trim() || title.length > 160) return;
  if (typeof body !== "string" || !body.trim() || body.trim().length > 20_000) return;
  if (/^\s*##\s+Your\s+decision\b/im.test(body)) return;
  if (why !== undefined && (typeof why !== "string" || why.trim().length > 600)) return;
  if (!Array.isArray(tags) || tags.length > 10 || !Array.isArray(links) || links.length > 12) return;
  const slugs = [], targets = [];
  for (const tag of tags) {
    if (typeof tag !== "string") return;
    const slug = tag.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(slug)) return;
    slugs.push(slug);
  }
  for (const link of links) {
    if (typeof link !== "string" || controls.test(link)) return;
    let target = link.trim();
    if (target.startsWith("[[") && target.endsWith("]]")) target = target.slice(2, -2);
    target = target.split("|", 1)[0]!.trim();
    if (!target || target.length > 200 || target.includes("..") || /[\/\\[\]]/.test(target)) return;
    targets.push(target);
  }
  return { schema, title: title.trim(), body: body.trim(), targetDir, epistemicStatus,
    why: why?.trim(), tags: slugs, links: targets };
}

// As in stripMarksBlock, inspect disclosure tags only in gaps between Markdown fences.
export function stripNoteBlock(text: string, streaming: boolean): {
  text: string; hasIncompleteBlock: boolean; hadBlock: boolean; proposal?: NotebookNoteProposal;
} {
  const details: { start: number; note: boolean; hint: boolean }[] = [];
  const remove: { start: number; end: number }[] = [];
  let cursor = 0, count = 0, hasIncompleteBlock = false;
  let proposal: NotebookNoteProposal | undefined;
  function tags(until: number) {
    const outside = text.slice(cursor, until);
    let from = 0;
    function hint(to: number) {
      const open = details.at(-1);
      if (!open || !streaming || open.hint) return;
      const part = outside.slice(from, to);
      const suggested = part.search(/\bsuggested\b/i);
      if (/za-note/i.test(part) || (suggested >= 0 && /\bnotes?\b/i.test(part.slice(suggested)))) open.hint = true;
    }
    for (const tag of outside.matchAll(/<details(?:\s[^<>]*)?>|<\/details\s*>/gi)) {
      hint(tag.index);
      from = tag.index + tag[0].length;
      if (tag[0][1] !== "/") details.push({ start: cursor + tag.index, note: false, hint: false });
      else {
        const open = details.pop();
        if (open?.note) remove.push({ start: open.start, end: cursor + from });
      }
    }
    hint(outside.length);
  }
  for (const fence of codeFences(text)) {
    tags(fence.start);
    cursor = fence.end;
    if (fence.marker !== "```" || fence.info !== "za-note" || (fence.close === undefined && !streaming)) continue;
    const wrapper = details.at(-1);
    if (wrapper) wrapper.note = true;
    count++;
    if (fence.close === undefined) hasIncompleteBlock = true;
    else if (count === 1 && !streaming) proposal = parseProposal(text.slice(fence.body, fence.close));
    remove.push(fence);
  }
  tags(text.length);
  if (streaming) {
    const pending = details.find((open) => open.note || open.hint);
    if (pending) {
      remove.push({ start: pending.start, end: text.length });
      hasIncompleteBlock = true;
    }
  }
  if (!remove.length) return { text, hasIncompleteBlock, hadBlock: false };
  const parts = [];
  const trimBlankLines = (part: string) => part.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, "");
  cursor = 0;
  for (const { start, end } of remove.sort((a, b) => a.start - b.start)) {
    if (start > cursor) parts.push(trimBlankLines(text.slice(cursor, start)));
    cursor = Math.max(cursor, end);
  }
  parts.push(trimBlankLines(text.slice(cursor)));
  return { text: parts.filter(Boolean).join("\n\n"), hasIncompleteBlock, hadBlock: true,
    ...(count === 1 && proposal ? { proposal } : {}) };
}

export function sanitizeNoteFilename(title: string): string {
  const clean = title.replace(/[\/\\:*?"<>|#^\[\]\x00-\x1f\x7f-\x9f]/g, "").replace(/\s+/g, " ").replace(/^[. ]+/, "");
  let bytes = 0, out = "";
  for (const ch of clean) {
    const cp = ch.codePointAt(0)!;
    const width = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (bytes + width > 180) break;
    bytes += width;
    out += ch;
  }
  const name = out.replace(/[. ]+$/, "");
  if (!name) throw new Error("Empty note filename");
  return name;
}

const pad = (n: number) => String(n).padStart(2, "0");
const day = (d: Date) => [String(d.getFullYear()).padStart(4, "0"), pad(d.getMonth() + 1), pad(d.getDate())].join("-");

export function formatNoteId(now: Date, title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-/, "").slice(0, 48).replace(/-$/, "");
  return day(now).replaceAll("-", "") + pad(now.getHours()) + pad(now.getMinutes()) + "-" + (slug || "note");
}

export function formatLocalIso(now: Date): string {
  const offset = -now.getTimezoneOffset(), minutes = Math.abs(offset);
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join(":");
  return day(now) + "T" + time + (offset < 0 ? "-" : "+") + pad(Math.floor(minutes / 60)) + ":" + pad(minutes % 60);
}

export function nextZoteroProposalId(existingNames: readonly string[], now: Date): string {
  const prefix = "P-" + day(now) + "-";
  const pattern = new RegExp("^" + prefix + "(\\d+) .*\\.md$");
  let next = 51;
  for (const name of existingNames) {
    const match = pattern.exec(name);
    if (match) next = Math.max(next, Number(match[1]) + 1);
  }
  if (!Number.isSafeInteger(next)) throw new Error("Invalid review sequence");
  return prefix + pad(next);
}

function noteFields(p: NotebookNoteProposal, source: NoteSourceRef, now: Date) {
  const quote = JSON.stringify;
  const fields = [
    "note_id: " + quote(formatNoteId(now, p.title)),
    "note_schema: " + quote(p.schema),
    "title: " + quote(p.title),
    "created: " + quote(formatLocalIso(now)),
    "epistemic_status: " + quote(p.epistemicStatus),
    "source_refs:",
    "  - title: " + quote(source.title),
  ];
  const { locator, doi, url, zoteroKey, storageRoot, relativePath, lastSeen, accessNote, kind } = source;
  for (const [key, value] of Object.entries({ locator, doi, url, zotero_key: zoteroKey, storage_root: storageRoot,
    relative_path: relativePath, last_seen: lastSeen, access_note: accessNote, kind })) {
    if (value) fields.push("    " + key + ": " + quote(value));
  }
  if (p.schema === "idea_v1" && p.links.length) fields.push("links: " + quote(p.links.map((link) => "[[" + link + "]]")));
  fields.push("tags: " + quote(p.tags), "---", "", p.body);
  return fields.join("\n");
}

export function buildCleanNoteMarkdown(p: NotebookNoteProposal, source: NoteSourceRef, now = new Date()): string {
  return "---\n" + noteFields(p, source, now);
}

export function buildReviewProposalMarkdown(p: NotebookNoteProposal, source: NoteSourceRef, id: string, now = new Date()): string {
  if (p.targetDir !== "Library/Ideas" && p.targetDir !== "Library/Literature") throw new Error("Invalid note target");
  const target = p.targetDir + "/" + sanitizeNoteFilename(p.title) + ".md";
  return [
    "---", "proposal:", "  id: " + JSON.stringify(id), "  action: new", "  target: " + JSON.stringify(target),
    "  why: " + JSON.stringify(p.why ?? ""), '  sources_seen: ["zotero-margin"]', noteFields(p, source, now),
    "", "---", "## Your decision", "- [ ] Accept", "- [ ] Reject", "- [ ] Later", "", "Comments:", "",
  ].join("\n");
}
