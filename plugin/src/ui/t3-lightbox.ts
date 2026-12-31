// Shared blow-up Lightbox modal with Fit/100% zoom, explicit Go-to-source, drag-to-crop overlay,
// and reusable read-only inspection modal (for exact outgoing message & sent context).
import type { ReadingHost, ZoteroRef } from "../types.ts";
import { copyText, env, flashCheck, h, icon, setKids, svg } from "./dom.ts";

export type NormRect = [number, number, number, number];

export function hasGenuinePdfRef(ref?: ZoteroRef | null): boolean {
  if (!ref) return false;
  if (!ref.attachmentKey && !ref.itemKey && !ref.annotationKey) return false;
  return (
    (ref.pageLabel !== undefined && ref.pageLabel !== "") ||
    ref.pageIndex !== undefined ||
    !!ref.annotationKey
  );
}

export function formatPageBadge(ref?: ZoteroRef | null, fallbackPageLabel?: string): string {
  if (fallbackPageLabel) return `p.${fallbackPageLabel}`;
  if (ref?.pageLabel) return `p.${ref.pageLabel}`;
  if (ref?.pageIndex !== undefined) return `p.${ref.pageIndex + 1}`;
  return "";
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function normalizeRect(x1: number, y1: number, x2: number, y2: number): NormRect {
  const left = clamp01(Math.min(x1, x2));
  const top = clamp01(Math.min(y1, y2));
  const right = clamp01(Math.max(x1, x2));
  const bottom = clamp01(Math.max(y1, y2));
  const round = (n: number) => Math.round(n * 1000) / 1000;
  return [round(left), round(top), round(Math.max(0, right - left)), round(Math.max(0, bottom - top))];
}

function cropIcon(): SVGElement {
  return svg(
    "svg",
    {
      viewBox: "0 0 16 16",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.5",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    },
    svg("path", { d: "M4.5 1.8v9.7h9.7" }),
    svg("path", { d: "M1.8 4.5h9.7v9.7" }),
  );
}

function resolveContainer(root: HTMLElement | ShadowRoot): HTMLElement {
  if ("querySelector" in root) {
    const zmc = root.querySelector(".zmc") as HTMLElement | null;
    if (zmc) return zmc;
  }
  return root as HTMLElement;
}

export interface LightboxOptions {
  root: HTMLElement | ShadowRoot;
  src: string;
  label: string;
  pageLabel?: string | undefined;
  caption?: string | undefined;
  ref?: ZoteroRef | undefined;
  initialCrop?: readonly [number, number, number, number] | undefined;
  startCropping?: boolean | undefined;
  onOpen?: ((ref: ZoteroRef) => void) | undefined;
  onAdjustCrop?: ((normRect: NormRect) => void) | undefined;
  onEnterCrop?: ((from: HTMLElement) => void) | undefined;
  onCopy?: (() => void) | undefined;
  exportFigure?: ReadingHost["exportFigure"];
  returnFocusTo?: HTMLElement | null | undefined;
}

export interface ModalHandle {
  el: HTMLElement;
  close(): void;
}

/** Every open modal, whoever opened it, with the panel element it lies in: each holds a capturing keydown listener on its document. */
const openModals = new Set<{ host: HTMLElement; shut(): void }>();

/** Close all modals in `app`, for a panel that goes away or is drawn again. Focus is left alone: what they would return it to is going too. */
export function closeModals(app: HTMLElement): void {
  for (const m of [...openModals]) if (m.host === app || app.contains(m.host)) m.shut();
}

export function trackOverlay(host: HTMLElement, shut: () => void): () => void {
  const entry = { host, shut };
  openModals.add(entry);
  return () => { openModals.delete(entry); };
}

/** Keep Tab and Shift+Tab inside an open modal: from the last control to the first, and back. True when it moved focus. */
export function trapTab(modal: HTMLElement, e: KeyboardEvent): boolean {
  if (e.key !== "Tab") return false;
  const all = Array.from(modal.querySelectorAll("button, a[href], input, select, textarea, [tabindex]")) as HTMLElement[];
  const shown = (el: HTMLElement) => {
    for (let n: Node | null = el; n && n !== modal; n = n.parentNode) if ((n as HTMLElement).hidden) return false;
    return true;
  };
  const list = all.filter((el) => !(el as HTMLButtonElement).disabled && el.getAttribute("tabindex") !== "-1" && shown(el));
  e.preventDefault();
  e.stopPropagation();
  if (!list.length) return true;
  const root = (modal.getRootNode?.() ?? null) as (Document | ShadowRoot | null);
  const active = (root && "activeElement" in root ? root.activeElement : null) ?? (modal.ownerDocument ?? env.doc).activeElement;
  const i = list.indexOf(active as HTMLElement);
  const next = e.shiftKey ? (i <= 0 ? list[list.length - 1] : list[i - 1]) : (i < 0 || i >= list.length - 1 ? list[0] : list[i + 1]);
  next?.focus?.();
  return true;
}

export function openLightbox(opts: LightboxOptions): ModalHandle {
  const host = resolveContainer(opts.root);
  const doc = host.ownerDocument ?? env.doc; // the window it opens in, whichever window was mounted last
  const pg = formatPageBadge(opts.ref, opts.pageLabel);
  const canGoSource = !!opts.onOpen && !!opts.ref && hasGenuinePdfRef(opts.ref);
  let zoomFull = false;
  let cropping = Boolean(opts.startCropping && opts.onAdjustCrop);
  let dragStart: { x: number; y: number } | null = null;
  let activePointerId: number | null = null;
  let rectBeforeDrag: NormRect | null = null;
  let docDragBound = false;
  let pendingRect: NormRect | null = opts.initialCrop
    ? [
        clamp01(opts.initialCrop[0]),
        clamp01(opts.initialCrop[1]),
        clamp01(opts.initialCrop[2]),
        clamp01(opts.initialCrop[3]),
      ]
    : null;
  let closed = false;

  const unbindDocDrag = () => {
    if (!docDragBound) return;
    docDragBound = false;
    doc.removeEventListener("pointermove", onDocMove as EventListener);
    doc.removeEventListener("pointerup", onDocEnd as EventListener);
    doc.removeEventListener("pointercancel", onDocCancel as EventListener);
  };

  const entry = { host, shut: () => {
    if (closed) return;
    closed = true;
    openModals.delete(entry);
    unbindDocDrag();
    doc.removeEventListener("keydown", onKeydown as EventListener, true);
    box.remove();
  } };
  const close = () => {
    if (closed) return;
    entry.shut();
    opts.returnFocusTo?.focus?.();
  };

  const titleEl = h(
    "div.t3-lb__title",
    null,
    h("span.t3-lb__lbl", null, opts.label || "Figure"),
    pg ? h("span.t3-lb__pg", null, pg) : null,
  );

  const zoomBtn = h(
    "button.btn.btn--sm.btn--quiet.t3-lb__zoom",
    {
      type: "button",
      "aria-pressed": "false",
      onclick: () => {
        zoomFull = !zoomFull;
        paintZoom();
      },
    },
    "100%",
  ) as HTMLButtonElement;

  const shutBtn = h(
    "button.iconbtn.iconbtn--sm.t3-lb__x",
    { type: "button", "aria-label": "Close preview", title: "Close (Esc)", onclick: close },
    icon("close"),
  ) as HTMLButtonElement;

  const head = h("div.t3-lb__head", null, titleEl, h("div.t3-lb__head-acts", null, zoomBtn, shutBtn));

  const imgEl = h("img.t3-lb__img", {
    src: opts.src,
    alt: opts.label || "Figure",
    draggable: "false",
  }) as HTMLImageElement;

  const cropBox = h("div.t3-lb__crop-box", { hidden: true });
  const cropLayer = h(
    "div.t3-lb__crop-layer",
    {
      hidden: true,
      role: "application",
      "aria-label": "Drag over image to select crop region",
    },
    cropBox,
  );

  const paintCropBox = () => {
    if (!pendingRect || pendingRect[2] <= 0 || pendingRect[3] <= 0) {
      cropBox.hidden = true;
      return;
    }
    cropBox.hidden = false;
    cropBox.style.left = `${pendingRect[0] * 100}%`;
    cropBox.style.top = `${pendingRect[1] * 100}%`;
    cropBox.style.width = `${pendingRect[2] * 100}%`;
    cropBox.style.height = `${pendingRect[3] * 100}%`;
  };

  const pointToNorm = (e: PointerEvent): { x: number; y: number } => {
    const rect = imgEl.getBoundingClientRect?.() || cropLayer.getBoundingClientRect?.();
    if (!rect || !rect.width || !rect.height) return { x: 0, y: 0 };
    return {
      x: clamp01((e.clientX - rect.left) / rect.width),
      y: clamp01((e.clientY - rect.top) / rect.height),
    };
  };

  const releaseCapture = () => {
    if (activePointerId !== null) {
      try {
        cropLayer.releasePointerCapture?.(activePointerId);
      } catch {
        // ignore if capture was already released
      }
      activePointerId = null;
    }
  };

  const onDragStart = (e: PointerEvent) => {
    if (!cropping) return;
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    rectBeforeDrag = pendingRect ? [pendingRect[0], pendingRect[1], pendingRect[2], pendingRect[3]] : null;
    dragStart = pointToNorm(e);
    if (typeof e.pointerId === "number") {
      activePointerId = e.pointerId;
      try {
        cropLayer.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore in synthetic/unsupported pointer environments
      }
    }
    if (!docDragBound) {
      docDragBound = true;
      doc.addEventListener("pointermove", onDocMove as EventListener);
      doc.addEventListener("pointerup", onDocEnd as EventListener);
      doc.addEventListener("pointercancel", onDocCancel as EventListener);
    }
    pendingRect = [dragStart.x, dragStart.y, 0, 0];
    paintCropBox();
    syncFooter();
  };

  const onDragMove = (e: PointerEvent) => {
    if (!cropping || !dragStart) return;
    if (activePointerId !== null && typeof e.pointerId === "number" && e.pointerId !== activePointerId) return;
    e.preventDefault();
    const cur = pointToNorm(e);
    pendingRect = normalizeRect(dragStart.x, dragStart.y, cur.x, cur.y);
    paintCropBox();
  };

  const onDragEnd = (e: PointerEvent) => {
    if (!cropping || !dragStart) return;
    if (activePointerId !== null && typeof e.pointerId === "number" && e.pointerId !== activePointerId) return;
    e.preventDefault();
    const cur = pointToNorm(e);
    const next = normalizeRect(dragStart.x, dragStart.y, cur.x, cur.y);
    dragStart = null;
    releaseCapture();
    unbindDocDrag();
    if (next[2] >= 0.02 && next[3] >= 0.02) {
      pendingRect = next;
    } else {
      pendingRect = rectBeforeDrag;
    }
    rectBeforeDrag = null;
    paintCropBox();
    syncFooter();
  };

  const onDragCancel = (e: PointerEvent) => {
    if (!dragStart) return;
    if (activePointerId !== null && typeof e.pointerId === "number" && e.pointerId !== activePointerId) return;
    dragStart = null;
    releaseCapture();
    unbindDocDrag();
    pendingRect = rectBeforeDrag;
    rectBeforeDrag = null;
    paintCropBox();
    syncFooter();
  };

  const onDocMove = (e: PointerEvent) => onDragMove(e);
  const onDocEnd = (e: PointerEvent) => onDragEnd(e);
  const onDocCancel = (e: PointerEvent) => onDragCancel(e);

  cropLayer.addEventListener("pointerdown", onDragStart as EventListener);
  cropLayer.addEventListener("pointermove", onDragMove as EventListener);
  cropLayer.addEventListener("pointerup", onDragEnd as EventListener);
  cropLayer.addEventListener("pointercancel", onDragCancel as EventListener);

  const stageInner = h("div.t3-lb__pic", null, imgEl, cropLayer);
  const stage = h("div.t3-lb__stage", null, stageInner);

  const paintZoom = () => {
    zoomBtn.setAttribute("aria-pressed", String(zoomFull));
    zoomBtn.textContent = zoomFull ? "Fit" : "100%";
    zoomBtn.title = zoomFull ? "Fit image to window" : "View at 100% size";
    stage.classList.toggle("t3-lb__stage--full", zoomFull);
  };
  paintZoom();

  const captionEl = opts.caption ? h("div.t3-lb__caption", null, opts.caption) : null;
  const foot = h("div.t3-lb__foot");
  const result = h("div.t3-lb__result", { role: "status" });
  let exporting = false;
  const syncExport = () => {
    for (const b of exportButtons) b.disabled = exporting || (cropping && !validCrop());
  };
  const exportButtons = (["copy", "save"] as const).map(action => {
    const copy = action === "copy";
    const btn = h("button.btn.btn--sm.t3-lb__" + action + "-image", {
      type: "button", title: copy ? "Copy high-resolution image to clipboard" : "Save high-resolution PNG…",
      onclick: async () => {
        const ref = opts.ref;
        if (btn.disabled || !opts.exportFigure || !ref) return;
        const rect = cropping ? pendingRect : ref.rect;
        if (!rect || (cropping && !validCrop())) return;
        exporting = true;
        syncExport();
        result.textContent = "Exporting…";
        try {
          result.textContent = await opts.exportFigure({ ...ref, rect }, opts.label, action) ?? "";
        } catch (e: any) {
          result.textContent = e?.message || "Could not export image";
        } finally {
          exporting = false;
          syncExport();
        }
      },
    }, icon(copy ? "copy" : "download"), copy ? "Copy image" : "Save PNG") as HTMLButtonElement;
    return btn;
  });

  const validCrop = () => !!pendingRect && pendingRect[2] >= 0.02 && pendingRect[3] >= 0.02;

  const syncFooter = (focusControl = false) => {
    const canExport = opts.exportFigure && opts.ref?.itemKey && opts.ref.attachmentKey &&
      opts.ref.pageIndex != null && (cropping || opts.ref.rect);
    if (!exporting) result.textContent = "";
    syncExport();
    cropLayer.hidden = !cropping;
    stage.classList.toggle("t3-lb__stage--crop", cropping);
    if (cropping) {
      paintCropBox();
      const applyBtn = h(
        "button.btn.btn--sm.btn--solid.t3-lb__apply-crop",
        {
          type: "button",
          disabled: !validCrop() || undefined,
          onclick: () => {
            if (!validCrop() || !pendingRect) return;
            const out: NormRect = [pendingRect[0], pendingRect[1], pendingRect[2], pendingRect[3]];
            close();
            opts.onAdjustCrop?.(out);
          },
        },
        "Apply crop",
      ) as HTMLButtonElement;
      const cancelBtn = h(
        "button.btn.btn--sm.btn--quiet.t3-lb__cancel-crop",
        {
          type: "button",
          onclick: () => {
            cropping = false;
            dragStart = null;
            releaseCapture();
            unbindDocDrag();
            syncFooter(true);
          },
        },
        "Cancel",
      ) as HTMLButtonElement;
      setKids(
        foot,
        canExport ? exportButtons :
          h("span.t3-lb__crop-hint", null, validCrop() ? "Drag again to refine, then Apply crop." : "Drag on the image to crop."),
        h("span.t3-lb__crop-actions", null, cancelBtn, applyBtn),
      );
      if (focusControl) (applyBtn.disabled ? cancelBtn : applyBtn).focus?.();
      return;
    }

    const goBtn = canGoSource
      ? h(
          "button.btn.btn--sm.t3-lb__go",
          {
            type: "button",
            onclick: () => {
              const target = opts.ref!;
              close();
              opts.onOpen?.(target);
            },
          },
          icon("external"),
          pg ? `Go to source (${pg})` : "Go to source",
        )
      : null;

    const cropBtn =
      opts.onEnterCrop || opts.onAdjustCrop
        ? (h(
            "button.btn.btn--sm.btn--quiet.t3-lb__crop-btn",
            {
              type: "button",
              onclick: (e: Event) => {
                if (opts.onEnterCrop) {
                  const trigger = e.currentTarget as HTMLElement;
                  close();
                  opts.onEnterCrop(opts.returnFocusTo ?? trigger);
                  return;
                }
                cropping = true;
                zoomFull = false;
                paintZoom();
                syncFooter(true);
              },
            },
            cropIcon(),
            "Adjust crop",
          ) as HTMLButtonElement)
        : null;

    const copyBtn = h(
      "button.btn.btn--sm.btn--quiet.t3-lb__copy",
      {
        type: "button",
        onclick: () => {
          if (opts.onCopy) opts.onCopy();
          else void copyText(opts.caption ? `${opts.label}\n${opts.caption}` : opts.label);
          flashCheck(copyBtn);
        },
      },
      icon("copy"),
      canExport ? (opts.caption ? "Copy caption" : "Copy label") : "Copy",
    ) as HTMLButtonElement;

    const closeBtn = h(
      "button.btn.btn--sm.btn--quiet.t3-lb__close",
      { type: "button", onclick: close },
      "Close",
    );

    setKids(foot, canExport && exportButtons, goBtn, cropBtn, h("span.t3-lb__spacer"), copyBtn, closeBtn);
    if (focusControl) (cropBtn ?? shutBtn).focus?.();
  };

  const onKeydown = (e: KeyboardEvent) => {
    if (closed || e.defaultPrevented) return;
    if (e.isComposing || e.keyCode === 229) return;
    if (trapTab(box, e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (cropping) {
        cropping = false;
        dragStart = null;
        releaseCapture();
        unbindDocDrag();
        syncFooter(true);
      } else {
        close();
      }
    }
  };

  syncFooter(false);

  const dialog = h("div.t3-lb__dialog", null, head, stage, captionEl, result, foot);
  const box = h(
    "div.t3-lb",
    {
      role: "dialog",
      "aria-modal": "true",
      "aria-label": opts.label || "Figure preview",
      onclick: (e: Event) => {
        if (e.target === box) close();
      },
    },
    dialog,
  );
  box.addEventListener("keydown", onKeydown as EventListener);
  doc.addEventListener("keydown", onKeydown as EventListener, true);
  openModals.add(entry);

  host.appendChild(box);
  if (cropping) {
    const initialTarget = (foot.querySelector(".t3-lb__apply-crop:not([disabled]), .t3-lb__cancel-crop") as HTMLElement | null) ?? shutBtn;
    initialTarget.focus?.();
  } else {
    shutBtn.focus?.();
  }
  return { el: box, close };
}

export interface ReadOnlyModalOptions {
  root: HTMLElement | ShadowRoot;
  title: string;
  subtitle?: string | undefined;
  text: string;
  loading?: boolean | undefined;
  error?: string | undefined;
  emptyText?: string | undefined;
  returnFocusTo?: HTMLElement | null | undefined;
}

export function openReadOnlyModal(opts: ReadOnlyModalOptions): ModalHandle & { setContent(next: { text?: string; loading?: boolean; error?: string }): void } {
  const host = resolveContainer(opts.root);
  const doc = host.ownerDocument ?? env.doc;
  let currentText = opts.text;
  let closed = false;

  const entry = { host, shut: () => {
    if (closed) return;
    closed = true;
    openModals.delete(entry);
    doc.removeEventListener("keydown", onKeydown as EventListener, true);
    overlay.remove();
  } };
  const close = () => {
    if (closed) return;
    entry.shut();
    opts.returnFocusTo?.focus?.();
  };

  const shutBtn = h(
    "button.iconbtn.iconbtn--sm",
    { type: "button", "aria-label": "Close modal", title: "Close (Esc)", onclick: close },
    icon("close"),
  ) as HTMLButtonElement;

  const bodyEl = h("pre.ro-modal__pre");
  const paintBody = (text: string, loading?: boolean, error?: string) => {
    currentText = text;
    if (loading) bodyEl.textContent = "Loading…";
    else if (error) bodyEl.textContent = error;
    else bodyEl.textContent = text || opts.emptyText || "(empty)";
  };
  paintBody(opts.text, opts.loading, opts.error);

  const copyBtn = h(
    "button.btn.btn--sm.btn--quiet",
    {
      type: "button",
      onclick: () => {
        void copyText(currentText);
        flashCheck(copyBtn);
      },
    },
    icon("copy"),
    "Copy",
  ) as HTMLButtonElement;

  const closeBtn = h("button.btn.btn--sm", { type: "button", onclick: close }, "Close");

  const card = h(
    "div.ro-modal__card",
    null,
    h(
      "div.ro-modal__head",
      null,
      h(
        "div.ro-modal__titles",
        null,
        h("h3.ro-modal__t", null, opts.title),
        opts.subtitle ? h("div.ro-modal__sub", null, opts.subtitle) : null,
      ),
      shutBtn,
    ),
    bodyEl,
    h("div.ro-modal__foot", null, copyBtn, h("span.t3-lb__spacer"), closeBtn),
  );

  const onKeydown = (e: KeyboardEvent) => {
    if (closed || e.defaultPrevented) return;
    if (e.isComposing || e.keyCode === 229) return;
    if (trapTab(overlay, e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  const overlay = h(
    "div.ro-modal",
    {
      role: "dialog",
      "aria-modal": "true",
      "aria-label": opts.title,
      onclick: (e: Event) => {
        if (e.target === overlay) close();
      },
    },
    card,
  );
  overlay.addEventListener("keydown", onKeydown as EventListener);
  doc.addEventListener("keydown", onKeydown as EventListener, true);
  openModals.add(entry);

  host.appendChild(overlay);
  shutBtn.focus?.();
  return {
    el: overlay,
    close,
    setContent(next) {
      paintBody(next.text ?? currentText, next.loading, next.error);
    },
  };
}
