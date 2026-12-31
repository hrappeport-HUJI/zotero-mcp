// Quiet Reading Margin composer attachment strip.
// Shows ONLY active attachments (no "Sending now", no "In thread · N", no permanent "Preview exact message").
// Clicking a thumbnail opens the shared Lightbox (with optional Adjust crop & Go to source);
// clicking a quote chip expands it in place with an explicit Go to source button.
import type { ContextChip, ReadingHost, ZoteroRef } from "../types.ts";
import { CHIP_ICON, clip, h, icon, setKids } from "./dom.ts";
import { formatPageBadge, hasGenuinePdfRef, openLightbox } from "./t3-lightbox.ts";
import type { NormRect } from "./t3-lightbox.ts";

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

export interface ContextStripCallbacks {
  exportFigure?: ReadingHost["exportFigure"];
  onOpen(ref: ZoteroRef): void;
  onRemoveChip?(chip: ContextChip): void;
  onAdjustCrop?(chip: ContextChip, normRect: NormRect): void;
  onStartCrop?(chip: ContextChip, from: HTMLElement): void;
  canAdjustCrop?(): boolean;
  getLightboxRoot?(): HTMLElement | null;
}

export class T3ContextStrip {
  readonly el: HTMLElement;
  private previewChipId: string | null = null;
  private chips: readonly ContextChip[] = [];
  private agentMarkKeys: ReadonlySet<string> = new Set();
  private currentItemKey: string | undefined;
  private cb: ContextStripCallbacks;

  constructor(cb: ContextStripCallbacks) {
    this.cb = cb;
    this.el = h("div.cstrip", { hidden: true });
  }

  update(chips: readonly ContextChip[], currentPaperKey?: string, agentMarkKeys?: ReadonlySet<string>): void {
    this.chips = chips;
    if (agentMarkKeys) this.agentMarkKeys = agentMarkKeys;
    const parts = currentPaperKey?.split(":");
    this.currentItemKey = parts && parts.length > 1 ? parts.slice(1).join(":") : undefined;
    if (this.previewChipId && !chips.some((c) => c.id === this.previewChipId)) {
      this.previewChipId = null;
    }
    this.paint();
  }

  dispose(): void {
    // no timers to clean up
  }

  private isForeign(c: ContextChip): boolean {
    if (!this.currentItemKey || c.kind === "reader" || c.kind === "image" || c.kind === "paper") return false;
    return !!c.ref.itemKey && c.ref.itemKey !== this.currentItemKey;
  }

  private isAgentMark(c: ContextChip): boolean {
    return !!c.ref.annotationKey && this.agentMarkKeys.has(c.ref.annotationKey);
  }

  private chipNode(c: ContextChip): HTMLElement {
    const foreign = this.isForeign(c);
    const isAgent = this.isAgentMark(c);
    const baseLabel =
      c.kind === "selection" && c.text
        ? `"${clip(c.text, 24)}"`
        : c.label || c.kind;
    const label = foreign ? `Other: ${baseLabel}` : baseLabel;
    const pg = formatPageBadge(c.ref);
    const tip = c.text ? `${label}: ${c.text.slice(0, 400)}` : label;
    const classes = ["chip", "chip--now"];
    if (c.kind === "selection") classes.push("chip--sel");
    if (foreign) classes.push("chip--foreign");
    const hasPreview = c.kind === "selection" || c.kind === "annotation";

    const leading = foreign
      ? h("span.chip__i", null, icon("bookmark"))
      : h("span.chip__i", null, icon(CHIP_ICON[c.kind] ?? "item"));

    const agentBadge = isAgent
      ? h("span.badge--agent.chip__agent", { title: "Added by agent" }, "Agent")
      : null;

    const mainBtn = h(
      "button.chip__main",
      {
        type: "button",
        title: tip,
        "aria-expanded": hasPreview ? String(this.previewChipId === c.id) : undefined,
        onclick: () => {
          if (hasPreview) {
            this.previewChipId = this.previewChipId === c.id ? null : c.id;
            this.paint();
          } else if (hasGenuinePdfRef(c.ref)) {
            this.cb.onOpen(c.ref);
          }
        },
      },
      leading,
      h("span.chip__t", null, label),
      pg && !label.includes(pg) ? h("span.chip__pg", null, pg) : null,
      agentBadge,
    );

    const rmBtn = this.cb.onRemoveChip
      ? h(
          "button.chip__btn.chip__x",
          {
            type: "button",
            "aria-label": `Remove ${label}`,
            title: "Remove",
            onclick: () => this.cb.onRemoveChip?.(c),
          },
          icon("close"),
        )
      : null;

    return h(`div.${classes.join(".")}`, { title: tip }, mainBtn, rmBtn);
  }

  private thumbNode(c: ContextChip): HTMLElement {
    const src = c.image && B64.test(c.image.data) ? `data:${c.image.mime};base64,${c.image.data}` : null;
    const label = c.label || "Figure";
    const pg = formatPageBadge(c.ref);
    const img = src ? h("img.thumb__img", { src, alt: label }) : h("span.thumb__none", null, icon("area"));
    const pgBadge = pg ? h("span.thumb__pg", null, pg) : null;
    const agentBadge = this.isAgentMark(c)
      ? h("span.badge--agent.thumb__agent", { title: "Added by agent" }, "Agent")
      : null;
    const main = src
      ? h(
          "button.thumb__main",
          {
            type: "button",
            "aria-label": `Preview ${label}`,
            title: label,
            onclick: (e: Event) => this.openChipLightbox(c, src, e.currentTarget as HTMLElement),
          },
          img,
          pgBadge,
          agentBadge,
        )
      : h("div.thumb__main", { role: "img", "aria-label": label }, img, pgBadge, agentBadge);
    const rm = this.cb.onRemoveChip
      ? h(
          "button.thumb__x",
          {
            type: "button",
            "aria-label": `Remove ${label}`,
            title: "Remove",
            onclick: () => this.cb.onRemoveChip?.(c),
          },
          icon("close"),
        )
      : null;
    return h("div.thumb.thumb--mini", { title: label }, main, rm);
  }

  private openChipLightbox(c: ContextChip, src: string, from: HTMLElement): void {
    const root = this.cb.getLightboxRoot?.() ?? (this.el.closest(".zmc") as HTMLElement | null);
    if (!root) return;
    const label = c.label || "Figure";
    const ref = c.kind !== "image" && hasGenuinePdfRef(c.ref) ? c.ref : undefined;
    const cropAvailable = c.kind !== "image" && c.ref.pageIndex != null && (this.cb.canAdjustCrop ? this.cb.canAdjustCrop() : true);
    const useFullPageCrop = cropAvailable && !!this.cb.onStartCrop;
    const useDirectCrop = cropAvailable && !useFullPageCrop && !!this.cb.onAdjustCrop;
    openLightbox({
      root,
      src,
      label,
      pageLabel: c.ref.pageLabel,
      ref,
      exportFigure: this.cb.exportFigure,
      onOpen: (target) => this.cb.onOpen(target),
      onEnterCrop: useFullPageCrop ? (trigger) => this.cb.onStartCrop?.(c, trigger) : undefined,
      onAdjustCrop: useDirectCrop ? (rect) => this.cb.onAdjustCrop?.(c, rect) : undefined,
      returnFocusTo: from,
    });
  }

  private paint(): void {
    // Only show active user-facing attachments (skip hidden paper context, implicit reader chip, and repeat prior chips)
    const active = this.chips.filter((c) => c.kind !== "paper" && c.kind !== "reader" && !c.repeat);
    if (!active.length) {
      this.el.hidden = true;
      setKids(this.el);
      return;
    }
    this.el.hidden = false;
    const isPic = (c: ContextChip) => c.kind === "area" || c.kind === "image";
    const pills = active.filter((c) => !isPic(c));
    const thumbs = active.filter(isPic);

    const previewChip = this.previewChipId ? active.find((c) => c.id === this.previewChipId) : undefined;
    const pg = previewChip ? formatPageBadge(previewChip.ref) : "";
    const previewBox = previewChip
      ? h(
          "div.chip__preview",
          null,
          h("span.chip__preview-lbl", null, previewChip.kind === "annotation" ? "Highlight excerpt" : "Selected quote"),
          h("p.chip__preview-txt", null, previewChip.text || previewChip.label),
          hasGenuinePdfRef(previewChip.ref)
            ? h(
                "button.lnk",
                {
                  type: "button",
                  onclick: () =>
                    this.cb.onOpen({
                      ...previewChip.ref,
                      ...(!previewChip.ref.annotationKey && previewChip.text ? { quote: previewChip.text } : {}),
                    }),
                },
                icon("external"),
                pg ? `Go to source (${pg})` : "Go to source",
              )
            : null,
        )
      : null;

    setKids(
      this.el,
      thumbs.length ? h("div.cthumbs", null, thumbs.map((c) => this.thumbNode(c))) : null,
      pills.length ? h("div.cstrip__now", null, pills.map((c) => this.chipNode(c))) : null,
      previewBox,
    );
  }
}
