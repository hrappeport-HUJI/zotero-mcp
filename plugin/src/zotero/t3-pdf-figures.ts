// Trial & Main T3 figure overlay. Belongs to panel.js, including when the Reader menu warms it on idle.
import type { DraggedFigure, FigureCandidate, PaperKey } from "../t3/contracts.ts";
import type { Origin } from "../t3/papers.ts";
import type { ContextChip } from "../types.ts";
import { unwrap } from "./open.ts";
import { detectFigures, renderFigureCrop } from "./t3-figures.ts";
import type { exportFigure } from "./figure-export.ts";

type Rect = FigureCandidate["rect"];
type Box = [number, number, number, number];
type Drag = { x: number; y: number; w: number; h: number };
export type Crop = Omit<DraggedFigure, "paperKey">;
export type CropHandle = "move" | "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export const FIGURE_DRAG_MS = 10_000;
const RESIZE_HANDLES: readonly Exclude<CropHandle, "move">[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const DRAG_THRESHOLD_PX = 5;

interface Options {
  show(win: any): void;
  attach(event: { paperKey: PaperKey; chip: ContextChip }): void;
  exportFigure?: typeof exportFigure;
  setDragged(fig: DraggedFigure | null): void;
  allowed(): boolean;
  select?(sel: { origin: Origin; crop: Crop } | null): void;
  setDropHover?(active: boolean): void;
}

export function shortFigureLabel(label: string): string {
  return label.trim().replace(/^Extended Data /i, "ED ").replace(/^Supplementary /i, "Supp ")
    .replace(/\bFig(?:ure)?\.?\s+/i, "Fig ");
}

const clamp = (n: number) => Math.min(1, Math.max(0, n));

export function paddedFigureRect([x, y, w, h]: Rect, pad = 0.02): Box {
  const left = clamp(x - pad), top = clamp(y - pad);
  return [left, top, clamp(x + w + pad) - left, clamp(y + h + pad) - top];
}

export function subCropToPageRect(drag: Drag, [x, y, w, h]: Rect): Box | null {
  const left = clamp(x + clamp(drag.x) * w), top = clamp(y + clamp(drag.y) * h);
  const width = clamp(x + clamp(drag.x + drag.w) * w) - left;
  const height = clamp(y + clamp(drag.y + drag.h) * h) - top;
  return width >= 0.015 && height >= 0.015 ? [left, top, width, height] : null;
}

export function hitFigure(x: number, y: number, candidates: readonly FigureCandidate[]): FigureCandidate | null {
  let best: FigureCandidate | null = null;
  let bestArea = Infinity;
  for (const c of candidates) {
    const [left, top, w, h] = c.rect;
    if (x >= left && x <= left + w && y >= top && y <= top + h) {
      const area = w * h;
      if (area < bestArea) {
        best = c;
        bestArea = area;
      }
    }
  }
  return best;
}

export function pageRectToStageRect([px, py, pw, ph]: Rect, [ox, oy, ow, oh]: Rect): Box {
  if (ow <= 0 || oh <= 0) return [0, 0, 1, 1];
  const left = clamp((px - ox) / ow);
  const top = clamp((py - oy) / oh);
  const right = clamp((px + pw - ox) / ow);
  const bottom = clamp((py + ph - oy) / oh);
  return [left, top, Math.max(0, right - left), Math.max(0, bottom - top)];
}

export function resizeCropRect(start: Box, handle: CropHandle, dx: number, dy: number, min = 0.02): Box {
  let [left, top, w, h] = start;
  let right = left + w;
  let bottom = top + h;
  if (handle === "move") {
    const x = Math.min(Math.max(0, left + dx), Math.max(0, 1 - w));
    const y = Math.min(Math.max(0, top + dy), Math.max(0, 1 - h));
    return [x, y, w, h];
  }
  const lim = Math.min(1, Math.max(0, min));
  if (handle.includes("w")) left = Math.min(Math.max(0, left + dx), right - lim);
  if (handle.includes("e")) right = Math.max(Math.min(1, right + dx), left + lim);
  if (handle.includes("n")) top = Math.min(Math.max(0, top + dy), bottom - lim);
  if (handle.includes("s")) bottom = Math.max(Math.min(1, bottom + dy), top + lim);
  return [left, top, right - left, bottom - top];
}

export function toMainWindowPoint(
  win: any,
  frame: any,
  e: { clientX: number; clientY: number; screenX?: number; screenY?: number },
): { x: number; y: number } {
  let x = e.clientX;
  let y = e.clientY;
  let cur = unwrap(frame);
  const targetWin = unwrap(win);
  for (let hop = 0; cur && cur !== targetWin && hop < 8; hop++) {
    const fe = unwrap(cur.frameElement);
    if (!fe || typeof fe.getBoundingClientRect !== "function") {
      if (
        Number.isFinite(e.screenX) &&
        Number.isFinite(e.screenY) &&
        Number.isFinite(targetWin?.mozInnerScreenX) &&
        Number.isFinite(targetWin?.mozInnerScreenY)
      ) {
        return { x: e.screenX! - targetWin.mozInnerScreenX, y: e.screenY! - targetWin.mozInnerScreenY };
      }
      return { x: e.clientX, y: e.clientY };
    }
    const r = fe.getBoundingClientRect();
    x += r.left;
    y += r.top;
    cur = unwrap(fe.ownerDocument?.defaultView);
  }
  return { x, y };
}

export function isOverChatPanel(win: any, pt: { x: number; y: number }): boolean {
  const panel = unwrap(win)?.document?.getElementById?.("zmc-panel");
  if (!panel || panel.hidden) return false;
  const r = panel.getBoundingClientRect?.();
  if (!r || r.width <= 0 || r.height <= 0) return false;
  return pt.x >= r.left && pt.x <= r.right && pt.y >= r.top && pt.y <= r.bottom;
}

export function isAnnotationToolActive(toolType: unknown): boolean {
  return typeof toolType === "string" && toolType !== "" && toolType !== "pointer";
}

export function clearReaderPointer(reader: any, doc?: Document): void {
  const internal = unwrap(reader?._internalReader);
  const views = new Set<any>();
  const last = unwrap(internal?._lastView);
  const primary = unwrap(internal?._primaryView);
  if (last) views.add(last);
  if (primary) views.add(primary);
  for (const view of views) {
    try {
      view._clearPointerAction?.();
      view.action = null;
      view.pointerDownPosition = null;
      view._pointerDownTriggered = false;
      view._pointerDownTap = null;
      view._autoScroll?.disable?.();
      view._nativeTextSelection?.clear?.();
      view._nativeTextSelection?.handlePointerUp?.();
      view.setSelection?.();
      view._render?.();
    } catch { /* ignore partially torn-down views */ }
  }
  try {
    doc?.defaultView?.getSelection?.()?.removeAllRanges?.();
  } catch { /* ignore detached frames */ }
}

const STYLE_ID = "za-fig-overlay-style";
const CSS = `
.za-fig-layer { position:absolute; inset:0; pointer-events:none; z-index:4; user-select:none; direction:ltr; container-type:inline-size }
.za-fig-layer--tool, .za-fig-layer--cropping .za-fig-box, .za-fig-layer--cropping .za-fig-crop-ready { display:none }
.za-fig-box, .za-fig-crop-ready, .za-fig-surface, .za-fig-crop-box { position:absolute; pointer-events:none; border-radius:4px }
.za-fig-box--hover, .za-fig-box:focus-within { outline:1.5px dashed #2978c6; outline-offset:2px }
.za-fig-box--selected, .za-fig-crop-ready { pointer-events:auto; cursor:grab; background:rgba(41,120,198,0.12);
  outline:1.5px solid #2978c6; outline-offset:0; touch-action:none }
.za-fig-box--selected.za-fig-box--hover { outline:1.5px solid #2978c6; outline-offset:0 }
.za-fig-box--dragging, .za-fig-crop-ready--dragging { cursor:grabbing }
.za-fig-bar, .za-fig-strip { position:absolute; display:flex; align-items:center; pointer-events:auto;
  background:#15324ef2; color:white; border:1px solid #ffffff80; border-radius:14px;
  box-shadow:0 1px 4px #132c4430; white-space:nowrap; font:500 11px/1.25 system-ui,sans-serif }
.za-fig-bar { top:2px; right:2px; opacity:.32; transition:opacity .12s; z-index:2;
  transform:translateX(max(0px, calc(100% - var(--za-end, 100cqw) + 5px))) }
.za-fig-box--hover .za-fig-bar, .za-fig-box--selected .za-fig-bar, .za-fig-crop-ready .za-fig-bar,
  .za-fig-bar:hover, .za-fig-bar:focus-within { opacity:1 }
.za-fig-layer button { margin:0; padding:4px 7px; border:0; border-radius:14px; background:none;
  font:inherit; color:inherit; cursor:pointer; appearance:none }
.za-fig-layer button:hover, .za-fig-layer button:focus-visible { background:#ffffff30 }
.za-fig-layer .za-fig-crop, .za-fig-layer .za-fig-clear { display:inline-flex; align-items:center; justify-content:center; padding:3px 6px }
.za-fig-bar svg { width:13px; height:13px; display:block }
.za-fig-layer button:disabled { cursor:progress; opacity:.65 }
.za-fig-result { position:absolute; top:calc(100% + 3px); right:0; border-radius:8px; pointer-events:none;
  padding:4px 7px; background:#15324e; color:white; max-width:210px; white-space:normal; width:max-content }
.za-fig-result:empty { display:none }
.za-fig-box:not(.za-fig-box--selected,.za-fig-box--hover,:focus-within) .za-fig-bar:not(:hover) :is(.za-fig-copy,.za-fig-save) { display:none }
.za-fig-layer .za-fig-clear { display:none; font-size:13px; line-height:1; padding:3px 7px }
.za-fig-box--selected .za-fig-clear, .za-fig-crop-ready .za-fig-clear { display:inline-flex }
.za-fig-surface { pointer-events:auto; touch-action:none; overflow:hidden; outline:1.5px dashed #2978c6; z-index:6 }
.za-fig-surface--draw { cursor:crosshair; background:rgba(41,120,198,0.06) }
.za-fig-crop-box { pointer-events:auto; cursor:move; outline:1.5px solid #2978c6; border-radius:2px;
  box-shadow:0 0 0 9999px rgba(15,23,42,0.34); touch-action:none }
.za-fig-h { position:absolute; width:10px; height:10px; box-sizing:border-box; border-radius:50%;
  background:#fff; border:2px solid #2978c6; pointer-events:auto; touch-action:none;
  transform:translate(-50%,-50%); box-shadow:0 1px 2px rgba(0,0,0,0.3) }
.za-fig-h--nw { top:0; left:0; cursor:nwse-resize }
.za-fig-h--n { top:0; left:50%; cursor:ns-resize }
.za-fig-h--ne { top:0; left:100%; cursor:nesw-resize }
.za-fig-h--e { top:50%; left:100%; cursor:ew-resize }
.za-fig-h--se { top:100%; left:100%; cursor:nwse-resize }
.za-fig-h--s { top:100%; left:50%; cursor:ns-resize }
.za-fig-h--sw { top:100%; left:0; cursor:nesw-resize }
.za-fig-h--w { top:50%; left:0; cursor:ew-resize }
.za-fig-strip { z-index:7; padding-left:9px; padding-right:3px; gap:2px; cursor:default }
.za-fig-strip button { font-weight:600; color:#bfe4ff; padding:3px 7px }
.za-fig-strip .za-fig-cancel { color:#e2e8f0; font-weight:500 }
`;

function place(el: HTMLElement, [x, y, w, h]: Rect) {
  el.style.left = x * 100 + "%";
  el.style.top = y * 100 + "%";
  el.style.width = w * 100 + "%";
  el.style.height = h * 100 + "%";
}

const SVG_NS = "http://www.w3.org/2000/svg";
const XHTML_NS = "http://www.w3.org/1999/xhtml";
const CROP_ICON = ["M4.6 1.8v9.6h9.6", "M1.8 4.6h9.6v9.6"];

function toolIcon(doc: Document, paths: string[]) {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const p = doc.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

function button(parent: HTMLElement, name: string, text: string, title: string) {
  const el = parent.ownerDocument.createElement("button");
  el.className = name;
  el.type = "button";
  el.textContent = text;
  el.title = title;
  el.setAttribute("aria-label", title);
  parent.append(el);
  return el;
}

function closestMatch(target: unknown, selector: string): boolean {
  const fn = (target as { closest?: (s: string) => unknown } | null)?.closest;
  return typeof fn === "function" && !!fn.call(target, selector);
}

function cropMode(
  layer: HTMLElement,
  c: FigureCandidate,
  initialPageRect: Rect | null,
  clearPointer: () => void,
  onDone: (rect: Box) => void,
  onCancel: () => void,
  mode: "button" | "hold-c" = "button",
  win?: any,
) {
  const doc = layer.ownerDocument;
  const isHold = mode === "hold-c";
  const frameWin = doc.defaultView;
  const outer = paddedFigureRect(c.rect, 0.03);
  const surface = doc.createElement("div");
  surface.className = "za-fig-surface";
  surface.tabIndex = -1;
  place(surface, outer);

  // Keep the strip as a sibling of surface so surface's overflow:hidden never clips it.
  const strip = doc.createElement("div");
  strip.className = "za-fig-strip";
  strip.style.left = outer[0] * 100 + "%";
  const topPx = outer[1] * (layer.getBoundingClientRect().height || 0);
  if (outer[1] < 0.05 || (topPx > 0 && topPx < 34)) {
    strip.style.top = `calc(${outer[1] * 100}% + 4px)`;
  } else {
    strip.style.top = `calc(${outer[1] * 100}% - 30px)`;
  }

  const status = doc.createElement("span");
  status.setAttribute("aria-live", "polite");
  strip.append(status);
  const fullBtn = button(strip, "za-fig-full", "Full figure", "Select the whole figure");
  const doneBtn = button(strip, "za-fig-done", "Done", "Finish adjusting crop");
  const cancelBtn = button(strip, "za-fig-cancel", "Cancel", "Cancel cropping");

  const cropBox = doc.createElement("div");
  cropBox.className = "za-fig-crop-box";
  const handles = new Map<Exclude<CropHandle, "move">, HTMLElement>();
  for (const h of RESIZE_HANDLES) {
    const el = doc.createElement("div");
    el.className = `za-fig-h za-fig-h--${h}`;
    el.dataset.zaHandle = h;
    handles.set(h, el);
    cropBox.append(el);
  }

  let stageRect: Box | null = initialPageRect ? pageRectToStageRect(initialPageRect, outer) : null;
  let drag:
    | { id: number; mode: "draw"; x0: number; y0: number }
    | { id: number; mode: CropHandle; x0: number; y0: number; start: Box }
    | undefined;
  let closed = false;

  function setHandlesVisible(on: boolean) {
    for (const el of handles.values()) el.style.display = on ? "" : "none";
  }

  function paint() {
    if (stageRect) {
      surface.classList.remove("za-fig-surface--draw");
      place(cropBox, stageRect);
      if (!cropBox.parentElement) surface.append(cropBox);
      setHandlesVisible(!drag || drag.mode !== "draw");
      status.textContent = isHold ? "Adjust crop · release C to finish" : "Adjust crop · Enter or";
      fullBtn.style.display = "none";
      doneBtn.style.display = isHold ? "none" : "";
    } else {
      surface.classList.add("za-fig-surface--draw");
      cropBox.remove();
      status.textContent = isHold ? "Drag to crop · release C to finish" : "Drag to crop ·";
      fullBtn.style.display = isHold ? "none" : "";
      doneBtn.style.display = "none";
    }
  }

  function stagePoint(e: PointerEvent) {
    const r = surface.getBoundingClientRect();
    const w = r.width || 1;
    const h = r.height || 1;
    return { x: clamp((e.clientX - r.left) / w), y: clamp((e.clientY - r.top) / h) };
  }

  function releaseDrag() {
    if (drag && surface.hasPointerCapture?.(drag.id)) surface.releasePointerCapture?.(drag.id);
    drag = undefined;
  }

  function teardown() {
    if (closed) return false;
    closed = true;
    releaseDrag();
    clearPointer();
    doc.removeEventListener("keydown", key, true);
    doc.removeEventListener("pointerdown", outside, true);
    if (isHold) {
      doc.removeEventListener("keyup", onHoldEnd, true);
      if (win && win !== doc) win.removeEventListener?.("keyup", onHoldEnd, true);
      frameWin?.removeEventListener?.("blur", onHoldBlur);
      if (win && win !== frameWin) win.removeEventListener?.("blur", onHoldBlur);
    }
    strip.remove();
    surface.remove();
    layer.classList.remove("za-fig-layer--cropping");
    return true;
  }

  function finishHold() {
    if (drag) releaseDrag();
    const valid = stageRect && subCropToPageRect({ x: stageRect[0], y: stageRect[1], w: stageRect[2], h: stageRect[3] }, outer);
    if (valid) confirm();
    else cancel();
  }

  function onHoldEnd(e: KeyboardEvent) {
    if (!isHold || e.key.toLowerCase() !== "c") return;
    e.preventDefault();
    e.stopPropagation();
    finishHold();
  }

  function onHoldBlur() {
    if (!isHold) return;
    finishHold();
  }

  function cancel() {
    if (!teardown()) return;
    onCancel();
  }

  function confirm() {
    if (!stageRect) return;
    const finalRect = subCropToPageRect({ x: stageRect[0], y: stageRect[1], w: stageRect[2], h: stageRect[3] }, outer);
    if (!finalRect) return;
    if (!teardown()) return;
    onDone(finalRect);
  }

  function key(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    } else if (e.key === "Enter" && stageRect) {
      e.preventDefault();
      e.stopPropagation();
      confirm();
    }
  }

  function outside(e: PointerEvent) {
    const t = e.target as Node;
    if (!surface.contains(t) && !strip.contains(t)) cancel();
  }

  function handleFor(target: unknown): CropHandle | "draw" {
    for (const [name, el] of handles) {
      if (target === el || el.contains?.(target as Node)) return name;
    }
    if (stageRect && (target === cropBox || cropBox.contains?.(target as Node))) return "move";
    return "draw";
  }

  doc.addEventListener("keydown", key, true);
  doc.addEventListener("pointerdown", outside, true);
  if (isHold) {
    doc.addEventListener("keyup", onHoldEnd, true);
    if (win && win !== doc) win.addEventListener?.("keyup", onHoldEnd, true);
    frameWin?.addEventListener?.("blur", onHoldBlur);
    if (win && win !== frameWin) win.addEventListener?.("blur", onHoldBlur);
  }
  fullBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    stageRect = pageRectToStageRect(c.rect, outer);
    if (!isHold && initialPageRect === null) {
      confirm();
      return;
    }
    paint();
    surface.focus?.({ preventScroll: true });
  });
  doneBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    confirm();
  });
  cancelBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    cancel();
  });
  strip.addEventListener("pointerdown", (e) => e.stopPropagation());
  strip.addEventListener("mousedown", (e) => e.stopPropagation());
  surface.addEventListener("mousedown", (e) => e.stopPropagation());
  surface.addEventListener("click", (e) => e.stopPropagation());
  surface.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    clearPointer();
    if (drag || e.button !== 0) return;
    e.preventDefault();
    const p = stagePoint(e);
    const kind = handleFor(e.target);
    surface.setPointerCapture?.(e.pointerId);
    if (kind === "draw") {
      drag = { id: e.pointerId, mode: "draw", x0: p.x, y0: p.y };
      stageRect = [p.x, p.y, 0, 0];
      setHandlesVisible(false);
      place(cropBox, stageRect);
      if (!cropBox.parentElement) surface.append(cropBox);
    } else {
      drag = { id: e.pointerId, mode: kind, x0: p.x, y0: p.y, start: [...stageRect!] };
    }
  });
  surface.addEventListener("pointermove", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    e.stopPropagation();
    const p = stagePoint(e);
    if (drag.mode === "draw") {
      const x = Math.min(drag.x0, p.x);
      const y = Math.min(drag.y0, p.y);
      stageRect = [x, y, Math.abs(p.x - drag.x0), Math.abs(p.y - drag.y0)];
      place(cropBox, stageRect);
    } else {
      stageRect = resizeCropRect(drag.start, drag.mode, p.x - drag.x0, p.y - drag.y0);
      place(cropBox, stageRect);
    }
  });
  surface.addEventListener("pointerup", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    e.stopPropagation();
    clearPointer();
    const finished = drag;
    const p = stagePoint(e);
    releaseDrag();
    if (finished.mode === "draw") {
      const x = Math.min(finished.x0, p.x);
      const y = Math.min(finished.y0, p.y);
      const w = Math.abs(p.x - finished.x0);
      const h = Math.abs(p.y - finished.y0);
      stageRect = subCropToPageRect({ x, y, w, h }, outer) ? [x, y, w, h] : null;
      if (!isHold && initialPageRect === null && stageRect) {
        confirm();
        return;
      }
    } else {
      stageRect = resizeCropRect(finished.start, finished.mode, p.x - finished.x0, p.y - finished.y0);
    }
    paint();
    surface.focus?.({ preventScroll: true });
  });
  surface.addEventListener("pointercancel", () => {
    releaseDrag();
    paint();
  });
  surface.addEventListener("lostpointercapture", () => {
    if (!drag) return;
    releaseDrag();
    paint();
  });

  layer.classList.add("za-fig-layer--cropping");
  layer.append(surface, strip);
  clearPointer();
  paint();
  surface.focus?.({ preventScroll: true });
  return () => {
    teardown();
  };
}

function figureDrag(opts: Options) {
  let handle: HTMLElement | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  function end(owner?: HTMLElement) {
    if (!handle || (owner && !owner.contains(handle))) return;
    clearTimeout(timer);
    handle = undefined;
    opts.setDragged(null);
  }
  function start(e: DragEvent, button: HTMLElement, paperKey: PaperKey, c: FigureCandidate) {
    e.stopPropagation();
    end();
    const { pageIndex, pageLabel, label, caption, rect } = c;
    const payload = { pageIndex, pageLabel, label, caption, rect };
    // Store the crop first. Gecko can strip the custom type on the way out of the PDF frame.
    handle = button;
    opts.setDragged({ paperKey, ...payload });
    timer = setTimeout(() => end(), FIGURE_DRAG_MS);
    if (!e.dataTransfer) return;
    e.dataTransfer.effectAllowed = "copy";
    e.dataTransfer.setData("text/plain", "zotero-figure-drag");
    try {
      e.dataTransfer.setData("application/x-zotero-figure", JSON.stringify(payload));
    } catch { /* the composer can consume the shared copy */ }
  }
  return { start, end };
}

function createGhost(win: any, label: string) {
  const doc = unwrap(win)?.document;
  if (!doc?.documentElement || typeof doc.createElementNS !== "function") return null;
  const el = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
  el.className = "za-fig-ghost";
  el.style.cssText =
    "position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;display:inline-flex;align-items:center;" +
    "gap:6px;padding:5px 10px;border-radius:14px;background:#15324ef2;color:#fff;" +
    "border:1.5px solid #2978c6;box-shadow:0 4px 14px rgba(0,0,0,0.28);font:600 11px/1.2 system-ui,sans-serif;white-space:nowrap";
  const name = doc.createElementNS(XHTML_NS, "span");
  name.textContent = shortFigureLabel(label);
  const badge = doc.createElementNS(XHTML_NS, "span");
  badge.style.cssText = "display:none;font-weight:500;color:#93c5fd";
  badge.textContent = "Drop in chat";
  el.append(name, badge);
  doc.documentElement.append(el);
  return {
    move(pt: { x: number; y: number }, over: boolean) {
      el.style.left = pt.x + 14 + "px";
      el.style.top = pt.y + 14 + "px";
      el.style.borderColor = over ? "#60a5fa" : "#2978c6";
      badge.style.display = over ? "" : "none";
    },
    remove() {
      el.remove();
    },
  };
}

function wirePointerDrag(
  target: HTMLElement,
  draggingClass: string,
  reader: any,
  bar: HTMLElement,
  getCrop: () => Crop | null,
  canDrag: () => boolean,
  add: (crop: Crop) => Promise<boolean>,
  opts: Options,
  clearPointer: () => void,
  registerActiveCancel: (cancel: (() => void) | undefined) => void,
) {
  const doc = target.ownerDocument;
  const win = reader._window;
  let active:
    | {
        id: number;
        x0: number;
        y0: number;
        dragging: boolean;
        over: boolean;
        ghost: ReturnType<typeof createGhost>;
        crop: Crop;
      }
    | undefined;

  function cleanup() {
    if (!active) return;
    const st = active;
    active = undefined;
    registerActiveCancel(undefined);
    clearPointer();
    target.classList.remove(draggingClass);
    if (target.hasPointerCapture?.(st.id)) target.releasePointerCapture?.(st.id);
    st.ghost?.remove();
    if (st.over) opts.setDropHover?.(false);
    target.removeEventListener("pointermove", onMove);
    target.removeEventListener("pointerup", onUp);
    target.removeEventListener("pointercancel", onCancel);
    target.removeEventListener("lostpointercapture", onCancel);
    doc.removeEventListener("keydown", onKey, true);
    win?.removeEventListener?.("keydown", onKey, true);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || !active) return;
    e.preventDefault();
    e.stopPropagation();
    cleanup();
  }

  function onMove(e: PointerEvent) {
    if (!active || active.id !== e.pointerId) return;
    e.stopPropagation();
    if (!active.dragging) {
      if (Math.hypot(e.clientX - active.x0, e.clientY - active.y0) < DRAG_THRESHOLD_PX) return;
      active.dragging = true;
      target.classList.add(draggingClass);
      active.ghost = createGhost(win, active.crop.label);
    }
    const pt = toMainWindowPoint(win, doc.defaultView, e);
    const over = isOverChatPanel(win, pt);
    if (over !== active.over) {
      active.over = over;
      opts.setDropHover?.(over);
    }
    active.ghost?.move(pt, over);
  }

  function onUp(e: PointerEvent) {
    if (!active || active.id !== e.pointerId) return;
    e.stopPropagation();
    clearPointer();
    const shouldAdd = active.dragging && active.over;
    const crop = active.crop;
    cleanup();
    if (shouldAdd) void add(crop);
  }

  function onCancel() {
    cleanup();
  }

  target.addEventListener("mousedown", (e) => {
    if (bar.contains(e.target as Node) || !canDrag()) return;
    e.preventDefault();
    e.stopPropagation();
  });
  target.addEventListener("dragstart", (e) => {
    if (bar.contains(e.target as Node)) return;
    e.preventDefault();
    e.stopPropagation();
  });
  target.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || bar.contains(e.target as Node) || !canDrag()) return;
    const crop = getCrop();
    if (!crop) return;
    // Prevent compatibility mousedown so Zotero's capture-phase reader handler never starts text selection.
    e.preventDefault();
    e.stopPropagation();
    clearPointer();
    cleanup();
    target.setPointerCapture?.(e.pointerId);
    active = { id: e.pointerId, x0: e.clientX, y0: e.clientY, dragging: false, over: false, ghost: null, crop };
    registerActiveCancel(cleanup);
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onCancel);
    target.addEventListener("lostpointercapture", onCancel);
    doc.addEventListener("keydown", onKey, true);
    win?.addEventListener?.("keydown", onKey, true);
  });

  return cleanup;
}

function mountPage(
  page: HTMLElement,
  n: number,
  candidates: FigureCandidate[],
  origin: Origin,
  reader: any,
  add: (crop: Crop) => Promise<boolean>,
  drag: ReturnType<typeof figureDrag>,
  canUse: () => boolean,
  opts: Options,
  selection: {
    selectFigure(pageNum: number, c: FigureCandidate): void;
    selectCrop(pageNum: number, crop: Crop): void;
    clear(notify?: boolean): void;
    isCropping(): boolean;
    setCropping(on: boolean): void;
  },
) {
  const doc = page.ownerDocument;
  const clearPointer = () => clearReaderPointer(reader, doc);
  const layer = doc.createElement("div");
  layer.className = "za-fig-layer";
  layer.dataset.zaPage = String(n);
  // Zotero's _iframeWindow capture mousedown runs before this layer listener, so clear the pointer state it just set.
  const onLayerMouseDown = (e: MouseEvent) => {
    clearPointer();
    e.stopPropagation();
  };
  layer.addEventListener("mousedown", onLayerMouseDown, true);

  let exitCrop: (() => void) | undefined;
  let cancelDrag: (() => void) | undefined;
  let selectedCandidate: FigureCandidate | null = null;
  let readyCrop: { el: HTMLElement; figure: FigureCandidate; crop: Crop; disposeDrag: () => void } | null = null;
  let downPoint: { x: number; y: number } | null = null;

  function cropOf(c: FigureCandidate): Crop {
    return {
      pageIndex: c.pageIndex,
      pageLabel: c.pageLabel,
      label: c.label,
      ...(c.caption !== undefined ? { caption: c.caption } : {}),
      rect: c.rect,
    };
  }

  function figureBar(crop: Crop) {
    const bar = doc.createElement("div");
    bar.className = "za-fig-bar";
    // Small crops near the left margin still need a reachable toolbar.
    bar.style.setProperty?.("--za-end", (crop.rect[0] + crop.rect[2]) * 100 + "cqw");
    for (const name of ["pointerdown", "mousedown", "click"]) bar.addEventListener(name, (e) => e.stopPropagation());
    const run = opts.exportFigure;
    if (run) {
      const result = doc.createElement("span");
      result.className = "za-fig-result";
      result.setAttribute("role", "status");
      bar.append(result);
      const copy = button(bar, "za-fig-copy", "", "Copy image to clipboard at high resolution");
      const save = button(bar, "za-fig-save", "", "Save high-resolution PNG…");
      copy.append(toolIcon(doc, ["M6 6h8v8H6z", "M10 3V2H2v8h1"]));
      save.append(toolIcon(doc, ["M8 2v8m-3-3 3 3 3-3", "M2 11v3h12v-3"]));
      let timer: ReturnType<typeof setTimeout> | undefined;
      for (const btn of [copy, save]) btn.addEventListener("click", async () => {
        if (btn.disabled || !canUse()) return;
        copy.disabled = save.disabled = true;
        clearTimeout(timer);
        result.textContent = "Exporting…";
        const att = reader._item;
        const ref = { libraryID: att.libraryID, itemKey: (att.parentItem ?? att).key, attachmentKey: att.key,
          pageIndex: crop.pageIndex, pageLabel: crop.pageLabel, rect: crop.rect };
        try {
          result.textContent = await run(reader._window, ref, crop.label, btn === copy ? "copy" : "save") ?? "";
        } catch (e: any) {
          result.textContent = e?.message || "Could not export image";
        } finally {
          copy.disabled = save.disabled = false;
          timer = setTimeout(() => { result.textContent = ""; }, 3500);
        }
      });
    }
    const handle = button(bar, "za-fig-drag", shortFigureLabel(crop.label), "Add " + crop.label + " to chat");
    handle.addEventListener("click", async () => {
      if (handle.disabled || !canUse()) return;
      handle.disabled = true;
      try { await add(crop); } finally { handle.disabled = false; }
    });
    return { bar, handle };
  }

  function removeReadyCrop() {
    if (!readyCrop) return;
    for (const { box } of boxes) box.hidden = false;
    readyCrop.disposeDrag();
    readyCrop.el.remove();
    readyCrop = null;
  }

  function mountReadyCrop(figure: FigureCandidate, rect: Box) {
    clearVisualSelection();
    // Only offer the crop's toolbar while it replaces the full figure.
    for (const { box, candidate } of boxes) box.hidden = candidate === figure;
    const crop: Crop = {
      pageIndex: figure.pageIndex,
      pageLabel: figure.pageLabel,
      label: figure.label + " (crop)",
      ...(figure.caption !== undefined ? { caption: figure.caption } : {}),
      rect,
    };
    const el = doc.createElement("div");
    el.className = "za-fig-crop-ready";
    place(el, rect);
    const { bar } = figureBar(crop);
    const reCrop = button(bar, "za-fig-crop", "", "Adjust crop (or hold C)");
    reCrop.append(toolIcon(doc, CROP_ICON));
    reCrop.addEventListener("click", () => {
      if (!canUse()) return;
      openCrop(figure, rect, "button");
    });
    const clearBtn = button(bar, "za-fig-clear", "×", "Clear crop");
    clearBtn.addEventListener("click", () => {
      selection.clear(true);
    });
    el.append(bar);
    const disposeDrag = wirePointerDrag(
      el,
      "za-fig-crop-ready--dragging",
      reader,
      bar,
      () => readyCrop?.crop ?? null,
      () => canUse() && !!readyCrop,
      add,
      opts,
      clearPointer,
      (cancel) => { cancelDrag = cancel; },
    );
    readyCrop = { el, figure, crop, disposeDrag };
    layer.append(el);
    selection.selectCrop(n, crop);
  }

  function openCrop(c: FigureCandidate, initialRect: Rect | null, mode: "button" | "hold-c" = "button") {
    exitCrop?.();
    cancelDrag?.();
    const restore = readyCrop ? { figure: readyCrop.figure, rect: readyCrop.crop.rect as Box } : null;
    selection.setCropping(true);
    exitCrop = cropMode(
      layer,
      c,
      initialRect,
      clearPointer,
      (finalRect) => {
        exitCrop = undefined;
        selection.setCropping(false);
        mountReadyCrop(c, finalRect);
      },
      () => {
        exitCrop = undefined;
        selection.setCropping(false);
        if (restore) mountReadyCrop(restore.figure, restore.rect);
      },
      mode,
      reader._window,
    );
  }

  const boxes = candidates.map((c) => {
    const box = doc.createElement("div");
    box.className = "za-fig-box";
    place(box, c.rect);
    const { bar, handle } = figureBar(cropOf(c));
    handle.draggable = true;
    handle.addEventListener("dragstart", (e) => {
      if (!canUse()) return e.preventDefault();
      drag.start(e, handle, origin.key, c);
    });
    handle.addEventListener("dragend", () => drag.end(handle));
    const cropBtn = button(bar, "za-fig-crop", "", "Crop subfigure (or hold C)");
    cropBtn.append(toolIcon(doc, CROP_ICON));
    cropBtn.addEventListener("click", () => {
      if (!canUse()) return;
      openCrop(c, null, "button");
    });
    const clearBtn = button(bar, "za-fig-clear", "×", "Clear figure highlight");
    clearBtn.addEventListener("click", () => {
      selection.clear(true);
    });
    box.append(bar);
    const disposeDrag = wirePointerDrag(
      box,
      "za-fig-box--dragging",
      reader,
      bar,
      () => (selectedCandidate === c ? cropOf(c) : null),
      () => canUse() && selectedCandidate === c,
      add,
      opts,
      clearPointer,
      (cancel) => { cancelDrag = cancel; },
    );
    layer.append(box);
    return { box, candidate: c, rect: c.rect, disposeDrag };
  });

  function clearVisualSelection() {
    selectedCandidate = null;
    for (const entry of boxes) entry.box.classList.remove("za-fig-box--selected");
    removeReadyCrop();
    cancelDrag?.();
  }

  function applySelection(c: FigureCandidate) {
    removeReadyCrop();
    selectedCandidate = c;
    for (const entry of boxes) entry.box.classList.toggle("za-fig-box--selected", entry.candidate === c);
  }

  function onPagePointerDown(e: PointerEvent) {
    downPoint = null;
    if (e.button !== 0 || !canUse() || selection.isCropping() || exitCrop) return;
    if (
      closestMatch(e.target, ".za-fig-bar, .za-fig-surface, .za-fig-strip, .za-fig-crop-ready, a, button, input, textarea, [data-annotation-id]")
    )
      return;
    downPoint = { x: e.clientX, y: e.clientY };
  }

  function onPagePointerUp(e: PointerEvent) {
    const start = downPoint;
    downPoint = null;
    if (!start || !canUse() || selection.isCropping() || exitCrop) return;
    if (e.detail > 1 || Math.hypot(e.clientX - start.x, e.clientY - start.y) > DRAG_THRESHOLD_PX) return;
    const winSel = doc.defaultView?.getSelection?.();
    if (winSel && !winSel.isCollapsed) return;
    const selectedAnns = unwrap(reader._internalReader)?._state?.selectedAnnotationIDs;
    if (Array.isArray(selectedAnns) && selectedAnns.length > 0) return;
    const r = layer.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    const hit = hitFigure(x, y, candidates);
    if (hit) selection.selectFigure(n, hit);
    else selection.clear(true);
  }

  function hover(e: MouseEvent) {
    const r = layer.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    for (const { box, rect: [left, top, w, h] } of boxes)
      box.classList.toggle("za-fig-box--hover", x >= left && x <= left + w && y >= top && y <= top + h);
  }
  function leave() {
    for (const { box } of boxes) box.classList.remove("za-fig-box--hover");
  }
  function clearAll() {
    exitCrop?.();
    selection.setCropping(false);
    clearVisualSelection();
    drag.end(layer);
    leave();
  }

  page.addEventListener("pointerdown", onPagePointerDown);
  page.addEventListener("pointerup", onPagePointerUp);
  page.addEventListener("mousemove", hover, { passive: true });
  page.addEventListener("mouseleave", leave);
  page.append(layer);
  return {
    page,
    layer,
    applySelection,
    clearSelection: clearVisualSelection,
    startHoldCrop() {
      if (!canUse() || exitCrop || cancelDrag) return false;
      if (readyCrop) {
        openCrop(readyCrop.figure, readyCrop.crop.rect, "hold-c");
        return true;
      }
      if (selectedCandidate) {
        openCrop(selectedCandidate, null, "hold-c");
        return true;
      }
      return false;
    },
    tool(active: boolean) {
      layer.classList.toggle("za-fig-layer--tool", active);
      if (active) {
        clearAll();
        selection.clear(true);
      }
    },
    dispose() {
      clearAll();
      for (const entry of boxes) entry.disposeDrag();
      layer.removeEventListener("mousedown", onLayerMouseDown, true);
      page.removeEventListener("pointerdown", onPagePointerDown);
      page.removeEventListener("pointerup", onPagePointerUp);
      page.removeEventListener("mousemove", hover);
      page.removeEventListener("mouseleave", leave);
      layer.remove();
    },
  };
}

const usingTool = (reader: any) => isAnnotationToolActive(unwrap(reader._internalReader)?._state?.tool?.type);
const live = (reader: any) => !reader._isTabClosed && reader._item?.isPDFAttachment?.() &&
  !reader._item.deleted && !reader._item.parentItem?.deleted;

function watchReader(reader: any, doc: Document, bus: any, opts: Options, drag: ReturnType<typeof figureDrag>) {
  const att = reader._item, parent = att.parentItem ?? att;
  const origin: Origin = { key: `${att.libraryID}:${parent.key}`, attachmentKey: att.key, title: parent.getDisplayTitle?.() ?? parent.key };
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS;
  const mounted = new Map<number, ReturnType<typeof mountPage>>();
  const detections = new WeakMap<HTMLElement, Promise<FigureCandidate[]>>();
  let closed = false, toolActive = usingTool(reader), cropping = false, hasSelection = false;
  let activePageNum: number | null = null;
  const current = () => !closed && opts.allowed() && live(reader) && reader._item.key === origin.attachmentKey &&
    `${att.libraryID}:${(att.parentItem ?? att).key}` === origin.key;
  const canUse = () => current() && !usingTool(reader);

  const selection = {
    selectFigure(pageNum: number, c: FigureCandidate) {
      clearReaderPointer(reader, doc);
      for (const [n, entry] of mounted) {
        if (n === pageNum) entry.applySelection(c);
        else entry.clearSelection();
      }
      hasSelection = true;
      activePageNum = pageNum;
      opts.select?.({
        origin,
        crop: {
          pageIndex: c.pageIndex,
          pageLabel: c.pageLabel,
          label: c.label,
          ...(c.caption !== undefined ? { caption: c.caption } : {}),
          rect: c.rect,
        },
      });
    },
    selectCrop(pageNum: number, crop: Crop) {
      clearReaderPointer(reader, doc);
      for (const [n, entry] of mounted) {
        if (n !== pageNum) entry.clearSelection();
      }
      hasSelection = true;
      activePageNum = pageNum;
      opts.select?.({ origin, crop });
    },
    clear(notify = true) {
      for (const entry of mounted.values()) entry.clearSelection();
      activePageNum = null;
      if (hasSelection) {
        hasSelection = false;
        if (notify) opts.select?.(null);
      } else if (notify) {
        opts.select?.(null);
      }
    },
    isCropping: () => cropping,
    setCropping: (on: boolean) => { cropping = on; },
  };

  function onDocKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      if (cropping || !hasSelection || e.currentTarget !== doc) return;
      e.preventDefault();
      e.stopPropagation();
      selection.clear(true);
      return;
    }
    if (e.key.toLowerCase() !== "c" || e.repeat || e.metaKey || e.ctrlKey || e.altKey || cropping || !hasSelection || !canUse()) return;
    if (e.currentTarget === reader._window) {
      const tabID = reader._tabID;
      const selectedID = unwrap(reader._window)?.Zotero_Tabs?.selectedID;
      if (tabID && selectedID && tabID !== selectedID) return;
    }
    if (
      (e.target as HTMLElement | null)?.isContentEditable ||
      closestMatch(e.target, "input, textarea, select, [contenteditable], #zmc-panel")
    )
      return;
    const entry = activePageNum != null ? mounted.get(activePageNum) : undefined;
    if (!entry?.startHoldCrop()) return;
    e.preventDefault();
    e.stopPropagation();
  }

  async function add(crop: Crop) {
    if (!canUse()) return false;
    try {
      opts.show(reader._window);
      const chip = await renderFigureCrop(origin, crop);
      if (!current()) return false;
      opts.attach({ paperKey: origin.key, chip });
      return true;
    } catch (e) {
      if (!closed) Zotero.logError(e);
      return false;
    }
  }

  async function render(page: HTMLElement) {
    const n = Number(page.dataset.pageNumber);
    if (!Number.isInteger(n) || n < 1 || !current()) return;
    let found = detections.get(page);
    if (!found) {
      found = detectFigures(origin, { pageIndex: n - 1, pageOnly: true })
        .then((all) => all.filter((c) => c.source !== "page"));
      detections.set(page, found);
    }
    const figures = await found;
    if (!current() || !page.isConnected || Number(page.dataset.pageNumber) !== n) return;
    if (!figures.length) {
      detections.delete(page); // SDT may still be loading on the first render.
      return;
    }
    const prev = mounted.get(n);
    if (prev?.page === page) {
      // PDF.js can remove custom children when rebuilding the canvas on zoom.
      if (!prev.layer.isConnected) page.append(prev.layer);
      return;
    }
    prev?.dispose();
    const entry = mountPage(page, n, figures, origin, reader, add, drag, canUse, opts, selection);
    entry.tool(toolActive);
    mounted.set(n, entry);
  }
  function enqueue(page: HTMLElement) {
    void render(page).catch((e) => {
      detections.delete(page);
      if (!closed) Zotero.debug?.("zotero-chat: PDF figure overlay: " + e);
    });
  }
  function scan() {
    if (closed) return;
    // A long PDF has a placeholder div for every page. Only inspect pages with rendered content.
    for (const page of doc.querySelectorAll<HTMLElement>(".page[data-page-number]"))
      if (page.dataset.loaded === "true" || page.querySelector("canvas")) enqueue(page);
  }
  function rendered(event: any) {
    if (closed) return;
    const n = Number(unwrap(event)?.pageNumber);
    if (!Number.isInteger(n) || n < 1) return;
    const page = doc.querySelector<HTMLElement>('.page[data-page-number="' + n + '"]');
    if (page) enqueue(page);
  }
  // PDF.js calls listeners from its own JS compartment, unlike DOM event targets.
  function listener(cb: (event: any) => void) {
    const cu = typeof Components !== "undefined" ? Components.utils : undefined;
    try {
      if (cu?.exportFunction && doc.defaultView) return cu.exportFunction(cb, doc.defaultView);
    } catch { /* same-compartment listeners need no export */ }
    return cb;
  }
  const onRender = listener(rendered), onLoad = listener(scan);
  function dispose() {
    closed = true;
    doc.removeEventListener("keydown", onDocKey, true);
    if (reader._window && reader._window !== doc) reader._window.removeEventListener?.("keydown", onDocKey, true);
    try { bus.off("pagerendered", onRender); } catch { /* unloaded PDF.js */ }
    try { bus.off("pagesloaded", onLoad); } catch { /* unloaded PDF.js */ }
    style.remove();
    for (const entry of mounted.values()) entry.dispose();
    mounted.clear();
    if (hasSelection) {
      hasSelection = false;
      activePageNum = null;
      opts.select?.(null);
    }
  }
  try {
    doc.addEventListener("keydown", onDocKey, true);
    if (reader._window && reader._window !== doc) reader._window.addEventListener?.("keydown", onDocKey, true);
    bus.on("pagerendered", onRender);
    bus.on("pagesloaded", onLoad);
    doc.head.append(style);
    scan();
  } catch (e) {
    dispose();
    throw e;
  }
  return {
    doc, bus, current, dispose,
    sync() {
      const active = usingTool(reader);
      for (const [n, entry] of mounted) {
        if (!entry.page.isConnected || (!entry.layer.isConnected && !entry.page.querySelector("canvas"))) {
          entry.dispose();
          mounted.delete(n);
          continue;
        }
        if (!entry.layer.isConnected) entry.page.append(entry.layer);
        if (active !== toolActive) entry.tool(active);
      }
      toolActive = active;
    },
  };
}

export function installPdfFigureOverlays(opts: Options): () => void {
  const readers = new Map<any, ReturnType<typeof watchReader>>();
  const drag = figureDrag(opts);
  let timer: ReturnType<typeof setTimeout> | undefined, disposed = false;
  function remove(reader: any) {
    const watch = readers.get(reader);
    readers.delete(reader);
    try { watch?.dispose(); } catch { /* the frame may already be gone */ }
  }
  function sync() {
    if (disposed) return;
    clearTimeout(timer);
    if (!opts.allowed()) return dispose();
    const open = new Set<any>(Zotero.Reader._readers ?? []);
    for (const reader of readers.keys()) if (!open.has(reader)) remove(reader);
    let polling = false;
    for (const reader of open) {
      try {
        if (!live(reader)) {
          if (!reader._isTabClosed && !reader._item) polling = true;
          remove(reader);
          continue;
        }
        polling = true; // includes readers still initializing their iframe
        const internal = unwrap(reader._internalReader);
        const view = unwrap(internal?._lastView ?? internal?._primaryView);
        const frame = unwrap(view?._iframeWindow);
        const app = unwrap(frame?.PDFViewerApplication);
        const doc = frame?.document, bus = unwrap(app?.eventBus);
        const watch = readers.get(reader);
        if (watch && watch.doc === doc && watch.bus === bus && watch.current()) watch.sync();
        else {
          remove(reader);
          if (doc?.head && bus?.on && bus?.off && app.pdfDocument)
            readers.set(reader, watchReader(reader, doc, bus, opts, drag));
        }
      } catch { remove(reader); } // A tab may close mid-sync.
    }
    if (polling) timer = setTimeout(sync, 500);
  }
  const id = Zotero.Notifier.registerObserver({
    notify() {
      if (disposed) return;
      // The tab notification can precede insertion into Reader._readers.
      clearTimeout(timer);
      timer = setTimeout(sync, 100);
    },
  }, ["tab"], "za-pdf-figures");
  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    Zotero.Notifier.unregisterObserver(id);
    drag.end();
    opts.setDropHover?.(false);
    for (const reader of readers.keys()) remove(reader);
  }
  sync();
  return dispose;
}
