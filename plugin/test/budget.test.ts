// Size budgets for the shipped bundles (minified, as released).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// plugin.js is the only script read at Zotero startup, so it is the one that must stay tiny. panel.js (UI, agent runtime, katex, marked)
// is read when the panel first opens: its size is not a concern within reason, but a blow-up would be a mistake worth catching.
// (Raised 2026-10-05 with skills and prompts: panel.js was at 650k, the xpi 203k. Raised 2026-11-09 with the UI in eight
// languages: panel.js 683k -> 950k, the xpi 227k -> 309k, all eight catalogs bundled and written as UTF-8 (esbuild charset
// "utf8"; \u escapes made it 1018k). plugin.js reads none of them. In Zotero panel.js still loads in ~35 ms (budget 150).
// Raised 2026-11-12 with Mermaid diagrams (#823): 981k -> 1003k for ui/mermaid.ts, run only once a diagram shows; the mermaid
// library itself would have been 5.5 MB. The xpi 322k -> 331k.
// T3 trial 0.18.0.4 (2026-12-20) includes the Node bridge and margin UI. Keep the startup cap
// and allow about 6% growth from the measured 1,175,680-byte panel and 374,100-byte XPI.)
// 0.18.0.12 (2026-12-20): interactive 8-handle figure crop + cross-iframe pointer drag (panel.js 1,255,382 B, XPI 399,570 B).
// 0.18.0.14 (2026-12-20): native T3 conversation rewind for Edit & resend / Delete from here (panel.js 1,269,240 B, XPI 403,562 B).
// 0.18.0.15 (2026-12-20): Notebook Margin vault echo + za-note Review proposal bridge (panel.js 1,296,038 B, XPI 412,615 B).
// 0.18.0.16 (2026-12-21): local session-deduplicated paper context cache + configurable runtimeMode (panel.js 1,311,999 B, XPI 417,450 B).
const BUDGET = { "plugin.js": 12_000, "panel.js": 1_318_000, "zotero-agent.xpi": 422_000 };

test("bundles stay within their size budget", () => {
  execFileSync("node", [join(root, "scripts", "build.mjs")], {
    cwd: root,
    stdio: "pipe",
    env: { ...process.env, ZMC_T3_ALLOW_DEMO: "1" },
  });
  for (const [file, max] of Object.entries(BUDGET)) {
    const size = statSync(join(root, "dist", file.endsWith(".xpi") ? "" : "addon", file)).size;
    assert.ok(size <= max, `${file} is ${size} bytes, budget ${max}`);
  }
});
