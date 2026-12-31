// "Figures" gallery popover for the composer toolbar.
// Lists "On this page (p.N)" (with a Whole page card) and "Other pages",
// renders selected figures via handle.renderFigure, and offers Adjust crop before attaching.
import type { ContextChip, ReadingHost, ZoteroRef } from "../types.ts";
import type { FigureCandidate } from "../t3/contracts.ts";
import { env, h, icon, setKids, svg } from "./dom.ts";
import { openLightbox } from "./t3-lightbox.ts";

function galleryIcon(): SVGElement {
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
    svg("rect", { x: "2", y: "2.6", width: "12", height: "10.8", rx: "1.6" }),
    svg("circle", { cx: "5.4", cy: "6", r: "1.1", fill: "currentColor", stroke: "none" }),
    svg("path", { d: "M2.8 11.8 6.4 8.2l2.4 2.4 1.9-1.9 2.5 3.1" }),
  );
}

function cropMiniIcon(): SVGElement {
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

function imageSrc(img: FigureCandidate["thumbnail"]): string | null {
  if (!img?.data) return null;
  return `data:${img.mime};base64,${img.data}`;
}

export const FIGURE_DRAG_MIME = "application/x-zotero-figure";

export interface FiguresPopoverCallbacks {
  exportFigure?: ReadingHost["exportFigure"];
  listFigures?: ((opts?: { pageIndex?: number }) => Promise<readonly FigureCandidate[]>) | undefined;
  renderFigure?: ((candidate: {
    pageIndex: number;
    pageLabel: string;
    label: string;
    caption?: string;
    rect: readonly [number, number, number, number];
  }) => Promise<ContextChip>) | undefined;
  getCurrentPage: () => { pageIndex?: number; pageLabel?: string; ref?: ZoteroRef } | null;
  onAttach: (chip: ContextChip, cropRect?: readonly [number, number, number, number]) => void;
  onOpenRef?: ((ref: ZoteroRef) => void) | undefined;
  getLightboxRoot: () => HTMLElement | null;
}

export class T3FiguresPopover {
  readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private open = false;
  private loading = false;
  private error = "";
  private candidates: readonly FigureCandidate[] = [];
  private busyId: string | null = null;
  private pageCache = new Map<number, { src: string; ref: ZoteroRef }>();
  private seq = 0;
  private host: HTMLElement;
  private cb: FiguresPopoverCallbacks;
  private outside: (e: Event) => void;

  constructor(host: HTMLElement, cb: FiguresPopoverCallbacks) {
    this.host = host;
    this.cb = cb;
    this.button = h(
      "button.iconbtn.iconbtn--sm.fig-btn",
      {
        type: "button",
        title: "Attach a figure or page",
        "aria-label": "Figures",
        "aria-haspopup": "dialog",
        "aria-expanded": "false",
        onclick: () => void this.toggle(),
      },
      galleryIcon(),
    ) as HTMLButtonElement;
    this.el = h("div.fig-pop", {
      role: "dialog",
      "aria-label": "Figures in paper",
      hidden: true,
    });
    this.el.addEventListener("keydown", (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.close(true);
      }
    });
    this.outside = (e: Event) => {
      if (!this.open) return;
      const path = e.composedPath();
      const inLightbox = path.some((n) => (n as { classList?: { contains?(cls: string): boolean } }).classList?.contains?.("t3-lb"));
      if (inLightbox) return;
      if (!path.includes(this.el) && !path.includes(this.button)) this.close(false);
    };
    env.doc.addEventListener("pointerdown", this.outside, true);
  }

  get isOpen(): boolean {
    return this.open;
  }

  setAvailable(available: boolean): void {
    this.button.hidden = !available;
    if (!available && this.open) this.close(false);
  }

  close(restoreFocus = false): void {
    if (!this.open) return;
    this.seq++;
    this.open = false;
    this.busyId = null;
    this.pageCache.clear();
    this.el.hidden = true;
    this.button.setAttribute("aria-expanded", "false");
    if (restoreFocus) this.button.focus?.();
  }

  async toggle(): Promise<void> {
    if (this.open) {
      this.close(true);
      return;
    }
    this.open = true;
    this.button.setAttribute("aria-expanded", "true");
    this.el.hidden = false;
    if (!this.el.parentNode) this.host.appendChild(this.el);
    // Focus goes into the popover at once (its first paint is synchronous), and again onto the first figure once listed.
    const loading = this.load();
    this.focusInside();
    await loading;
    this.focusInside();
  }

  /** Keyboard focus into the open popover: the first figure that can be attached, else its first button. */
  private focusInside(): void {
    if (!this.open) return;
    const buttons = Array.from(this.el.querySelectorAll("button")) as HTMLButtonElement[];
    const usable = buttons.filter((b) => !b.disabled && !b.hidden);
    const target = usable.find((b) => b.classList.contains("fig-card__main")) ?? usable[0];
    target?.focus?.();
  }

  private async load(): Promise<void> {
    const listFn = this.cb.listFigures;
    if (!listFn) {
      this.candidates = [];
      this.error = "Figure listing is unavailable for this document.";
      this.loading = false;
      this.paint();
      return;
    }
    const seq = ++this.seq;
    this.loading = true;
    this.error = "";
    this.paint();
    try {
      const cur = this.cb.getCurrentPage();
      const opts = cur?.pageIndex !== undefined ? { pageIndex: cur.pageIndex } : undefined;
      const rows = await listFn(opts);
      if (seq !== this.seq) return;
      this.candidates = rows;
    } catch (e) {
      if (seq !== this.seq) return;
      this.candidates = [];
      this.error = e instanceof Error ? e.message : "Could not load figures.";
    } finally {
      if (seq === this.seq) {
        this.loading = false;
        this.paint();
      }
    }
  }

  private async attachCandidate(c: FigureCandidate, customRect?: readonly [number, number, number, number]): Promise<void> {
    const renderFn = this.cb.renderFigure;
    if (!renderFn || this.busyId) return;
    const seq = this.seq;
    const rect = customRect ?? c.rect;
    this.busyId = c.id;
    this.error = "";
    this.paint();
    try {
      const chip = await renderFn({
        pageIndex: c.pageIndex,
        pageLabel: c.pageLabel,
        label: c.label,
        ...(c.caption ? { caption: c.caption } : {}),
        rect,
      });
      if (seq !== this.seq || !this.open) return;
      this.cb.onAttach(chip, rect);
      this.close(true);
    } catch (e) {
      if (seq !== this.seq) return;
      this.error = e instanceof Error ? e.message : "Could not attach figure.";
    } finally {
      if (seq === this.seq) {
        this.busyId = null;
        if (this.open) this.paint();
      }
    }
  }

  private async openCropLightbox(c: FigureCandidate, from: HTMLElement): Promise<void> {
    const renderFn = this.cb.renderFigure;
    const lbRoot = this.cb.getLightboxRoot();
    if (!renderFn || !lbRoot || this.busyId) return;
    const seq = this.seq;
    let page = this.pageCache.get(c.pageIndex);
    if (!page) {
      this.busyId = c.id;
      this.error = "";
      this.paint();
      try {
        const pageChip = await renderFn({
          pageIndex: c.pageIndex,
          pageLabel: c.pageLabel,
          label: c.label,
          ...(c.caption ? { caption: c.caption } : {}),
          rect: [0, 0, 1, 1],
        });
        if (seq !== this.seq || !this.open) return;
        const fullPageSrc = imageSrc(pageChip.image);
        if (!fullPageSrc) {
          this.error = "Could not render page for cropping.";
          return;
        }
        page = { src: fullPageSrc, ref: pageChip.ref };
        this.pageCache.set(c.pageIndex, page);
      } catch (e) {
        if (seq !== this.seq) return;
        this.error = e instanceof Error ? e.message : "Could not render page for cropping.";
        return;
      } finally {
        if (seq === this.seq) {
          this.busyId = null;
          if (this.open) this.paint();
        }
      }
    }
    if (seq !== this.seq || !this.open) return;
    const curRef = page.ref.attachmentKey ? page.ref : this.cb.getCurrentPage()?.ref;
    const ref: ZoteroRef = {
      libraryID: curRef?.libraryID ?? 1,
      ...(curRef?.itemKey ? { itemKey: curRef.itemKey } : {}),
      ...(curRef?.attachmentKey ? { attachmentKey: curRef.attachmentKey } : {}),
      pageIndex: c.pageIndex,
      pageLabel: c.pageLabel,
    };
    openLightbox({
      root: lbRoot,
      src: page.src,
      exportFigure: this.cb.exportFigure,
      label: c.label,
      pageLabel: c.pageLabel,
      caption: c.caption,
      ref,
      initialCrop: c.rect,
      startCropping: true,
      onOpen: this.cb.onOpenRef,
      onAdjustCrop: (rect) => {
        void this.attachCandidate(c, rect);
      },
      returnFocusTo: from,
    });
  }

  private renderCard(c: FigureCandidate): HTMLElement {
    const src = imageSrc(c.thumbnail);
    const busy = this.busyId === c.id;
    const thumb = src
      ? h("img.fig-card__img", { src, alt: c.label })
      : h("span.fig-card__ph", null, c.source === "page" ? icon("file") : galleryIcon());
    const main = h(
      "button.fig-card__main",
      {
        type: "button",
        disabled: busy || !this.cb.renderFigure || undefined,
        title: c.caption ? `${c.label} — ${c.caption}` : `Attach ${c.label} (p.${c.pageLabel})`,
        onclick: () => void this.attachCandidate(c),
      },
      h("span.fig-card__frame", null, thumb, h("span.fig-card__pg", null, `p.${c.pageLabel}`)),
      h("span.fig-card__lbl", null, busy ? "Attaching…" : c.label),
    );
    const cropBtn =
      src && this.cb.renderFigure
        ? h(
            "button.fig-card__crop",
            {
              type: "button",
              disabled: busy || undefined,
              title: `Adjust crop for ${c.label}`,
              "aria-label": `Adjust crop for ${c.label}`,
              onclick: (e: Event) => {
                e.stopPropagation();
                void this.openCropLightbox(c, e.currentTarget as HTMLElement);
              },
            },
            cropMiniIcon(),
          )
        : null;
    return h(
      `div.fig-card${c.source === "page" ? ".fig-card--page" : ""}`,
      {
        dataset: { figureId: c.id },
        draggable: "true",
        ondragstart: (e: DragEvent) => {
          if (!e.dataTransfer) return;
          const payload = {
            pageIndex: c.pageIndex,
            pageLabel: c.pageLabel,
            label: c.label,
            ...(c.caption ? { caption: c.caption } : {}),
            rect: c.rect,
          };
          e.dataTransfer.setData(FIGURE_DRAG_MIME, JSON.stringify(payload));
          e.dataTransfer.effectAllowed = "copy";
        },
      },
      main,
      cropBtn,
    );
  }

  private paint(): void {
    const cur = this.cb.getCurrentPage();
    const head = h(
      "div.fig-pop__head",
      null,
      h("span.fig-pop__title", null, "Figures"),
      h(
        "button.iconbtn.iconbtn--sm",
        { type: "button", "aria-label": "Close figures", onclick: () => this.close(true) },
        icon("close"),
      ),
    );

    if (this.loading) {
      setKids(this.el, head, h("div.fig-pop__empty", null, "Scanning pages…"));
      return;
    }

    const activeIdx = cur?.pageIndex;
    const onPage = activeIdx !== undefined
      ? this.candidates.filter((c) => c.pageIndex === activeIdx)
      : [];
    const others = activeIdx !== undefined
      ? this.candidates.filter((c) => c.pageIndex !== activeIdx)
      : this.candidates;

    const currentSectionItems: FigureCandidate[] = [...onPage];
    if (activeIdx !== undefined && !currentSectionItems.some((c) => c.source === "page")) {
      const pLabel = cur?.pageLabel || String(activeIdx + 1);
      currentSectionItems.push({
        id: `whole-page-${activeIdx}`,
        label: `Whole page (p.${pLabel})`,
        pageIndex: activeIdx,
        pageLabel: pLabel,
        rect: [0, 0, 1, 1],
        source: "page",
      });
    }

    const curPageLabel = cur?.pageLabel || (activeIdx !== undefined ? String(activeIdx + 1) : "");
    const errEl = this.error ? h("div.fig-pop__err", { role: "alert" }, this.error) : null;

    const sections: (HTMLElement | null)[] = [];
    if (currentSectionItems.length) {
      sections.push(
        h(
          "div.fig-pop__sec",
          null,
          h("div.fig-pop__sec-lbl", null, curPageLabel ? `On this page (p.${curPageLabel})` : "On this page"),
          h("div.fig-pop__grid", null, currentSectionItems.map((c) => this.renderCard(c))),
        ),
      );
    }
    if (others.length) {
      sections.push(
        h(
          "div.fig-pop__sec",
          null,
          h("div.fig-pop__sec-lbl", null, activeIdx !== undefined ? "Other pages" : "Detected figures"),
          h("div.fig-pop__grid", null, others.map((c) => this.renderCard(c))),
        ),
      );
    }

    const body = sections.length
      ? h("div.fig-pop__body", null, ...sections)
      : h("div.fig-pop__empty", null, "No figures found in this PDF.");

    setKids(this.el, head, errEl, body);
  }

  dispose(): void {
    this.seq++;
    this.pageCache.clear();
    env.doc.removeEventListener("pointerdown", this.outside, true);
  }
}
