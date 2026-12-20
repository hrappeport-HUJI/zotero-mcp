import type { ZoteroRef } from "../types.ts";
import { belongs, mismatch, type LiveMark, type NativeMarks, type Proposal } from "../t3/marks.ts";
import { fault } from "../t3/wire.ts";
import { findQuote, rangeRects, type PdfChar } from "./quote.ts";

export const tag = "zotero-agent";
const color = "#2ea8e5";
const lookup = (library: number, key: string) => Zotero.Items.getByLibraryAndKey(library, key);

function attachment(ref: ZoteroRef, edit = false) {
  const att = ref.attachmentKey && lookup(ref.libraryID, ref.attachmentKey);
  const parent = att?.parentItem ?? att;
  if (
    !att?.isPDFAttachment?.() ||
    att.deleted ||
    parent.deleted ||
    parent.key !== ref.itemKey ||
    att.libraryID !== ref.libraryID ||
    parent.libraryID !== ref.libraryID
  )
    throw fault("conflict", "PDF missing or moved");
  if (edit && !att.isEditable()) throw fault("invalid", "PDF is read-only");
  return att;
}

// Cache by file metadata, never load a whole PDF into memory.
const hashes = new Map<string, { stamp: string; hash: string }>();
export async function pdfHash(ref: ZoteroRef) {
  const path = await attachment(ref).getFilePathAsync();
  if (!path) throw fault("missing", "PDF unavailable");
  const { size, lastModified } = await IOUtils.stat(path);
  const stamp = size + ":" + lastModified;
  const hit = hashes.get(path);
  if (hit?.stamp === stamp) return hit.hash;
  const digest = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  digest.init(digest.SHA256);
  const stream = Cc["@mozilla.org/network/file-input-stream;1"].createInstance(Ci.nsIFileInputStream);
  stream.init(Zotero.File.pathToFile(path), -1, -1, Ci.nsIFileInputStream.CLOSE_ON_EOF);
  try {
    digest.updateFromStream(stream, -1);
  } finally {
    stream.close();
  }
  const hash =
    "sha256:" + Array.from(String(digest.finish(false)), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  hashes.set(path, { stamp, hash });
  return hash;
}

function loaded(id: number) {
  return Zotero.Reader._readers.find((r: any) => r.itemID === id && !r._isTabClosed);
}
async function geometry(m: Proposal, focus: boolean) {
  const att = attachment(m.ref, !focus);
  let reader = (!focus && loaded(att.id)) || (await Zotero.Reader.open(att.id)) || loaded(att.id);
  // Restored tabs can initialize after Reader.open has returned.
  for (let i = 0; !reader && i < 50; i++) {
    await Zotero.Promise.delay(100);
    reader = loaded(att.id);
  }
  await reader?._initPromise;
  const view = reader?._internalReader?._lastView;
  await view?.initializedPromise;
  const doc = view?._iframeWindow?.PDFViewerApplication?.pdfDocument;
  if (!doc || typeof view._ensureBasicPageData !== "function") throw fault("unsupported", "Open the PDF in Zotero");
  const index = m.ref.pageIndex!;
  if (!Number.isSafeInteger(index) || index < 0 || index >= doc.numPages) throw fault("invalid", "Page outside PDF");
  await view._ensureBasicPageData(index);
  await view._pageLabelsPromise;
  const rawPage = await doc.getPage(index + 1);
  const page =
    (typeof Components !== "undefined" && Components.utils?.waiveXrays && rawPage && typeof rawPage === "object"
      ? Components.utils.waiveXrays(rawPage)
      : rawPage?.wrappedJSObject ?? rawPage);
  const data = view._pdfPages[index];
  return { reader, ...placement(m, Array.from(data.chars ?? []), page, String(view._pageLabels?.[index] || index + 1), view._iframeWindow) };
}

export function placement(m: Proposal, chars: PdfChar[], page: any, pageLabel: string, frameWin?: any) {
  const pageIndex = m.ref.pageIndex!;
  const [left, bottom, right, top] = Array.from<number>(page.view) as [number, number, number, number];
  let rects: number[][],
    offset = 0,
    text = "";
  if (m.kind === "highlight") {
    const hit = findQuote(chars, m.quote!, true);
    if (!hit) throw fault("invalid", "Quote missing or ambiguous on that page");
    offset = hit[0];
    text = chars
      .slice(hit[0], hit[1] + 1)
      .map((ch) => ch.c)
      .join("");
    rects = rangeRects(chars, ...hit);
  } else {
    // PDF.js performs the page rotation and crop-box translation.
    const rawFrame = frameWin?.wrappedJSObject ?? frameWin;
    const vpOpts = rawFrame?.Object ? Object.assign(new rawFrame.Object(), { scale: 1 }) : { scale: 1 };
    const rawVp = page.getViewport(vpOpts);
    const viewport =
      typeof Components !== "undefined" && Components.utils?.waiveXrays && rawVp && typeof rawVp === "object"
        ? Components.utils.waiveXrays(rawVp)
        : rawVp?.wrappedJSObject ?? rawVp;
    const point = (x: number, y: number) =>
      viewport.convertToPdfPoint(Math.min(1, x) * viewport.width, Math.min(1, y) * viewport.height);
    if (m.kind === "area") {
      const [x, y, w, h] = m.rect! as [number, number, number, number];
      const [x1, y1] = point(x, y),
        [x2, y2] = point(x + w, y + h);
      rects = [[Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]];
    } else {
      const [cx, cy] = point(m.at![0]!, m.at![1]!);
      const x = Math.max(left, Math.min(right - 22, cx - 11)),
        y = Math.max(bottom, Math.min(top - 22, cy - 11));
      rects = [[x, y, x + 22, y + 22]];
    }
    let best = Infinity;
    for (const [i, ch] of chars.entries()) {
      const d = Math.hypot(ch.rect[0]! - rects[0]![0]!, ch.rect[3]! - rects[0]![3]!);
      if (d < best) {
        best = d;
        offset = i;
      }
    }
  }
  for (const r of rects) {
    if (
      r.length !== 4 ||
      !r.every(Number.isFinite) ||
      !(left <= r[0]! && r[0]! < r[2]! && r[2]! <= right && bottom <= r[1]! && r[1]! < r[3]! && r[3]! <= top)
    )
      throw fault("invalid", "Invalid PDF geometry");
  }
  const distance = Math.floor(top - rects[0]![3]!);
  const sortIndex = [pageIndex, offset, distance].map((v, i) => String(v).padStart(i === 1 ? 6 : 5, "0")).join("|");
  return { position: { pageIndex, rects }, pageLabel, sortIndex, text };
}

export function nativeFields(m: Proposal, location: ReturnType<typeof placement>) {
  return {
    type: m.kind === "area" ? "image" : m.kind,
    comment: m.comment?.trim().normalize() ?? "",
    color,
    ...location,
    tags: [{ name: tag }],
  };
}

// An exact canonical string avoids lossy rounding or a hash collision. Include every
// tag, author and the entire geometry (including any newly introduced fields).
export function fingerprint(fields: ReturnType<typeof nativeFields>, author = "", external = false) {
  const { type, text, comment, color, pageLabel, sortIndex, position, tags } = fields;
  return JSON.stringify([
    type,
    text || "",
    comment || "",
    color,
    pageLabel,
    sortIndex,
    Object.entries(position).sort(([a], [b]) => a.localeCompare(b)),
    tags.map((t) => t.name).sort(),
    author,
    external,
  ]);
}

function inspect(ref: ZoteroRef): LiveMark | undefined {
  const ann = lookup(ref.libraryID, ref.annotationKey!);
  if (!ann || ann.deleted) return;
  if (!ann.isAnnotation()) throw fault("conflict", "Key does not identify an annotation");
  const att = ann.parentItem;
  const tags = ann.getTags().map((t: any) => ({ name: t.type ? t.type + ":" + t.tag : t.tag }));
  if (!ann.dateModified) throw fault("conflict", "Missing annotation version");
  return {
    ref: { libraryID: ann.libraryID, attachmentKey: att?.key, itemKey: (att?.parentItem ?? att)?.key, annotationKey: ann.key },
    version: ann.dateModified,
    tagged: tags.some((t: any) => t.name === tag),
    fingerprint: fingerprint(
      {
        type: ann.annotationType,
        text: ann.annotationText,
        comment: ann.annotationComment,
        color: ann.annotationColor,
        pageLabel: ann.annotationPageLabel,
        sortIndex: ann.annotationSortIndex,
        position: JSON.parse(ann.annotationPosition),
        tags,
      },
      ann.annotationAuthorName || "",
      !!ann.annotationIsExternal,
    ),
  };
}

function filterKey(filter: unknown) {
  return JSON.stringify(filter, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
}

const filters = new WeakMap<object, { before: any; applied: string }>();
export function readerFilter(reader: any, version: string, on?: boolean): "on" | "off" | "unsupported" {
  try {
    const current = reader?._internalReader?._state?.filter;
    if (!/^10\.0\.\d+/.test(version) || !current || !reader._iframeWindow || typeof reader.setFilter !== "function")
      return "unsupported";
    const filter = JSON.parse(JSON.stringify(current));
    const old = filters.get(reader);
    if (old && old.applied !== filterKey(filter)) filters.delete(reader); // The reader changed the filter manually.
    const saved = filters.get(reader);
    if (on === true && !saved) {
      const next = {
        ...filter,
        tags: [tag],
        colors: [],
        authors: [],
        query: "",
        ...(filter.enabledTypes && { enabledTypes: null }),
      };
      reader.setFilter(Components.utils.cloneInto(next, reader._iframeWindow));
      filters.set(reader, { before: filter, applied: filterKey(next) });
    } else if (on === false && saved) {
      reader.setFilter(Components.utils.cloneInto(saved.before, reader._iframeWindow));
      filters.delete(reader);
    }
    return filters.has(reader) ? "on" : "off";
  } catch {
    return "unsupported";
  }
}

export function nativeMarks(
  guard: () => Promise<void>,
  crop: (ref: ZoteroRef) => Promise<string | undefined>,
  hashOf = pdfHash,
): NativeMarks {
  return {
    guard,
    hash: hashOf,
    async annotation(origin, key, includeImage = true) {
      const [library, itemKey] = origin.key.split(":");
      const ann = lookup(Number(library), key);
      if (!ann?.isAnnotation?.() || ann.deleted || !ann.parentItem) return;
      const ref = {
        libraryID: ann.libraryID,
        itemKey,
        attachmentKey: ann.parentItem.key,
        annotationKey: key,
        pageIndex: JSON.parse(ann.annotationPosition).pageIndex,
        pageLabel: String(ann.annotationPageLabel || ""),
      };
      if (!belongs(origin, ref)) return;
      attachment(ref);
      const kind = ann.annotationType === "image" ? "area" : ann.annotationType === "note" ? "note" : "highlight";
      const data = includeImage && kind === "area" ? await crop(ref).catch(() => undefined) : undefined;
      return {
        ref,
        kind,
        position: ann.annotationPosition,
        label:
          (kind === "area" ? "Area" : kind === "note" ? "Note" : "Highlight") + " · p." + (ref.pageLabel || ref.pageIndex + 1),
        color: ann.annotationColor,
        quote: ann.annotationText || undefined,
        readerComment: ann.annotationComment ?? "",
        image: data ? { mime: "image/png", data } : undefined,
      };
    },
    async prepare(mark) {
      const hash = await hashOf(mark.ref);
      const { reader, ...place } = await geometry(mark, false);
      const fields = nativeFields(mark, place);
      const key = Zotero.DataObjectUtilities.generateKey();
      return {
        key,
        fingerprint: fingerprint(fields),
        async save() {
          await guard();
          if ((await hashOf(mark.ref)) !== hash) throw fault("conflict", "PDF changed");
          const att = attachment(mark.ref, true);
          if (reader.itemID !== att.id || lookup(att.libraryID, key))
            throw fault("conflict", "Check the generated key and attachment");
          await Zotero.Annotations.saveFromJSON(att, { key, ...fields });
        },
      };
    },
    async read(ref) {
      return inspect(ref);
    },
    async erase(entry) {
      await guard();
      const skip = mismatch(entry, inspect(entry.ref));
      if (skip) return skip;
      const att = attachment(entry.ref, true);
      const ann = lookup(entry.ref.libraryID, entry.ref.annotationKey!);
      if (ann.parentID !== att.id || !ann.isEditable() || !ann.isEditable("erase")) return "conflict";
      await ann.eraseTx();
    },
    async flash(mark) {
      const { reader, position } = await geometry(mark, true);
      await reader.navigate({ position });
    },
    filter(origin, on) {
      if (!origin.attachmentKey) return "unsupported";
      const att = lookup(Number(origin.key.split(":")[0]), origin.attachmentKey);
      return att ? readerFilter(loaded(att.id), Zotero.version, on) : "unsupported";
    },
  };
}

export function observeAnnotations(cb: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const id = Zotero.Notifier.registerObserver(
    {
      notify(event: string) {
        if (!["delete", "modify", "trash", "add"].includes(event)) return;
        clearTimeout(timer);
        timer = setTimeout(cb, 150);
      },
    },
    ["item"],
    "za-discussions",
  );
  return () => {
    clearTimeout(timer);
    Zotero.Notifier.unregisterObserver(id);
    for (const r of Zotero.Reader._readers) if (filters.has(r)) readerFilter(r, Zotero.version, false);
  };
}
