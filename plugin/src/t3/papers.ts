import type { ChipSummary, T3RuntimeMode } from "../types.ts";
import type { Journal, SavedAnchor } from "./marks.ts";
import type { AttachmentImage, Correction, Draft, PaperKey, Target, OmittedAttachment } from "./contracts.ts";
import { type T3RuntimeConfig, absolutePath, check, fault, uuid, pngFile, type Attachment, type Args } from "./wire.ts";

export interface Files {
  hashText?(key: string): Promise<Uint8Array>;
  // Absolute paths and on-disk bytes, oldest first.
  listImages?(directory: string): Promise<{ path: string; size: number }[]>;
  writePNG?(path: string, data: string): Promise<void>;
  readPNG?(path: string): Promise<string | null>;
  remove?(path: string): Promise<void>;
  read(path: string): Promise<string | null>;
  atomic(path: string, data: string): Promise<void>;
  quarantine(path: string, to: string): Promise<void>;
}
export interface Origin {
  key: PaperKey;
  title: string;
  attachmentKey?: string;
  attachments?: readonly string[];
  libraryPath?: string;
}
export interface Missing extends OmittedAttachment {
  sourceKey: string;
  slot: number;
  chip?: ChipSummary;
  restoredByMessageId?: string;
}
export interface Handoff {
  targetRunId: string;
  omitted: Missing[];
  dismissed: boolean;
}
export interface Sent {
  contextJson?: string;
  anchorIds?: readonly string[];
  runId?: string;
  attachments?: readonly Attachment[];
  imageSlots?: readonly number[];
  hashes?: readonly string[];
  chips: readonly ChipSummary[];
  prefixLength: number;
}
export interface Pending extends Sent {
  commandId: string;
  messageId: string;
  threadId: string;
  kind: "launch" | "send";
  stage: "uploading" | "uncertain" | "rejected";
  files?: string[];
  payload: Args;
  at: string;
  draftRevision: number;
}
export interface Paper {
  threadId: string | null;
  draft: Draft;
  draftBlobs?: (string | null)[];
  pending: Pending | null;
  sent: Record<string, Sent>;
  selected?: Target;
  launchMode?: T3RuntimeMode;
  responses?: string[];
  handoffs?: Record<string, Handoff>;
  anchors?: readonly SavedAnchor[];
  corrections?: readonly Correction[];
  unpaired?: readonly string[];
  agentMarks?: Record<string, Journal>;
  proposalHashes?: Record<string, string>;
}
type Index = { version: 1; profile: string; environmentId: string; projectId: string; papers: Record<PaperKey, Paper> };
type Storage = Pick<T3RuntimeConfig, "profile" | "environmentId" | "projectId" | "storageDir" | "indexPath" | "pendingDir">;
export async function resolveT3StorageDirs(io: Pick<Files, "read">, base: string, profile: Storage["profile"], environmentId: string, projectId: string): Promise<Storage> {
  absolutePath(base);
  let storageDir = base + "/t3-projects/" + uuid(environmentId) + "_" + uuid(projectId);
  const file = base + "/t3-papers.json";
  const legacy = await io.read(file);
  let damaged = (await io.read(file + ".corrupt")) !== null;
  if (!damaged && legacy !== null) {
    let index;
    try { index = JSON.parse(legacy); }
    catch { damaged = true; }
    if (index?.profile === profile && index.environmentId === environmentId && index.projectId === projectId) storageDir = base;
  }
  // An unreadable legacy index could own this binding. Never replace it with a fresh store.
  if (damaged && (await io.read(storageDir + "/t3-papers.json")) === null)
    throw fault("conflict", "Repair the legacy T3 index before opening a new project");
  return { profile, environmentId, projectId, storageDir, indexPath: storageDir + "/t3-papers.json", pendingDir: storageDir + "/t3-pending" };
}
const imageMimes = ["image/png", "image/jpeg", "image/webp"] as const;
export function imageMime(value: string): value is AttachmentImage["mime"] {
  return imageMimes.some((m) => value === m);
}
export function blank(): Paper {
  return { threadId: null, draft: { revision: 0, text: "", chips: [] }, pending: null, sent: {} };
}
// UUID keys retain confirmation order across JSON round trips. Keep the full
// retry payload separate, and preserve IDs and sidecars for every sent row.
function recentContexts(sent: Paper["sent"]) {
  let result = sent;
  for (const id of Object.keys(sent).slice(0, -10)) {
    if (sent[id]!.contextJson === undefined) continue;
    if (result === sent) result = { ...sent };
    const { contextJson, ...rest } = sent[id]!;
    result[id] = rest;
  }
  return result;
}
function validate(index: Index, { profile, environmentId, projectId }: Storage) {
  check(index.profile === profile && index.environmentId === environmentId && index.projectId === projectId);
  check(index.papers && typeof index.papers === "object" && !Array.isArray(index.papers));
  const owners = new Set<string>();
  for (const [key, p] of Object.entries(index.papers)) {
    check(/^[1-9]\d*:[A-Z0-9]{8}$/.test(key) && p.sent && typeof p.sent === "object" && !Array.isArray(p.sent));
    check(Number.isSafeInteger(p.draft.revision) && typeof p.draft.text === "string" && Array.isArray(p.draft.chips));
    for (const [id, s] of Object.entries(p.sent))
      check(uuid(id) && Array.isArray(s.chips) && Number.isSafeInteger(s.prefixLength));
    for (const a of p.anchors ?? []) {
      check(a.id && Array.isArray(a.rowKeys) && a.ref.libraryID === Number(key.split(":")[0]));
      check(["linked", "orphaned", "unlinked"].includes(a.state));
      check(typeof a.ref.attachmentKey === "string" && /^[A-Z0-9]{8}$/.test(a.ref.attachmentKey));
      check(!a.imageHash || /^[a-f0-9]{1,128}$/.test(a.imageHash));
    }
    for (const m of Object.values(p.agentMarks ?? {})) {
      check(m.ref.libraryID === Number(key.split(":")[0]) && m.ref.itemKey === key.split(":")[1]);
      check(m.state !== "written" || (m.ref.annotationKey && m.fingerprint && m.version));
    }
    const q = p.pending;
    if (q !== null) {
      check(q.kind === "send" ? p.threadId === q.threadId : q.kind === "launch" && p.threadId === null);
      check(q.stage === "uncertain" || q.stage === "rejected" || q.stage === "uploading");
      q.files?.forEach(pngFile);
      check(q.payload.commandId === uuid(q.commandId) && q.payload.threadId === q.threadId && Array.isArray(q.chips));
      const m = q.kind === "launch" ? (q.payload.initialMessage as Args) : q.payload;
      check(m.messageId === uuid(q.messageId) && typeof m.text === "string" && Number.isSafeInteger(q.prefixLength));
      check(q.kind === "launch" ? q.payload.projectId === projectId : q.payload.type === "message.dispatch");
    }
    if (p.threadId !== null || q) {
      const id = uuid(p.threadId ?? q?.threadId);
      check(!owners.has(id));
      owners.add(id);
    }
  }
}

// One writer per profile. New state becomes observable only after atomic replacement succeeds.
export class Papers {
  private io: Files;
  digest?: (data: string) => Promise<string>;
  private index?: Promise<Index>;
  private loaded?: Index;
  discussion(key: PaperKey, attachmentKey: string, annotationKey: string) {
    return this.loaded?.papers[key]?.anchors?.find(
      (a) =>
        a.state === "linked" &&
        a.rowKeys.length &&
        a.ref.attachmentKey === attachmentKey &&
        a.ref.annotationKey === annotationKey,
    )?.id;
  }
  hasIndex() { return !!this.loaded; }
  async preloadDiscussions() {
    const text = await this.io.read(this.config.indexPath);
    if (!text) return;
    const index = JSON.parse(text);
    check(index?.version === 1);
    validate(index, this.config);
    this.loaded = index;
  }
  private queue: Promise<void> = Promise.resolve();
  private drafts = new Map<PaperKey, { draft: Draft; timer: ReturnType<typeof setTimeout> }>();
  readonly config: Storage;
  private imageDirectory: string;
  constructor(io: Files, config: Storage) {
    this.config = config;
    // Existing profile stores used t3-cache for image previews.
    this.imageDirectory = config.storageDir + (config.storageDir.endsWith("/zotero-chat") ? "/t3-cache" : "/t3-images");
    this.io = io;
  }

  private current() {
    return (this.index ??= this.load().catch((e) => {
      this.index = undefined;
      throw e;
    }));
  }
  private draftPath(key: string, p: Paper, slot: number) {
    // Version 1 originally stored a separate file per revision and slot.
    const hash = p.draftBlobs?.[slot];
    if (hash != null) check(typeof hash === "string" && /^[a-f0-9]{1,128}$/.test(hash));
    return this.config.storageDir + "/t3-drafts/" + key + "-" + (hash ?? p.draft.revision + "-" + slot) + ".png";
  }
  private async blobId(data: string) {
    // The Zotero host supplies SHA-256 via its main window. Use hex on case-insensitive filesystems.
    const bytes = this.digest
      ? Uint8Array.from(await this.digest(data), (c) => c.charCodeAt(0))
      : new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data)));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  private imageQueue = Promise.resolve();
  private previews = new Map<string, AttachmentImage>();
  private async imagePath(key: string, mime: AttachmentImage["mime"]) {
    const bytes = this.io.hashText
      ? await this.io.hashText(key)
      : new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
    const hash = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return this.imageDirectory + "/" + hash + "." + mime.slice(6);
  }
  private remember(key: string, image: AttachmentImage) {
    this.previews.delete(key);
    this.previews.set(key, image);
    while (this.previews.size > 12) this.previews.delete(this.previews.keys().next().value!);
    return image;
  }
  async cachedImage(threadId: string, id: string, mime: string) {
    if (!imageMime(mime)) return null;
    const key = JSON.stringify([threadId, id]);
    const hit = this.previews.get(key);
    if (hit?.mime === mime) return this.remember(key, hit);
    const data = await this.io.readPNG?.(await this.imagePath(key, mime));
    return data ? this.remember(key, { mime, data }) : null;
  }
  async cacheImage(threadId: string, id: string, image: AttachmentImage) {
    if (!imageMime(image.mime) || !image.data) return;
    const key = JSON.stringify([threadId, id]);
    this.remember(key, image);
    const work = this.imageQueue.then(async () => {
      await this.io.writePNG?.(await this.imagePath(key, image.mime), image.data);
      const entries = (await this.io.listImages?.(this.imageDirectory) ?? []).filter(({ path }) =>
        path.startsWith(this.imageDirectory + "/") && /^[a-f0-9]{64}\.(png|jpeg|webp)$/.test(path.slice(this.imageDirectory.length + 1)));
      let bytes = entries.reduce((total, entry) => total + entry.size, 0);
      for (const [i, { path, size }] of entries.entries()) {
        if (entries.length - i <= 100 && bytes <= 50 * 1024 * 1024) break;
        await this.io.remove?.(path);
        bytes -= size;
      }
    });
    this.imageQueue = work.catch(() => {});
    return work;
  }
  async stage(name: string, data: string) {
    if (!this.io.writePNG || !this.io.remove) throw fault("unsupported", "Image storage unavailable");
    await this.io.writePNG(this.config.pendingDir + "/" + pngFile(name), data);
  }
  readImage(name: string) {
    return this.io.readPNG?.(this.config.pendingDir + "/" + pngFile(name));
  }
  async erase(names: string[]) {
    for (const name of names) await this.io.remove?.(this.config.pendingDir + "/" + pngFile(name));
  }
  private async load(): Promise<Index> {
    const { indexPath: file, profile, environmentId, projectId } = this.config;
    const corrupt = file + ".corrupt";
    const text = await this.io.read(file);
    if (text === null) {
      if ((await this.io.read(corrupt)) !== null) throw fault("conflict", "Repair the quarantined T3 index first");
      return { version: 1, profile, environmentId, projectId, papers: {} };
    }
    let index: Index;
    try {
      index = JSON.parse(text);
      if (typeof index?.version === "number" && index.version !== 1) throw fault("unsupported", "Unknown T3 index version");
      check(index.version === 1);
      if (index.profile && (index.profile !== profile || index.environmentId !== environmentId || index.projectId !== projectId))
        throw fault("conflict", "Check the T3 index profile and project");
      validate(index, this.config);
    } catch (e: any) {
      if (e?.code === "unsupported" || e?.code === "conflict") throw e;
      await this.io.quarantine(file, corrupt);
      throw fault("conflict", "T3 index quarantined. Repair it before sending");
    }
    // Blob I/O errors are not index corruption. A missing crop must be reselected.
    for (const [key, p] of Object.entries(index.papers)) {
      p.sent = recentContexts(p.sent);
      if (p.anchors)
        p.anchors = await Promise.all(
          p.anchors.map(async (a) => {
            if (!a.imageHash) return a;
            const data = await this.io.readPNG?.(this.config.storageDir + "/t3-anchors/" + a.imageHash + ".png");
            return data && (await this.blobId(data)) === a.imageHash ? { ...a, image: { mime: "image/png" as const, data } } : a;
          }),
        );
      const chips = [];
      for (const [slot, chip] of p.draft.chips.entries()) {
        const data = "storedPNG" in chip && chip.storedPNG ? await this.io.readPNG?.(this.draftPath(key, p, slot)) : null;
        chips.push(data ? { ...chip, image: { mime: "image/png" as const, data } } : chip);
      }
      p.draft = { ...p.draft, chips };
    }
    this.loaded = index;
    return index;
  }
  async get(key: PaperKey) {
    await this.queue;
    const index = await this.current();
    return index.papers[key] ?? blank();
  }
  change(key: PaperKey, edit: (current: Paper) => Paper): Promise<Paper> {
    const work = this.queue.then(async () => {
      const index = await this.current();
      const old = index.papers[key] ?? blank();
      const next = { ...edit(old) };
      if (next.sent !== old.sent) next.sent = recentContexts(next.sent);
      if (next.anchors !== old.anchors && next.anchors) {
        const saved: SavedAnchor[] = [];
        for (const a of next.anchors) {
          if (!a.image || a.imageHash) {
            saved.push(a);
            continue;
          }
          if (!this.io.writePNG) throw fault("unsupported", "Image storage unavailable");
          const imageHash = await this.blobId(a.image.data);
          await this.io.writePNG(this.config.storageDir + "/t3-anchors/" + imageHash + ".png", a.image.data);
          saved.push({ ...a, imageHash });
        }
        next.anchors = saved;
      }
      const updated = { ...index, papers: { ...index.papers, [key]: next } };
      validate(updated, this.config);
      const obsolete = new Set<string>();
      if (old.draft !== next.draft) {
        const known = new Map<string, string>();
        for (const [slot, c] of old.draft.chips.entries()) {
          if (!c.image) continue;
          obsolete.add(this.draftPath(key, old, slot));
          const hash = old.draftBlobs?.[slot];
          if (hash) known.set(c.image.data, hash);
        }
        const draftBlobs: (string | null)[] = [];
        next.draftBlobs = draftBlobs;
        const written = new Set(known.values());
        for (const [slot, c] of next.draft.chips.entries()) {
          if (!c.image) continue;
          const data = c.image.data;
          const hash = known.get(data) ?? (await this.blobId(data));
          draftBlobs[slot] = hash;
          const path = this.draftPath(key, next, slot);
          obsolete.delete(path);
          known.set(data, hash);
          if (written.has(hash)) continue;
          if (!this.io.writePNG) throw fault("unsupported", "Image storage unavailable");
          await this.io.writePNG(path, data);
          written.add(hash);
        }
        if (!draftBlobs.length) delete next.draftBlobs;
      }
      await this.io.atomic(
        this.config.indexPath,
        JSON.stringify(updated, (k, v) =>
          k === "anchors" && Array.isArray(v)
            ? v.map((a) => ({ ...a, image: undefined }))
            : k === "chips" && Array.isArray(v)
              ? v.map((c) => (c.image ? { ...c, image: undefined, storedPNG: true } : c))
              : v,
        ),
      );
      for (const path of obsolete) await this.io.remove?.(path).catch(() => {});
      this.loaded = updated;
      this.index = Promise.resolve(updated);
      return next;
    });
    this.queue = work.then(
      () => {},
      () => {},
    );
    return work;
  }
  draft(key: PaperKey, draft: Draft, failed: () => void) {
    clearTimeout(this.drafts.get(key)?.timer);
    const timer = setTimeout(() => {
      void this.flush(key).catch(failed);
    }, 500);
    this.drafts.set(key, { draft, timer });
  }
  async flush(key?: PaperKey) {
    const writes = [];
    for (const [k, d] of this.drafts) {
      if (key && key !== k) continue;
      clearTimeout(d.timer);
      this.drafts.delete(k);
      writes.push(this.change(k, (p) => (d.draft.revision > p.draft.revision ? { ...p, draft: d.draft } : p)));
    }
    await Promise.all([...writes, this.queue]);
  }
}
