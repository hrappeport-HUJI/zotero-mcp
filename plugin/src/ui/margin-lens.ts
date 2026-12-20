// Quiet Reading Margin highlight filter bar & anchor helpers.
// Replaces ScopeBar, MarkHint, MarkHeader, and OrphanCard with a single slim dismissible FilterBar
// shown ONLY when the reader explicitly filters to a highlight discussion.
import type { ContextChip, ZoteroRef } from "../types.ts";
import type { Anchor, RowKey, RowMeta } from "../t3/contracts.ts";
import { h, icon, setKids } from "./dom.ts";

const B64_PNG = /^[A-Za-z0-9+/]+={0,2}$/;
const SAFE_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export type LensScope = "paper" | "mark";

export function safeSwatchColor(color: string | undefined): string | null {
  if (!color) return null;
  const trimmed = color.trim();
  if (SAFE_COLOR.test(trimmed)) return trimmed;
  return null;
}

export function validPngData(data: string | undefined): string | null {
  if (!data) return null;
  const clean = data.replace(/\s+/g, "");
  return clean && B64_PNG.test(clean) ? `data:image/png;base64,${clean}` : null;
}

/** Return the annotationKey of the currently selected Zotero annotation or area mark, if any. */
export function selectedAnnotationKeyFromChips(chips: readonly ContextChip[]): string | null {
  const ann = chips.find((c) => (c.kind === "annotation" || c.kind === "area") && !!c.ref.annotationKey);
  return ann?.ref.annotationKey ?? null;
}

/** Resolve the active anchor: pinned filter anchor first, else matching selected annotation chip. */
export function resolveActiveAnchor(
  anchors: readonly Anchor[],
  chips: readonly ContextChip[],
  pinnedAnchorId: string | null,
): Anchor | null {
  if (pinnedAnchorId) {
    const exact = anchors.find((a) => a.id === pinnedAnchorId);
    if (exact) return exact;
  }
  const key = selectedAnnotationKeyFromChips(chips);
  if (!key) return null;
  return anchors.find((a) => a.ref.annotationKey === key) ?? null;
}

/** RowKeys belonging to an anchor's discussion (direct links + user/assistant meta anchorIds). */
export function anchorLensRowKeys(
  anchor: Anchor,
  meta: ReadonlyMap<string, RowMeta>,
  messages?: readonly { readonly id: string; readonly role: string }[],
): Set<RowKey> {
  const keys = new Set<RowKey>(anchor.rowKeys);
  if (messages) {
    for (const m of messages) {
      if (m.role !== "user" && m.role !== "assistant") continue;
      const rowMeta = meta.get(m.id);
      if (rowMeta && rowMeta.anchorIds.includes(anchor.id)) keys.add(rowMeta.key);
    }
  }
  return keys;
}

export interface AnchorStats {
  readonly rowKeys: Set<RowKey>;
  readonly exchangeCount: number;
}

export function computeAnchorStats(
  anchor: Anchor,
  meta: ReadonlyMap<string, RowMeta>,
  messages?: readonly { readonly id: string; readonly role: string }[],
): AnchorStats {
  const rowKeys = anchorLensRowKeys(anchor, meta, messages);
  return { rowKeys, exchangeCount: rowKeys.size };
}

function pageShort(anchor: Anchor): string {
  if (anchor.ref.pageLabel) return `p.${anchor.ref.pageLabel}`;
  if (anchor.ref.pageIndex !== undefined) return `p.${anchor.ref.pageIndex + 1}`;
  return "";
}

function formatFilterLabel(anchor: Anchor): string {
  const pg = pageShort(anchor);
  if (!pg) return anchor.label;
  const escaped = (anchor.ref.pageLabel ?? String((anchor.ref.pageIndex ?? 0) + 1)).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\bp\\.?\\s*${escaped}\\b`, "i").test(anchor.label)) return anchor.label;
  return `${anchor.label} · ${pg}`;
}

function swatchDot(color: string | undefined, cls: string): HTMLElement {
  const dot = h(`span.${cls}`, { "aria-hidden": "true" });
  const safe = safeSwatchColor(color);
  if (safe) dot.style.setProperty("background", safe);
  return dot;
}

// ───────────────────────────── FilterBar (.filter-bar) ─────────────────────────────

export interface FilterBarCallbacks {
  onJumpPdf(ref: ZoteroRef): void;
  onShowAll(): void;
  onRelink(anchorId: string, annotationKey: string | null): void;
}

export class FilterBar {
  readonly el: HTMLElement;
  private lastSig = "";
  private cb: FilterBarCallbacks;

  constructor(cb: FilterBarCallbacks) {
    this.cb = cb;
    this.el = h("div.filter-bar", {
      role: "region",
      "aria-label": "Filtered highlight discussion",
      tabindex: "-1",
      hidden: true,
    });
  }

  focus(): void {
    this.el.focus?.();
  }

  update(anchor: Anchor | null, turnCount: number, selectedAnnotationKey: string | null): void {
    if (!anchor) {
      if (this.lastSig !== "") {
        this.lastSig = "";
        this.el.hidden = true;
        setKids(this.el);
      }
      return;
    }
    const sig = JSON.stringify([
      anchor.id,
      anchor.label,
      anchor.color ?? "",
      anchor.state,
      anchor.ref.pageLabel ?? "",
      anchor.ref.pageIndex ?? "",
      turnCount,
      selectedAnnotationKey ?? "",
    ]);
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    this.el.hidden = false;

    const label = formatFilterLabel(anchor);
    const turnNoun = turnCount === 1 ? "turn" : "turns";
    const orphaned = anchor.state === "orphaned";
    const linked = anchor.state === "linked";

    const orphanEl = orphaned
      ? h(
          "span.filter-bar__orphan",
          null,
          "missing in PDF · ",
          h(
            "button.lnk.filter-bar__relink",
            {
              type: "button",
              disabled: !selectedAnnotationKey || undefined,
              title: selectedAnnotationKey
                ? `Relink to selected annotation (${selectedAnnotationKey})`
                : "Select a highlight in the PDF first to relink",
              onclick: () => {
                if (selectedAnnotationKey) this.cb.onRelink(anchor.id, selectedAnnotationKey);
              },
            },
            "Relink",
          ),
        )
      : null;

    const jumpBtn = linked
      ? h(
          "button.btn.btn--sm.btn--quiet.filter-bar__jump",
          {
            type: "button",
            title: `Jump to ${label} in PDF`,
            onclick: () => this.cb.onJumpPdf(anchor.ref),
          },
          "Jump to PDF",
        )
      : null;

    const showAllBtn = h(
      "button.btn.btn--sm.btn--quiet.filter-bar__clear",
      {
        type: "button",
        "aria-label": "Show all messages",
        onclick: () => this.cb.onShowAll(),
      },
      "Show all",
      icon("close"),
    );

    setKids(
      this.el,
      h(
        "div.filter-bar__main",
        null,
        swatchDot(anchor.color, "filter-bar__swatch"),
        h(
          "span.filter-bar__t",
          { title: `Filtering: ${label} (${turnCount} ${turnNoun})` },
          `Filtering: ${label} `,
          h("span.filter-bar__cnt", null, `(${turnCount} ${turnNoun})`),
        ),
        orphanEl,
      ),
      h("div.filter-bar__acts", null, jumpBtn, showAllBtn),
    );
  }
}

// ───────────────────────────── Full-thread footer link ─────────────────────────────

export function renderFullThreadLink(totalTurns: number, onClick: () => void): HTMLElement {
  return h(
    "div.mark-lens-foot",
    null,
    h(
      "button.btn.btn--sm.btn--quiet.mark-lens-foot__btn",
      { type: "button", onclick: onClick },
      `Show all messages (${totalTurns} ${totalTurns === 1 ? "turn" : "turns"})`,
    ),
  );
}
