// Geometry stays in the rotated, cropped viewport until the final render. No
// annotations are created, and the reader needn't scroll to the selected page.
import type { ContextChip, ZoteroRef } from "../types.ts";
import type { FigureCandidate, PaperHandle } from "../t3/contracts.ts";
import type { Origin } from "../t3/papers.ts";
import { fault } from "../t3/wire.ts";
import { pdfHash } from "./t3-marks.ts";
import { cloneFor, intoFrame, pdfBounds, unwrap } from "./open.ts";

type Rect = FigureCandidate["rect"];
type Crop = Parameters<NonNullable<PaperHandle["renderFigure"]>>[0];
type Caption = { text: string; rect: Rect };
type Viewport = {
  width: number;
  height: number;
  readonly transform?: readonly number[];
  convertToViewportRectangle?(rect: readonly number[]): number[];
};
const MAX_EDGE = 1568;
const SCAN_MS = 4500;
const SCAN_PAGES = 24;
const CACHE_BYTES = 16 * 1024 * 1024;
const whole: Rect = [0, 0, 1, 1];

export function parseCaptionRef(text: string) {
  const match = /^\s*(?:(extended\s+data|supplementary)\s+)?(fig(?:ure)?\.?|table)\s*(S?\d+[A-Za-z]?)\b/i.exec(text);
  if (!match || /^\s+(?:shows?|illustrates?|depicts?|demonstrates?|summarizes?|presents?|indicates?|suggests?|compares?|reports?|lists?|gives?|is|was|are|were|can)\b/i.test(text.slice(match[0].length)))
    return null;
  const prefix = !match[1] ? "" : /^extended/i.test(match[1]) ? "Extended Data " : "Supplementary ";
  const kind = /^table/i.test(match[2]!) ? "Table" : "Figure";
  const number = match[3]!.toUpperCase();
  return { kind, number, label: prefix + kind + " " + number };
}

const clamp = (x: number) => Math.min(1, Math.max(0, x));
function bounds(x1: number, y1: number, x2: number, y2: number): Rect | null {
  const x = clamp(Math.min(x1, x2)), y = clamp(Math.min(y1, y2));
  const w = clamp(Math.max(x1, x2)) - x, h = clamp(Math.max(y1, y2)) - y;
  return w > 0 && h > 0 ? [x, y, w, h] : null;
}
export function normalizePdfRect(rect: readonly number[], viewport: Viewport): Rect | null {
  const { width, height, transform } = viewport;
  if (rect.length !== 4 || !rect.every(Number.isFinite) || !(width > 0 && height > 0)) return null;
  // PDF.js runs in the content compartment. Gecko denies it access to a
  // chrome array passed to convertToViewportRectangle, so copy out the matrix.
  if (transform != null) {
    const matrix = Array.from<number>(transform);
    if (matrix.length !== 6 || !matrix.every(Number.isFinite)) return null;
    const [a, b, c, d, e, f] = matrix as [number, number, number, number, number, number];
    const [x1, y1, x2, y2] = rect as readonly [number, number, number, number];
    return bounds(
      (a * x1 + c * y1 + e) / width, (b * x1 + d * y1 + f) / height,
      (a * x2 + c * y2 + e) / width, (b * x2 + d * y2 + f) / height,
    );
  }
  if (!viewport.convertToViewportRectangle) return null;
  const [x1, y1, x2, y2] = Array.from(viewport.convertToViewportRectangle(rect));
  return bounds(x1! / width, y1! / height, x2! / width, y2! / height);
}
const right = (r: Rect) => r[0] + r[2];
const bottom = (r: Rect) => r[1] + r[3];
function union(a: Rect, b: Rect): Rect {
  return bounds(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(right(a), right(b)), Math.max(bottom(a), bottom(b)))!;
}
function distance(a: Rect, b: Rect) {
  const dx = Math.max(0, a[0] - right(b), b[0] - right(a));
  const dy = Math.max(0, a[1] - bottom(b), b[1] - bottom(a));
  return Math.hypot(dx, dy) + 0.15 * Math.abs(a[0] + a[2] / 2 - b[0] - b[2] / 2);
}
export function matchCaptionToRegions(caption: Rect, regions: readonly Rect[]): number {
  let best = -1, score = Infinity;
  regions.forEach((rect, index) => {
    const d = distance(rect, caption);
    if (d < score) {
      score = d;
      best = index;
    }
  });
  return best;
}

export function mergeFigureRects(rects: readonly Rect[], captions: readonly Rect[] = []): Rect[] {
  const groups: Rect[] = [];
  for (const rect of rects) {
    let a = rect;
    for (let i = 0; i < groups.length;) {
      const b = groups[i]!;
      const dx = Math.max(a[0], b[0]) - Math.min(right(a), right(b));
      const dy = Math.max(a[1], b[1]) - Math.min(bottom(a), bottom(b));
      const captionIndex = matchCaptionToRegions(a, captions);
      const shared = captionIndex === matchCaptionToRegions(b, captions);
      const caption = captions[captionIndex];
      // Side-by-side diagrams can have a wide gutter. Join them only when
      // one caption spans both panel centers just below their shared baseline.
      const spans = caption && [a, b].every((r) => {
        const center = r[0] + r[2] / 2;
        const gap = caption[1] - bottom(r);
        return center >= caption[0] && center <= right(caption) && gap >= -0.01 && gap < 0.1;
      });
      const overlap = dx < -0.5 * Math.min(a[2], b[2]) && dy < -0.5 * Math.min(a[3], b[3]);
      const adjacent = ((spans || dx <= (captions.length ? 0.1 : 0.045)) && dy < -0.3 * Math.min(a[3], b[3])) ||
        (dy <= 0.04 && dx < -0.3 * Math.min(a[2], b[2]));
      if (overlap || (shared && adjacent)) {
        a = union(a, b);
        groups.splice(i, 1);
        i = 0;
      } else i++;
    }
    groups.push(a);
  }
  return groups.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

function opened(origin: Pick<Origin, "key" | "attachmentKey">) {
  const [library, itemKey] = origin.key.split(":");
  const reader = Array.from<any>(Zotero.Reader._readers ?? []).find((r) => {
    try {
      const a = r._item;
      return !r._isTabClosed && a?.isPDFAttachment?.() && !a.deleted && !(a.parentItem ?? a).deleted &&
        a.libraryID === Number(library) && (a.parentItem ?? a).key === itemKey &&
        (!origin.attachmentKey || a.key === origin.attachmentKey);
    } catch {
      return false; // A Reader can be torn down while another tab opens.
    }
  });
  const internal = unwrap(reader?._internalReader);
  const view = unwrap(internal?._lastView ?? internal?._primaryView);
  const viewWin = view?._iframeWindow ?? reader?._iframeWindow;
  const frame = unwrap(viewWin);
  const app = unwrap(frame?.PDFViewerApplication);
  const doc = unwrap(app?.pdfDocument);
  if (!doc) throw fault("unsupported", "Open the PDF in Zotero");
  const att = reader._item;
  const ref = { libraryID: att.libraryID, itemKey, attachmentKey: att.key };
  const current = (app.pdfViewer?.currentPageNumber ?? 0) - 1;
  const pageIndex = current >= 0 ? current : internal._state?.primaryViewStats?.pageIndex ?? 0;
  return { view, viewWin, frame, doc, att, ref, pageIndex };
}
type OpenPDF = ReturnType<typeof opened>;

async function bounded<T>(fn: () => Promise<T>, ms: number, deadline = Infinity, cancel?: () => void) {
  ms = Math.min(ms, deadline - Date.now());
  if (ms <= 0) throw fault("unsupported", "PDF operation timed out");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(fault("unsupported", "PDF operation timed out"));
        cancel?.();
      }, ms);
    });
    return await Promise.race([fn(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
function canvasFor(frame: any, width: number, height: number) {
  const canvas = frame.document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return { canvas, ctx };
}
function png(canvas: any) {
  return String(canvas.toDataURL("image/png")).split(",")[1]!;
}
// Vector artwork has no intrinsic pixel limit. Spend the entire canvas budget on the
// selection, independently of zoom. 32 Mi pixels is 128 MiB for one RGBA surface.
const EXPORT_PIXELS = 32 * 1024 * 1024;
const EXPORT_EDGE = 16384;
async function withRegion<T>(pdf: OpenPDF, page: any, rect: Rect, edge: number | "export", deadline: number,
  use: (canvas: any) => T | Promise<T>, recordImages = false): Promise<T> {
  if (Date.now() >= deadline) throw fault("unsupported", "PDF operation timed out");
  page = unwrap(page);
  const [x, y, w, h] = rect;
  const baseVp = unwrap(page.getViewport(intoFrame(pdf.frame, { scale: 1 })));
  const { width, height } = baseVp;
  const long = Math.max(width * w, height * h);
  const scale = edge === "export"
    ? Math.min(EXPORT_EDGE / long, Math.sqrt(EXPORT_PIXELS / (width * w * height * h)))
    : edge / long;
  if (!(scale > 0 && Number.isFinite(scale))) throw fault("invalid", "Invalid PDF geometry");
  const viewport = unwrap(page.getViewport(intoFrame(pdf.frame, { scale, offsetX: -width * scale * x, offsetY: -height * scale * y })));
  const pixels = edge === "export" ? Math.floor : Math.round;
  const { canvas, ctx } = canvasFor(pdf.frame, pixels(width * w * scale), pixels(height * h * scale));
  try {
    // Zotero's PDF.js otherwise applies the reader's night/sepia palette to this canvas.
    if (edge === "export") ctx.skipBlender = true;
    let task: any;
    await bounded(() => {
      task = unwrap(page.render(intoFrame(pdf.frame, { canvas, canvasContext: ctx, viewport, background: "#ffffff", recordImages })));
      return task.promise;
    }, edge === "export" ? 30000 : 4000, deadline, () => task?.cancel?.());
    return await use(canvas);
  } finally {
    canvas.width = canvas.height = 0;
  }
}
async function render(pdf: OpenPDF, page: any, pageIndex: number, rect: Rect, edge: number, deadline = Infinity) {
  page = unwrap(page);
  const renderer = pdf.view._pdfRenderer;
  if (renderer?.renderRegionCrops) {
    try {
      const box = pdfBounds(page, pdf.frame, rect);
      if (!box) throw fault("invalid", "Invalid PDF geometry");
      const boxes = [box];
      const crops = unwrap(await bounded<any>(() => renderer.renderRegionCrops(pageIndex, cloneFor(pdf.viewWin, boxes)), 3000, deadline));
      const url = String(crops[0]);
      if (url.startsWith("data:image/png;base64,")) {
        const img = new pdf.frame.Image();
        img.src = url;
        await bounded(() => img.decode(), 2000, deadline);
        const scale = Math.min(1, edge / Math.max(img.naturalWidth, img.naturalHeight));
        const { canvas, ctx } = canvasFor(pdf.frame, img.naturalWidth * scale, img.naturalHeight * scale);
        try {
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          return png(canvas);
        } finally {
          canvas.width = canvas.height = 0;
        }
      }
    } catch {
      // Reading Mode is optional. PDF.js uses the same rotated viewport.
    }
  }
  return withRegion(pdf, page, rect, edge, deadline, png);
}

function blockText(node: any): string {
  if (typeof node === "string") return node;
  return node?.text ?? Array.from<any>(node?.content ?? []).map(blockText).join("");
}
export function sdtRegions(blocks: any[], index: number, viewport: Viewport) {
  const graphics: Rect[] = [], tables: Rect[] = [], captions: Caption[] = [];
  for (const b of blocks) {
    const type = b?.type;
    if (!["caption", "image", "graphic", "figure", "table"].includes(type)) continue;
    const parts: Rect[] = [];
    for (const entry of Array.from<any>(b.anchor?.pageRects ?? [])) {
      const [page, ...coords] = Array.from<number>(entry);
      if (page !== index) continue;
      const rect = normalizePdfRect(coords, viewport);
      if (rect) parts.push(rect);
    }
    if (!parts.length) continue;
    const rect = parts.reduce(union);
    if (type === "caption") {
      const text = blockText(b).trim();
      if (parseCaptionRef(text)) captions.push({ rect, text });
    } else if (rect[2] >= 0.002 && rect[3] >= 0.002 && rect[2] * rect[3] >= 0.002) {
      (type === "table" ? tables : graphics).push(rect);
    }
  }
  // SDT also calls author lists and diagram labels tables. Require a
  // numbered table caption on this page and take its nearest table.
  const rects = [...graphics];
  for (const caption of captions) {
    if (parseCaptionRef(caption.text)?.kind !== "Table") continue;
    const table = tables[matchCaptionToRegions(caption.rect, tables)];
    if (table && distance(table, caption.rect) < 0.22 && !rects.includes(table)) rects.push(table);
  }
  return { rects, captions };
}

// PDF.js records three normalized corners per painted image. Include the
// fourth corner for skewed images. Ignore icons and scanned page backgrounds.
function imageRegions(coords: number[]) {
  const rects: Rect[] = [];
  for (let i = 0; i + 5 < coords.length; i += 6) {
    const [x, y, a, b, c, d] = coords.slice(i, i + 6) as [number, number, number, number, number, number];
    const rect = bounds(Math.min(x, a, c, a + c - x), Math.min(y, b, d, b + d - y),
      Math.max(x, a, c, a + c - x), Math.max(y, b, d, b + d - y));
    if (rect && rect[2] > 0.04 && rect[3] > 0.04 && rect[2] * rect[3] < 0.9) rects.push(rect);
  }
  return rects;
}

async function pdfLines(page: any, viewport: Viewport, deadline: number) {
  const content = unwrap(await bounded<any>(() => page.getTextContent(), 2000, deadline));
  const lines: Caption[] = [];
  for (const item of Array.from<any>(content.items)) {
    if (!item.str?.trim() || !item.transform) continue;
    const [a, b, c, d, x, y] = item.transform;
    const scale = item.width / (Math.hypot(a, b) || 1);
    const rect = normalizePdfRect([x, y, x + a * scale + c, y + b * scale + d], viewport);
    if (!rect) continue;
    const last = lines.at(-1);
    if (last && Math.abs(last.rect[1] - rect[1]) < 0.006 && Math.abs(rect[0] - right(last.rect)) < 0.035) {
      last.text += " " + item.str.trim();
      last.rect = union(last.rect, rect);
    } else lines.push({ text: item.str.trim(), rect });
  }
  return lines;
}

// A vector-only plot may have no image operators. Use the gap between the
// caption and the adjacent paragraph, constrained to the caption's column.
function graphicGap(caption: Caption, lines: Caption[]) {
  const r = caption.rect;
  const below = parseCaptionRef(caption.text)?.kind === "Table";
  const near = below ? bottom(r) : r[1];
  const column = r[2] > 0.45 || (r[0] < 0.5 && right(r) > 0.5) ? [0.06, 0.94] : r[0] >= 0.5 ? [0.5, 0.95] : [0.05, 0.5];
  let far = below ? 0.94 : 0.06;
  for (const line of lines) {
    if (line.text.length < 35 || line.rect[0] >= column[1]! || right(line.rect) <= column[0]!) continue;
    if (below && line.rect[1] > near) far = Math.min(far, line.rect[1]);
    if (!below && bottom(line.rect) < near) far = Math.max(far, bottom(line.rect));
  }
  return Math.abs(far - near) > 0.09 ? bounds(column[0]!, near, column[1]!, far) : null;
}

async function discover(pdf: OpenPDF, page: any, index: number, blocks: any[] | undefined, label: string, deadline: number) {
  page = unwrap(page);
  const viewport = unwrap(page.getViewport(intoFrame(pdf.frame, { scale: 1 })));
  let native: { rects: Rect[]; captions: Caption[] } = { rects: [], captions: [] };
  let sdtOk = !!blocks;
  try {
    if (blocks) native = sdtRegions(blocks, index, viewport);
  } catch (e) {
    sdtOk = false;
    if (typeof Zotero !== "undefined") Zotero.debug?.("zotero-chat: sdtRegions page " + index + ": " + e);
  }
  const { captions } = native;
  const rects = [...native.rects];
  const lines = await pdfLines(page, viewport, deadline).catch((e) => {
    if (typeof Zotero !== "undefined") Zotero.debug?.("zotero-chat: pdfLines page " + index + ": " + e);
    return [];
  });
  for (const line of lines) {
    const ref = parseCaptionRef(line.text);
    if (ref && !captions.some((c) => parseCaptionRef(c.text)?.label === ref.label)) captions.push(line);
  }
  // Only full-page renders record image coordinates. A crop would poison
  // PDF.js's page-level cache with positions relative to the crop.
  try {
    if (!page.imageCoordinates && (!rects.length || captions.length > rects.length))
      await withRegion(pdf, page, whole, 320, deadline, () => {}, true);
    for (const image of imageRegions(Array.from(page.imageCoordinates ?? []))) {
      if (!native.rects.some((r) => contains(r, image))) rects.push(image);
    }
  } catch {
    // Caption gaps and SDT remain usable without raster metadata.
  }
  const groups = mergeFigureRects(rects, captions.map((c) => c.rect));
  const pairs = new Map<number, Caption>();
  // Resolve competing captions by proximity. Do not let a distant mention
  // steal a region from its own caption.
  for (const c of captions) {
    const n = matchCaptionToRegions(c.rect, groups);
    const region = groups[n];
    const prev = pairs.get(n);
    const limit = parseCaptionRef(c.text)?.kind === "Table" ? 0.22 : 0.18;
    if (region && distance(region, c.rect) < limit) {
      if (!prev || distance(region, c.rect) < distance(region, prev.rect)) pairs.set(n, c);
    } else {
      const gap = graphicGap(c, lines);
      if (gap) pairs.set(groups.push(gap) - 1, c);
    }
  }
  const candidates = groups.map((rect, n): FigureCandidate => {
    const caption = pairs.get(n)?.text;
    const name = caption && parseCaptionRef(caption)?.label;
    return {
      id: pdf.att.key + ":" + index + ":" + n,
      label: name || "Graphic " + (n + 1),
      pageIndex: index, pageLabel: label, rect, caption,
      source: native.rects.some((r) => contains(rect, r)) ? "sdt" : "pdfjs",
    };
  });
  return { candidates, sdtOk };
}

function contains(outer: Rect, inner: Rect) {
  return outer[0] <= inner[0] + 0.005 && outer[1] <= inner[1] + 0.005 &&
    right(outer) >= right(inner) - 0.005 && bottom(outer) >= bottom(inner) - 0.005;
}

type PageFigures = { candidates: FigureCandidate[]; sdt: boolean; bytes: number };
const pages = new Map<string, PageFigures>();
let cacheBytes = 0;

function cachedPage(key: string) {
  const hit = pages.get(key);
  if (hit) {
    pages.delete(key);
    pages.set(key, hit);
  }
  return hit;
}

function cachePage(key: string, candidates: FigureCandidate[], sdt: boolean) {
  // Budget two bytes per code unit including the base64 strings, plus
  // space for the page, candidate objects, rectangles and map entries.
  let bytes = 256 + 2 * key.length;
  for (const c of candidates)
    bytes += 512 + 2 * (c.id.length + c.label.length + c.pageLabel.length + (c.caption?.length ?? 0) + (c.thumbnail?.data.length ?? 0));
  if (bytes > CACHE_BYTES) return;
  cacheBytes -= pages.get(key)?.bytes ?? 0;
  pages.delete(key);
  pages.set(key, { candidates, sdt, bytes });
  cacheBytes += bytes;
  while (cacheBytes > CACHE_BYTES) {
    const oldest = pages.keys().next().value!;
    cacheBytes -= pages.get(oldest)!.bytes;
    pages.delete(oldest);
  }
}

function nearbyPages(current: number, total: number) {
  const indices = [current];
  const count = Math.min(total, SCAN_PAGES);
  for (let distance = 1; indices.length < count; distance++) {
    if (current - distance >= 0) indices.push(current - distance);
    if (current + distance < total && indices.length < count) indices.push(current + distance);
  }
  return indices;
}

export async function detectFigures(origin: Origin, opts: { pageIndex?: number; pageOnly?: boolean } = {}): Promise<FigureCandidate[]> {
  const pdf = opened(origin);
  const current = opts.pageIndex ?? pdf.pageIndex;
  if (!Number.isInteger(current) || current < 0 || current >= pdf.doc.numPages) throw fault("invalid", "Page outside PDF");
  const deadline = Date.now() + SCAN_MS;
  const hash = await bounded(() => pdfHash(pdf.ref), 2000, deadline).catch(() => undefined);
  const stamp = hash ?? pdf.att.dateModified;
  const key = stamp && pdf.att.id != null ? pdf.att.id + ":" + stamp + ":" : undefined;
  let pack: any;
  const figures: FigureCandidate[] = [];
  const indices = opts.pageOnly ? [current] : nearbyPages(current, pdf.doc.numPages);
  for (const index of indices) {
    if (index !== current && Date.now() >= deadline) break;
    const label = String(pdf.view._pageLabels?.[index] || index + 1);
    const fallback: FigureCandidate = {
      id: pdf.att.key + ":" + index + ":page", source: "page", label: "Whole page (p." + label + ")",
      pageIndex: index, pageLabel: label, rect: whole,
    };
    try {
      const cached = key ? cachedPage(key + index) : undefined;
      const canUseSDT = pack === undefined ? !!Zotero.SDT?.getReader : !!pack;
      if (cached && (cached.sdt || !canUseSDT) &&
        (index !== current || cached.candidates.some((c) => c.source === "page"))) {
        figures.push(...cached.candidates.filter((c) => c.source !== "page" || index === current));
        continue;
      }
      const page = unwrap(await bounded<any>(() => pdf.doc.getPage(index + 1), 2500, deadline));
      if (pack === undefined) {
        pack = await bounded<any>(() => Zotero.SDT?.getReader?.(pdf.att.id, { isPriority: true }), 2000, deadline).catch(() => null) ?? null;
      }
      let blocks: any[] | undefined;
      if (pack) {
        try {
          blocks = Array.from(await bounded<any>(() => pack.getPageBlocks(index), 1000, deadline));
        } catch {
          pack = null; // Do not pay a timeout on every remaining page.
        }
      }
      const { candidates, sdtOk } = cached && !pack
        ? { candidates: cached.candidates.filter((c) => c.source !== "page"), sdtOk: cached.sdt }
        : await discover(pdf, page, index, blocks, label, deadline);
      if (index === current) candidates.push(fallback);
      if (!opts.pageOnly) {
        for (const [i, candidate] of candidates.entries()) {
          if (Date.now() >= deadline) break;
          if (candidate.thumbnail) continue;
          const data = await render(pdf, page, index, candidate.rect, 240, deadline).catch(() => null);
          if (data) candidates[i] = { ...candidate, thumbnail: { mime: "image/png", data } };
        }
        if (key && Date.now() < deadline) cachePage(key + index, candidates, sdtOk);
      }
      figures.push(...candidates);
    } catch (e) {
      if (typeof Zotero !== "undefined") Zotero.debug?.("zotero-chat: detectFigures page " + index + ": " + e);
      if (index === current) figures.push(fallback);
    }
  }
  return figures;
}

async function figurePage(pdf: OpenPDF, pageIndex: number, rect: Rect) {
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= pdf.doc.numPages ||
    rect.length !== 4 || !rect.every(Number.isFinite) || rect[0] < 0 || rect[1] < 0 ||
    rect[2] <= 0 || rect[3] <= 0 || right(rect) > 1.000001 || bottom(rect) > 1.000001)
    throw fault("invalid", "Invalid figure bounds");
  return unwrap(await bounded<any>(() => pdf.doc.getPage(pageIndex + 1), 3000));
}

/** Go straight to PDF.js. The reader's renderRegionCrops cache and chat PNGs are preview-sized. */
export async function renderFigurePNG(ref: ZoteroRef) {
  const { itemKey, attachmentKey, pageIndex, rect } = ref;
  if (!itemKey || !attachmentKey || pageIndex == null || !rect) throw new Error("Missing PDF selection");
  const pdf = opened({ key: `${ref.libraryID}:${itemKey}`, attachmentKey });
  const page = await figurePage(pdf, pageIndex, rect);
  return withRegion(pdf, page, rect, "export", Infinity, async canvas => {
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
    if (!blob?.size) throw new Error("Could not encode the figure as PNG");
    return { width: canvas.width as number, height: canvas.height as number, bytes: new Uint8Array(await blob.arrayBuffer()) };
  });
}

export async function renderFigureCrop(origin: Origin, candidate: Crop): Promise<ContextChip> {
  const pdf = opened(origin);
  const { pageIndex, pageLabel, rect } = candidate;
  const page = await figurePage(pdf, pageIndex, rect);
  const data = await render(pdf, page, pageIndex, rect, MAX_EDGE);
  if (!data) throw fault("unsupported", "Cannot render this figure");
  const name = candidate.label.replace(/(?:\s*(?:·\s*|\()p\.\s*[^)·]+\)?)+$/i, "").trim();
  return {
    id: "figure:" + pdf.att.key + ":" + pageIndex + ":" + rect.join(","),
    kind: "area", label: name + " · p." + pageLabel, auto: false, pinned: false,
    ref: { ...pdf.ref, pageIndex, pageLabel, rect: [...rect] },
    image: { mime: "image/png", data }, text: candidate.caption,
  };
}

export async function selectedFigure(origin: Origin, text: string, pageIndex: number = opened(origin).pageIndex, selection?: readonly number[]) {
  const figures = await detectFigures(origin, { pageIndex, pageOnly: true });
  const regions = figures.filter((c) => c.source !== "page");
  const label = parseCaptionRef(text)?.label;
  let candidate = regions.find((c) => c.label === label);
  if (!candidate && selection && regions.length) {
    const pdf = opened(origin);
    const page = unwrap(await bounded<any>(() => pdf.doc.getPage(pageIndex + 1), 2500));
    const rect = normalizePdfRect(selection, unwrap(page.getViewport(intoFrame(pdf.frame, { scale: 1 }))));
    if (rect) candidate = regions[matchCaptionToRegions(rect, regions.map((c) => c.rect))];
  }
  return renderFigureCrop(origin, candidate ?? figures[0]!);
}
