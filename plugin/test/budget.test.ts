// Size budgets for the shipped bundles (minified, as released).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, copyFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { DEMO_CONFIG } from "./t3/fixtures.ts";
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
// 0.18.0.17 (2026-12-21): generic default build (no T3 bridge/config: plugin.js 10,610 B, panel.js 1,280,757 B, XPI 414,779 B); shared reading + safe ACP continuity in T3 build (plugin.js 11,652 B, panel.js 1,307,080 B, XPI 423,384 B).
// 0.18.0.18 ships the generic bridge, discovery and provider switcher in every panel.
// 0.18.0.21 adds PDF figure export and native clipboard support (trial XPI ~442 kB).
const BUDGET = { "plugin.js": 12_000, "panel.js": 1_380_000, "zotero-agent.xpi": 445_000 };

function buildWith(extra: Record<string, string>, cwd = root) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("ZMC_T3_")) delete env[k];
  execFileSync("npm", ["run", "build"], { cwd, stdio: "pipe", env: { ...env, ...extra } });
}

function bundles(cwd = root) {
  const dir = join(cwd, "dist");
  const xpi = join(dir, "zotero-agent.xpi");
  return {
    startup: readFileSync(join(dir, "addon/plugin.js"), "utf8"),
    panel: readFileSync(join(dir, "addon/panel.js"), "utf8"),
    archive: execFileSync("unzip", ["-p", xpi], { maxBuffer: 8_000_000 }).toString("utf8"),
  };
}

function checkBudget() {
  for (const [file, max] of Object.entries(BUDGET)) {
    const size = statSync(join(root, "dist", file.endsWith(".xpi") ? "" : "addon", file)).size;
    assert.ok(size <= max, `${file} is ${size} bytes, budget ${max}`);
  }
}

function checkUniversal(cwd = root, canaries: string[] = []) {
  const { startup, panel, archive } = bundles(cwd);
  assert.doesNotMatch(startup, /orchestration[.:]|websocket-ticket|bridge-[a-z0-9]|--discover|server-runtime\.json|t3-papers\.json/i);
  assert.match(panel, /orchestration\.launchThread/);
  assert.match(panel, /--discover/);
  const forbidden = ["/Users/", "zotero-t3-demo", DEMO_CONFIG.projectId, DEMO_CONFIG.environmentId, ...canaries];
  const path = join(root, "t3.local.json");
  if (existsSync(path)) {
    const raw = readFileSync(path, "utf8");
    // Malformed local config must not prevent a release build either.
    for (const match of raw.matchAll(/"(\/[^"]+|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})"/gi))
      forbidden.push(match[1]!);
  }
  for (const [name, contents] of Object.entries({ startup, panel, archive }))
    for (const value of forbidden) assert(!contents.includes(value), `Private configuration in ${name}`);
}

test("isolated Trial requires a valid binding and forces its own profile, mode and CLI", () => {
  assert.throws(() => buildWith({ ZMC_T3_PROFILE: "trial", ZMC_T3_CONFIG: join(root, "missing-config") }));
  buildWith({ ZMC_T3_PROFILE: "trial", ZMC_T3_ALLOW_DEMO: "1" });
  checkBudget();
  const { startup, panel } = bundles();
  assert.doesNotMatch(startup, /zotero-t3-demo|orchestration\./);
  for (const value of [DEMO_CONFIG.projectId, DEMO_CONFIG.environmentId, "Zotero Agent Trial/profile", "23217", ".venv/bin/zotero-cli"])
    assert(panel.includes(value));
  assert(!panel.includes("demo.default"));
});

test("universal build ignores both a local canary and an explicit config file", t => {
  const cwd = mkdtempSync(join(tmpdir(), "zotero-budget-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "scripts"));
  copyFileSync(join(root, "scripts/build.mjs"), join(cwd, "scripts/build.mjs"));
  for (const name of ["src", "node_modules", "package.json", "addon.json", "bootstrap.js", "prefpane.xhtml", "prefpane.js", "assets", "LICENSE"])
    symlinkSync(join(root, name), join(cwd, name));
  const canary = { ...DEMO_CONFIG, home: "/private/release-canary", projectId: crypto.randomUUID(), environmentId: crypto.randomUUID() };
  const local = join(cwd, "t3.local.json");
  writeFileSync(local, JSON.stringify(canary));
  const forbidden = [canary.home, canary.projectId, canary.environmentId];
  buildWith({}, cwd);
  checkUniversal(cwd, forbidden);
  writeFileSync(local, "{invalid");
  buildWith({ ZMC_T3_CONFIG: local }, cwd);
  checkUniversal(cwd, forbidden);
  assert.throws(() => buildWith({ ZMC_T3_PROFILE: "trial", ZMC_T3_CONFIG: local }, cwd));
});

// Leave dist/ holding the universal release.
test("universal release meets startup, panel, XPI and privacy budgets", () => {
  buildWith({});
  checkBudget();
  checkUniversal();
});
