import type { Visual } from "./contracts.ts";

/** Only T3's successful render output is a document. Neither tool input nor preview screenshots qualify. */
export function renderedPage(threadId: string, item: any): Visual | undefined {
  if (item?.type !== "dynamic_tool" || item.status !== "completed" || item.outputIndicatesFailure ||
      !/^(?:(?:mcp__)?t3[-_]code(?:__[\w-]+)?(?:\.|__))?html_render$/.test(item.toolName)) return;
  const out = item.output;
  const page = out?.htmlRender ?? out?.structuredContent?.htmlRender;
  if (out?.isError || !page || typeof page.attachmentId !== "string" ||
      !page.attachmentId.startsWith(threadId + "-") || !/^[\w-]{1,256}-html$/.test(page.attachmentId)) return;
  const title = typeof page.title === "string" && page.title.trim() ? page.title.trim().slice(0, 200) : "Diagram";
  // Allow room for wrapping at the narrower widths typical of a reader sidebar.
  const heights = Array.isArray(page.heights) ? page.heights.slice(0, 32).map((pair: any) => pair?.[1]) : [];
  const measured = [page.height, ...heights].filter((n) => Number.isFinite(n) && n > 0);
  return { attachmentId: page.attachmentId, title, height: Math.min(1600, Math.max(80, ...(measured.length ? measured : [400]))) };
}

/** T3 emits ![](<absolute path>) for generated pictures, including paths with spaces. */
export function imagePath(href: string): string | undefined {
  if (href.length > 4096 || !/^(?:file:\/\/)?\/(?!\/)/.test(href)) return;
  try {
    const path = decodeURIComponent(href.replace(/^file:\/\//, ""));
    if (/\.(?:png|jpe?g|webp|svg)$/i.test(path) && !/[\x00-\x1f\x7f-\x9f\\]/.test(path) &&
        path.slice(1).split("/").every((s) => s && s !== "." && s !== "..")) return path;
  } catch { /* malformed URL escape */ }
}
