import type { VisualRef } from "../t3/contracts.ts";
import { h, setKids } from "./dom.ts";
import type { T3FeedHooks } from "./messages.ts";
import type { SegView } from "./parts.ts";
import { openLightbox } from "./t3-lightbox.ts";

type Hooks = Pick<T3FeedHooks, "loadVisual" | "lightboxRoot" | "openT3">;

// Keep this before any untrusted markup. The document can draw with inline JS and CSS in its own opaque origin.
const POLICY = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:"><meta name="referrer" content="no-referrer">`;

function documentSource(page: string) {
  // T3 injects a desktop-only resize/shortcut script. Gecko denies its attempts to message the chrome
  // parent. Keep the theme and the diagram's own scripts. Isolation is enforced independently below.
  const start = page.indexOf("<script>");
  const end = page.indexOf("</script>");
  if (start >= 0 && end > start && page.startsWith("</head>", end + 9) &&
      page.slice(start, end).includes("ui/notifications/host-context-changed"))
    page = page.slice(0, start) + page.slice(end + 9);
  return POLICY + page;
}

export function inlineVisual(hooks: Hooks, ref: VisualRef, title: string, height?: number,
  svg?: (text: string) => HTMLElement): HTMLElement {
  const host = h("span.t3visual");
  const open = hooks.openT3 && h("button.btn.btn--sm", { type: "button", onclick: hooks.openT3 }, "Open in T3");
  const fail = () => setKids(host, h("span", null, title + " · Preview unavailable"),
    h("button.btn.btn--sm", { type: "button", onclick: load }, "Retry"), open);
  async function load() {
    setKids(host, "Loading " + title + "…");
    try {
      const file = await hooks.loadVisual?.(ref);
      if (!file?.data) return fail();
      if (file.mime === "image/svg+xml" && svg) return setKids(host, svg(file.data));
      if (file.mime === "text/html" && height && "attachmentId" in ref) {
        // Gecko blocks data: frame navigation in Zotero. Set the sandbox before assigning srcdoc.
        const frame = h("iframe", { type: "content", sandbox: "allow-scripts", referrerpolicy: "no-referrer",
          title, height, srcdoc: documentSource(file.data) });
        setKids(host, frame, h("span.t3visual__caption", null, h("span", null, title), open));
      } else if (/^image\/(png|jpeg|webp)$/.test(file.mime) && /^[A-Za-z0-9+/]+={0,2}$/.test(file.data)) {
        const src = `data:${file.mime};base64,${file.data}`;
        const btn = h("button.t3visual__zoom", { type: "button", title: "Enlarge " + title },
          h("img", { src, alt: title, onerror: fail }));
        btn.addEventListener("click", () => {
          const root = hooks.lightboxRoot?.();
          if (root) openLightbox({ root, src, label: title, returnFocusTo: btn });
        });
        setKids(host, btn);
      } else fail();
    } catch { fail(); }
  }
  void load();
  return host;
}

/** Keep the same document (and the reader's interactions) across streaming updates. */
export function visualSeg(hooks: Hooks): SegView {
  const el = h("div");
  let id: string | undefined;
  return {
    kind: "visual", el,
    update(seg) {
      if (seg.kind !== "visual" || seg.visual.attachmentId === id) return;
      const { attachmentId, title, height } = seg.visual;
      id = attachmentId;
      setKids(el, inlineVisual(hooks, { attachmentId }, title, height));
    },
  };
}
