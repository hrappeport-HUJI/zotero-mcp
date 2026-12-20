// Jumping to things in Zotero: the zotero:// links the agent writes, and refs from chips.
import type { ZoteroRef } from "../types.ts";
import { findQuote, fold, rangeRects, type PdfChar } from "./quote.ts";
import { t } from "../i18n.ts";

type Target = ZoteroRef & { page?: string };
type Rect = NonNullable<ZoteroRef["rect"]>;
const pageFor = (ref: ZoteroRef) => ref.pageLabel ?? (ref.pageIndex != null ? String(ref.pageIndex + 1) : undefined);

/** zotero://open-pdf/library/items/KEY?page=8&quote=..., zotero://select/groups/123/items/KEY, .../collections/KEY. */
export function parseZoteroURI(uri: string): Target | null {
  const m = /^zotero:\/\/(open-pdf|select)\/(library|groups\/(\d+))\/(items|collections)\/([A-Z0-9]{8})(?:\?(.*))?$/.exec(uri.trim());
  if (!m) return null;
  const [, verb, , groupID, kind, key, query] = m;
  const libraryID = groupID ? Zotero.Groups.getLibraryIDFromGroupID(Number(groupID)) : Zotero.Libraries.userLibraryID;
  if (!libraryID) return null;
  const params = new URLSearchParams(query ?? "");
  const page = params.get("page") ?? undefined;
  const annotationKey = params.get("annotation") ?? undefined;
  const quote = params.get("quote")?.trim().slice(0, 500); // only ever text to search for
  if (kind === "collections") return { libraryID, collectionKey: key! };
  const ref: Target = { libraryID, ...(verb === "open-pdf" ? { attachmentKey: key! } : { itemKey: key! }) };
  if (page) ref.page = page;
  if (annotationKey) ref.annotationKey = annotationKey;
  else if (quote && verb === "open-pdf") ref.quote = quote;
  return ref;
}

export function uriFor(ref: ZoteroRef): string {
  const lib = ref.libraryID === Zotero.Libraries.userLibraryID ? "library" : `groups/${Zotero.Libraries.get(ref.libraryID).groupID}`;
  if (ref.collectionKey) return `zotero://select/${lib}/collections/${ref.collectionKey}`;
  if (ref.attachmentKey) {
    const q = new URLSearchParams();
    const page = pageFor(ref);
    if (page) q.set("page", page);
    if (ref.annotationKey) q.set("annotation", ref.annotationKey);
    else if (ref.quote) q.set("quote", ref.quote.trim().slice(0, 500));
    return `zotero://open-pdf/${lib}/items/${ref.attachmentKey}${q.size ? "?" + q : ""}`;
  }
  return `zotero://select/${lib}/items/${ref.itemKey}`;
}

export async function openTarget(win: any, target: string | ZoteroRef): Promise<void> {
  // The panel never navigates itself: every link, web ones included, arrives here.
  if (typeof target === "string" && /^https?:\/\//i.test(target)) {
    Zotero.launchURL(target);
    return;
  }
  // A chip carries an exact page index, full selection and crop that its shareable URI may omit.
  const ref: Target | null = typeof target === "string" ? parseZoteroURI(target) : { ...target, page: pageFor(target) };
  if (!ref) throw new Error(t("open.notLink", { uri: String(target) }));

  if (ref.collectionKey) {
    const col = Zotero.Collections.getByLibraryAndKey(ref.libraryID, ref.collectionKey);
    if (!col) throw new Error(t("open.noCollection"));
    win.Zotero_Tabs.select("zotero-pane");
    await win.ZoteroPane.collectionsView.selectCollection(col.id);
    return;
  }
  if (ref.attachmentKey) {
    const att = Zotero.Items.getByLibraryAndKey(ref.libraryID, ref.attachmentKey);
    if (!att) throw new Error(t("open.noAttachment"));
    const location: Record<string, unknown> | undefined = ref.annotationKey ? { annotationID: ref.annotationKey } : ref.page ? { pageNumber: ref.page } : undefined;
    if (ref.annotationKey || (!ref.quote && !validRect(ref.rect))) {
      await Zotero.Reader.open(att.id, location);
      return;
    }
    // Focus an open reader without a preliminary page jump.
    const loaded = () => Zotero.Reader._readers?.find((r: any) => r.itemID === att.id && !r._isTabClosed);
    const wasOpen = !!loaded();
    let reader = await Zotero.Reader.open(att.id, wasOpen ? undefined : location);
    reader ??= loaded();
    for (let i = 0; !reader && i < 50; i++) { await Zotero.Promise.delay(100); reader = loaded(); } // a restored tab loads itself
    if (!reader) return;
    const flash = ref.quote ? flashQuote(reader, ref.page, ref.quote, ref.pageIndex)
      : flashRect(reader, ref.pageIndex, ref.page, ref.rect!);
    const found = await flash.catch((e) => { Zotero.logError(e); return false; });
    if (!found && wasOpen && location) await reader.navigate(cloneFor(reader._iframeWindow, location));
    return;
  }
  const item = Zotero.Items.getByLibraryAndKey(ref.libraryID, ref.itemKey!);
  if (!item) throw new Error(t("open.noItem"));
  win.Zotero_Tabs.select("zotero-pane");
  await win.ZoteroPane.selectItem(item.id);
}

// Gecko runs the Reader and its nested PDF.js view in separate compartments.
export function unwrap<T>(value: T): T {
  if (!value || typeof value !== "object") return value;
  try {
    const cu = typeof Components !== "undefined" ? Components.utils : undefined;
    if (cu?.waiveXrays) return cu.waiveXrays(value);
  } catch { /* fall through */ }
  try {
    return (value as any).wrappedJSObject ?? value;
  } catch {
    return value;
  }
}
export function intoFrame<T extends Record<string, unknown>>(frame: any, obj: T): T {
  try {
    if (frame?.Object) return Object.assign(new frame.Object(), obj);
  } catch { /* fall through */ }
  return obj;
}
export function cloneFor<T>(win: any, value: T): T {
  try {
    const cu = typeof Components !== "undefined" ? Components.utils : undefined;
    if (win && cu?.cloneInto) return cu.cloneInto(value, win);
  } catch { /* fall through */ }
  return value;
}

async function targetPage(reader: any, index?: number, label?: string) {
  await reader._initPromise;
  const internal = unwrap(reader._internalReader);
  const view = unwrap(internal?._lastView ?? internal?._primaryView);
  if (!view) return;
  await view.initializedPromise;
  const frame = unwrap(view._iframeWindow);
  const doc = unwrap(unwrap(frame?.PDFViewerApplication)?.pdfDocument);
  const count: number | undefined = doc?.numPages;
  if (index != null && Number.isInteger(index) && index >= 0 && index < (count ?? Infinity))
    return { view, frame, doc, page: index, count: count ?? index + 1, exact: true };
  if (label) await view._pageLabelsPromise;
  const printed = label ? Array.from(view._pageLabels ?? []).indexOf(label) : -1;
  const numeric = Number(label);
  const exact = printed >= 0 || (Number.isInteger(numeric) && numeric > 0);
  const page = printed >= 0 ? printed : exact ? numeric - 1 : 0;
  return { view, frame, doc, page, count: count ?? page + 1, exact };
}

/** Flash the selection without creating an annotation. Only the cited page may use a short match. */
async function flashQuote(reader: any, pageLabel: string | undefined, quote: string, pageIndex?: number): Promise<boolean> {
  const target = await targetPage(reader, pageIndex, pageLabel);
  if (!target?.view._pdfPages || typeof target.view._ensureBasicPageData !== "function") return false;
  const { view, page, count } = target;
  for (const i of [page, page - 1, page + 1]) {
    if (i < 0 || i >= count) continue;
    await view._ensureBasicPageData(i);
    const chars = Array.from<PdfChar>(view._pdfPages[i]?.chars ?? []);
    let hit = findQuote(chars, quote);
    if (!hit && target.exact && i === page && fold(quote).length >= 3) hit = findQuote(chars, quote, false, 3);
    if (!hit) continue;
    const pos = { position: { pageIndex: i, rects: rangeRects(chars, ...hit) } };
    await reader.navigate(cloneFor(reader._iframeWindow, pos));
    return true;
  }
  return false;
}

function validRect(rect?: Rect): rect is Rect {
  if (!Array.isArray(rect) || rect.length !== 4 || !rect.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) return false;
  const [x, y, w, h] = rect;
  return w > 0 && h > 0 && x + w <= 1.0001 && y + h <= 1.0001;
}

/** Invert the PDF.js viewport including rotation and crop offsets for both rendering and navigation. */
export function pdfBounds(page: any, frame: any, [x, y, w, h]: Rect): number[] | null {
  const vp = unwrap(page.getViewport(intoFrame(frame, { scale: 1 })));
  const matrix = vp.transform != null ? Array.from<number>(unwrap(vp.transform)) : null;
  const point = (u: number, v: number) => {
    const px = u * vp.width, py = v * vp.height;
    if (!matrix) return Array.from<number>(unwrap(vp.convertToPdfPoint(px, py)));
    const [a, b, c, d, e, f] = matrix as [number, number, number, number, number, number];
    const det = a * d - b * c;
    return [(d * (px - e) - c * (py - f)) / det, (a * (py - f) - b * (px - e)) / det];
  };
  const p = point(x, y), q = point(x + w, y + h);
  const [left, bottom, right, top] = unwrap(page.view) ?? [-Infinity, -Infinity, Infinity, Infinity];
  const x1 = Math.max(left, Math.min(p[0]!, q[0]!)), y1 = Math.max(bottom, Math.min(p[1]!, q[1]!));
  const x2 = Math.min(right, Math.max(p[0]!, q[0]!)), y2 = Math.min(top, Math.max(p[1]!, q[1]!));
  const box = [x1, y1, x2, y2];
  return x1 < x2 && y1 < y2 && box.every(Number.isFinite) ? box : null;
}

async function flashRect(reader: any, index: number | undefined, label: string | undefined, rect: Rect): Promise<boolean> {
  const target = await targetPage(reader, index, label);
  if (!target?.doc || target.page >= target.count) return false;
  const { doc, frame, page: pageIndex } = target;
  const page = unwrap(await doc.getPage(pageIndex + 1));
  const box = pdfBounds(page, frame, rect);
  if (!box) return false;
  await reader.navigate(cloneFor(reader._iframeWindow, { position: { pageIndex, rects: [box] } }));
  return true;
}
