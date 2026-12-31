// Shared by all panels and PDF readers in the main-window panel.js scope.
import type { ContextChip, ZoteroRef } from "../types.ts";
import type { DraggedFigure, PaperKey } from "../t3/contracts.ts";
import type { Origin } from "../t3/papers.ts";
import { fault } from "../t3/wire.ts";
import { pinnedSelection, savedAnnotationChip, viewStats } from "./context.ts";
import { parseCaptionRef, renderFigureCrop, selectedFigure } from "./t3-figures.ts";
import { FIGURE_DRAG_MS, installPdfFigureOverlays, type Crop } from "./t3-pdf-figures.ts";
import { exportFigure } from "./figure-export.ts";
import { PREFIX, prefs } from "./settings.ts";

export function resolveOrigin(
  ref: ZoteroRef,
  lookup = (library: number, key: string) => Zotero.Items.getByLibraryAndKey(library, key),
): Origin {
  const { libraryID, attachmentKey, itemKey } = ref;
  const key = attachmentKey ?? itemKey;
  const source = key && lookup(libraryID, key);
  const parent = source?.parentItem ?? source;
  if (
    !source ||
    !parent ||
    source.deleted ||
    parent.deleted ||
    source.libraryID !== libraryID ||
    parent.libraryID !== libraryID ||
    (attachmentKey && !source.isAttachment()) ||
    !(parent.isRegularItem() || parent.isAttachment()) ||
    !/^[A-Z0-9]{8}$/.test(parent.key)
  )
    throw fault("invalid", "Select a paper or open its PDF");
  const attachments = parent.isAttachment()
    ? [parent.key]
    : (parent.getAttachments?.() ?? []).flatMap((id: number) => {
        const att = Zotero.Items.get(id);
        return att?.isPDFAttachment() && !att.deleted && att.libraryID === libraryID && att.parentID === parent.id
          ? [att.key]
          : [];
      });
  const libraryPath = parent.library?.isGroup ? "groups/" + parent.library.groupID : "library";
  return {
    key: `${libraryID}:${parent.key}`,
    title: String(parent.getDisplayTitle() || parent.key),
    attachmentKey,
    attachments,
    libraryPath,
  };
}
export function base64(bytes: Uint8Array) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return String(Zotero.getMainWindow().btoa(bin));
}

export async function crop(ref: ZoteroRef) {
  if (!ref.annotationKey || !ref.attachmentKey) return;
  const ann = Zotero.Items.getByLibraryAndKey(ref.libraryID, ref.annotationKey);
  const att = Zotero.Items.getByLibraryAndKey(ref.libraryID, ref.attachmentKey);
  if (
    !ann ||
    !att ||
    ann.deleted ||
    att.deleted ||
    ann.parentID !== att.id ||
    ann.annotationType !== "image" ||
    (ref.itemKey && (att.parentItem ?? att).key !== ref.itemKey)
  )
    return;
  const path = Zotero.Annotations.getCacheImagePath(ann);
  if (!(await IOUtils.exists(path))) await Zotero.PDFWorker.renderAttachmentAnnotations(att.id);
  return base64(await IOUtils.read(path));
}

type Figure = { paperKey: PaperKey; chip: ContextChip };
const attachments = new Set<(event: Figure) => void>();
const live = new Set<(event: Figure | null) => void>();
const hover = new Set<(active: boolean) => void>();
let queued: Figure | undefined;
let latest: Figure | null = null;

export function onAttachFigure(cb: (event: Figure) => void) {
  attachments.add(cb);
  if (queued) {
    const event = queued;
    queued = undefined;
    cb(event);
  }
  return () => attachments.delete(cb);
}
export function attachFigure(event: Figure) {
  if (!attachments.size) queued = event;
  else for (const cb of attachments) cb(event);
}
export function onLiveFigure(cb: (event: Figure | null) => void) {
  live.add(cb);
  if (latest) cb(latest);
  return () => live.delete(cb);
}
export function setLiveFigure(event: Figure | null) {
  latest = event;
  for (const cb of live) cb(event);
}
export function onFigureDragHover(cb: (active: boolean) => void) {
  hover.add(cb);
  return () => hover.delete(cb);
}
export function setFigureDragHover(active: boolean) {
  for (const cb of hover) cb(active);
}

// The Reader can start a drag before a panel has opened. All windows share one short-lived drop.
let dragged: { figure: DraggedFigure; expires: number } | undefined;
let selectedFigureState: { origin: Origin; crop: Crop } | null = null;
let registration: { allowed(): boolean; close(): void } | undefined;

export function consumeDraggedFigure() {
  const drop = dragged;
  dragged = undefined;
  return drop && drop.expires > Date.now() && registration?.allowed() ? drop.figure : null;
}

let selectSeq = 0;
function isAutoAttachEnabled(): boolean {
  const s = prefs.json<{ autoAttach?: boolean; t3AutoAttach?: boolean }>("settings", {});
  const autoOn = s.autoAttach ?? s.t3AutoAttach === true;
  return autoOn === true;
}
async function publishLiveFigure() {
  const seq = ++selectSeq;
  const sel = selectedFigureState;
  if (!sel || !isAutoAttachEnabled()) {
    setLiveFigure(null);
    return;
  }
  try {
    const chip = await renderFigureCrop(sel.origin, sel.crop);
    if (seq !== selectSeq || !registration?.allowed() || !isAutoAttachEnabled()) return;
    setLiveFigure({ paperKey: sel.origin.key, chip: { ...chip, auto: true, pinned: false } });
  } catch (e) {
    if (seq === selectSeq) Zotero.logError?.(e);
  }
}

export function livePDF(att: any) {
  return att?.isPDFAttachment?.() && !att.deleted && !att.parentItem?.deleted;
}

export function captionMenu(show: (win: any) => void, allowed: () => boolean) {
  return (event: any) => {
    if (!allowed()) return;
    const ann = event.params?.annotation;
    const text = ann?.text?.trim();
    const reader = event.reader;
    const att = reader?._item;
    if (!text || !livePDF(att)) return;
    const stats = viewStats(reader);
    const pageIndex = Number.isInteger(ann.position?.pageIndex) ? ann.position.pageIndex : stats?.pageIndex;
    const pageLabel = ann.pageLabel || (stats?.pageIndex === pageIndex && stats?.pageLabel) ||
      (pageIndex != null ? String(pageIndex + 1) : undefined);
    const addButton = (label: string, makeChip: (origin: Origin) => ContextChip | Promise<ContextChip>) => {
      const button = event.doc.createElement("button");
      button.className = "toolbar-button wide-button";
      button.setAttribute("data-tabstop", "1");
      button.textContent = label;
      button.addEventListener("click", async () => {
        if (!allowed() || button.disabled || !livePDF(att)) return;
        button.disabled = true;
        try {
          const origin = resolveOrigin({ libraryID: att.libraryID, attachmentKey: att.key });
          show(reader._window);
          const chip = await makeChip(origin);
          if (allowed() && livePDF(att)) attachFigure({ paperKey: origin.key, chip });
        } catch (e) {
          Zotero.logError(e);
        } finally {
          button.disabled = false;
        }
      });
      event.append(button);
    };
    const ref = parseCaptionRef(text);
    if (ref) {
      const rect = ann.position?.rects?.[0];
      const selection = rect ? Array.from<number>(rect) : undefined;
      addButton("Ask about " + ref.label.replace("Figure ", "Fig "),
        (origin) => selectedFigure(origin, ref.label, pageIndex, selection));
    }
    addButton("Add to chat", () => pinnedSelection(att, text, pageIndex, pageLabel));
  };
}

export function annotationMenu(show: (win: any) => void, allowed: () => boolean) {
  return ({ reader, params, append }: any) => {
    if (!allowed() || params?.ids?.length !== 1) return;
    const att = reader?._item;
    if (!livePDF(att)) return;
    const paperKey = `${att.libraryID}:${(att.parentItem ?? att).key}` as const;
    const key = params.ids[0];
    append({
      label: "Add to chat in Zotero Agent",
      async onCommand() {
        if (!allowed() || !livePDF(att)) return;
        try {
          const ann = Zotero.Items.getByLibraryAndKey(att.libraryID, key);
          if (!ann?.isAnnotation?.() || ann.deleted || ann.parentID !== att.id) return;
          const chip = savedAnnotationChip(ann, att, { auto: false });
          show(reader._window);
          if (chip.kind === "area") {
            const data = await crop(chip.ref);
            if (!data || ann.deleted || ann.parentID !== att.id || !livePDF(att)) return;
            chip.image = { mime: "image/png", data };
          }
          if (allowed()) attachFigure({ paperKey, chip });
        } catch (e) {
          Zotero.logError(e);
        }
      },
    });
  };
}

export function registerReading(pluginID: string, show: (win: any) => void, active: () => boolean) {
  if (registration || !active()) return;
  const allowed = () => registration?.allowed === allowed && active();
  const popup = captionMenu(show, allowed);
  const menu = annotationMenu(show, allowed);
  let dispose: (() => void) | undefined;
  let observer: symbol | string | undefined;
  registration = {
    allowed,
    close() {
      Zotero.Reader.unregisterEventListener?.("renderTextSelectionPopup", popup);
      Zotero.Reader.unregisterEventListener?.("createAnnotationContextMenu", menu);
      if (observer !== undefined) Zotero.Prefs.unregisterObserver(observer);
      dispose?.();
    },
  };
  try {
    Zotero.Reader.registerEventListener("renderTextSelectionPopup", popup, pluginID);
    Zotero.Reader.registerEventListener("createAnnotationContextMenu", menu, pluginID);
    observer = Zotero.Prefs?.registerObserver?.(`${PREFIX}settings`, () => { void publishLiveFigure(); }, true);
    dispose = installPdfFigureOverlays({
      show, allowed, attach: attachFigure, exportFigure, setDropHover: setFigureDragHover,
      setDragged: (figure) => { dragged = figure ? { figure, expires: Date.now() + FIGURE_DRAG_MS } : undefined; },
      select: (sel) => {
        selectedFigureState = sel;
        // A slow or failed render must never leave the previous figure attached.
        if (sel && latest) setLiveFigure(null);
        void publishLiveFigure();
      },
    });
  } catch (e) {
    registration.close();
    registration = undefined;
    throw e;
  }
}

export async function waitForReadingClose() {
  const previous = registration;
  registration = undefined;
  previous?.close();
  selectSeq++;
  selectedFigureState = null;
  dragged = queued = undefined;
  setLiveFigure(null);
  setFigureDragHover(false);
  attachments.clear();
  live.clear();
  hover.clear();
  await imageWrites;
}

const EXTERNAL_HANDOFF_URL = /^(?:codex:\/\/threads\/|claude:\/\/resume\?session=)[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export async function openExternalUrl(url: string): Promise<boolean> {
  if (typeof url !== "string" || !EXTERNAL_HANDOFF_URL.test(url)) return false;
  try {
    await Zotero.launchURL(url);
    return true;
  } catch {
    return false;
  }
}

const IMAGE_MAX = 10 * 1024 * 1024;
const STORE_MAX = 50 * 1024 * 1024;
const FILE_MAX = 100;
const validId = (id: string) => typeof id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(id);
const png = (bytes: Uint8Array) => [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v);
const local = (path: string) => Zotero.File.pathToFile(path);
const directory = (path: string) => {
  const file = local(path);
  return file.exists() && !file.isSymlink() && file.isDirectory();
};
const regular = (path: string) => {
  const file = local(path);
  return file.exists() && !file.isSymlink() && file.isFile();
};

// All main windows share one quota. Serialize saves, LRU touches and history deletion.
let imageWrites: Promise<void> = Promise.resolve();
function serial<T>(run: () => Promise<T>): Promise<T> {
  const result = imageWrites.then(run);
  imageWrites = result.then(() => {}, () => {});
  return result;
}

export function createSentImages(dataDir: string) {
  const base = PathUtils.join(dataDir, "chat-images");
  const safe = (dir: string) => directory(dataDir) && directory(base) && directory(dir);

  async function prepare(dir: string) {
    // Create one component at a time. Never create ancestors through an existing link.
    for (const path of [dataDir, base, dir]) {
      if (!local(path).exists())
        await IOUtils.makeDirectory(path, { createAncestors: false, ignoreExisting: false, permissions: 0o700 });
      if (!directory(path)) return false;
    }
    return true;
  }

  async function prune(newPath: string) {
    const files: { path: string; dir: string; size: number; time: number }[] = [];
    let total = 0;
    const pruned = new Set<string>();
    const staleBefore = Date.now() - 5 * 60_000;
    for (const dir of await IOUtils.getChildren(base)) {
      if (!validId(PathUtils.filename(dir)) || !safe(dir)) continue;
      for (const path of await IOUtils.getChildren(dir)) {
        const name = PathUtils.filename(path);
        if (name.endsWith(".tmp") && regular(path)) {
          const { lastModified } = await IOUtils.stat(path);
          if (lastModified != null && lastModified < staleBefore && safe(dir) && regular(path)) {
            await IOUtils.remove(path, { ignoreAbsent: true });
            pruned.add(dir);
          }
          continue;
        }
        if (!/^[A-Za-z0-9_-]{1,80}\.png$/.test(name) || !regular(path)) continue;
        const { size, lastModified } = await IOUtils.stat(path);
        total += size;
        files.push({ path, dir, size, time: lastModified ?? 0 });
      }
    }
    files.sort((a, b) => a.time - b.time || Number(a.path === newPath) - Number(b.path === newPath));
    while (total > STORE_MAX || files.length > FILE_MAX) {
      const file = files.shift()!;
      if (safe(file.dir) && regular(file.path)) {
        await IOUtils.remove(file.path);
        pruned.add(file.dir);
      }
      total -= file.size;
    }
    for (const dir of pruned) {
      if (safe(dir) && !(await IOUtils.getChildren(dir)).length)
        await IOUtils.remove(dir, { ignoreAbsent: true }).catch(() => {});
    }
  }

  return {
    saveSentImage(sessionId: string, image: { readonly mime: string; readonly data: string }) {
      return serial(async () => {
        if (!validId(sessionId) || image?.mime !== "image/png") return null;
        const { data } = image;
        if (typeof data !== "string" || data.length > 4 * Math.ceil(IMAGE_MAX / 3) ||
            data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
        const win = Zotero.getMainWindow();
        const binary = win.atob(data);
        if (binary.length > IMAGE_MAX || win.btoa(binary) !== data) return null;
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
        if (!png(bytes)) return null;
        const id: string = win.crypto.randomUUID();
        if (!validId(id)) return null;
        const dir = PathUtils.join(base, sessionId);
        if (!(await prepare(dir))) return null;
        const path = PathUtils.join(dir, id + ".png");
        const tmpPath = path + ".tmp";
        // Directory entries include dangling links, which exists() alone can miss.
        const entries = await IOUtils.getChildren(dir);
        if (entries.includes(path) || entries.includes(tmpPath) || !safe(dir)) return null;
        try {
          await IOUtils.write(path, bytes, { tmpPath, flush: true });
          if (!safe(dir) || !regular(path)) return null;
          await IOUtils.setPermissions(path, 0o600);
        } catch (e) {
          for (const file of [tmpPath, path])
            if (safe(dir) && regular(file)) await IOUtils.remove(file, { ignoreAbsent: true });
          throw e;
        }
        try { await prune(path); }
        catch (e) { Zotero.logError(e); }
        return safe(dir) && regular(path) ? id : null;
      }).catch(() => null);
    },
    loadSentImage(sessionId: string, imageId: string) {
      return serial(async () => {
        if (!validId(sessionId) || !validId(imageId)) return null;
        const dir = PathUtils.join(base, sessionId);
        const path = PathUtils.join(dir, imageId + ".png");
        if (!safe(dir) || !regular(path)) return null;
        const { size } = await IOUtils.stat(path);
        if (size < 8 || size > IMAGE_MAX) return null;
        const bytes = await IOUtils.read(path, { maxBytes: IMAGE_MAX + 1 });
        if (bytes.length !== size || !png(bytes) || !safe(dir) || !regular(path)) return null;
        await IOUtils.setModificationTime(path, Date.now());
        return { mime: "image/png" as const, data: base64(bytes) };
      }).catch(() => null);
    },
    deleteSessionImages(sessionId: string) {
      return serial(async () => {
        if (!validId(sessionId)) return;
        const dir = PathUtils.join(base, sessionId);
        if (safe(dir)) await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
      });
    },
    clearAllSentImages() {
      return serial(async () => {
        if (directory(dataDir) && directory(base)) await IOUtils.remove(base, { recursive: true, ignoreAbsent: true });
      });
    },
  };
}
