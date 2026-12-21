// Bundle src/ into dist/ and zip it as the installable .xpi.
//   node scripts/build.mjs            -> dist/<slug>.xpi
//   node scripts/build.mjs --dev      -> unminified, readable stack traces (the dev harness uses this)
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { existsSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import en from "../src/locales/en.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dev = process.argv.includes("--dev");
const t3Profile = process.env.ZMC_T3_PROFILE === "trial" ? "trial" : "main";
const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const VALID_RUNTIME_MODES = ["approval-required", "auto-accept-edits", "auto", "full-access"];
function loadT3Config() {
  const configPath = process.env.ZMC_T3_CONFIG || join(root, "t3.local.json");
  if (!existsSync(configPath)) {
    if (process.env.ZMC_T3_ALLOW_DEMO === "1") {
      return {
        home: "/tmp/zotero-t3-demo",
        trialDir: "/tmp/zotero-t3-demo/Zotero Agent Trial",
        profileDir: "/tmp/zotero-t3-demo/Zotero/Profiles/demo.default",
        dataDir: "/tmp/zotero-t3-demo/ZoteroData",
        port: 23119,
        projectId: "00000000-0000-4000-8000-000000000001",
        environmentId: "00000000-0000-4000-8000-000000000002",
        workspaceRoot: "/tmp/zotero-t3-demo/Literature",
        nodePath: "/tmp/zotero-t3-demo/bin/node",
        t3Bin: "/tmp/zotero-t3-demo/.t3/bin/t3",
        zoteroCliBin: "/tmp/zotero-t3-demo/.local/bin/zotero-cli",
        runtimeMode: "approval-required",
      };
    }
    console.error("Missing plugin/t3.local.json. Copy plugin/t3.example.json to plugin/t3.local.json and fill in your Zotero profile and T3 IDs (see docs/t3-setup.md).");
    process.exit(1);
  }
  const raw = JSON.parse(readFileSync(configPath, "utf8"));
  const home = typeof raw.home === "string" && raw.home ? raw.home : homedir();
  const profileDir = raw.profileDir;
  const workspaceRoot = raw.workspaceRoot;
  const projectId = raw.projectId;
  const environmentId = raw.environmentId;
  if (typeof profileDir !== "string" || !profileDir || typeof workspaceRoot !== "string" || !workspaceRoot) {
    console.error(`Invalid ${configPath}: profileDir and workspaceRoot must be non-empty strings.`);
    process.exit(1);
  }
  if (typeof projectId !== "string" || !UUID_RE.test(projectId) || typeof environmentId !== "string" || !UUID_RE.test(environmentId)) {
    console.error(`Invalid ${configPath}: projectId and environmentId must be UUIDs.`);
    process.exit(1);
  }
  const port = raw.port === undefined ? 23119 : Number(raw.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`Invalid ${configPath}: port must be an integer between 1 and 65535.`);
    process.exit(1);
  }
  const runtimeMode = raw.runtimeMode === undefined ? "approval-required" : raw.runtimeMode;
  if (typeof runtimeMode !== "string" || !VALID_RUNTIME_MODES.includes(runtimeMode)) {
    console.error(`Invalid ${configPath}: runtimeMode must be one of ${VALID_RUNTIME_MODES.join(", ")}.`);
    process.exit(1);
  }
  return {
    home,
    trialDir: typeof raw.trialDir === "string" && raw.trialDir ? raw.trialDir : join(home, "Library/Application Support/Zotero Agent Trial"),
    profileDir,
    dataDir: typeof raw.dataDir === "string" && raw.dataDir ? raw.dataDir : join(home, "Zotero"),
    port,
    projectId,
    environmentId,
    workspaceRoot,
    nodePath: typeof raw.nodePath === "string" && raw.nodePath ? raw.nodePath : process.execPath,
    t3Bin: typeof raw.t3Bin === "string" && raw.t3Bin ? raw.t3Bin : join(home, ".t3/bin/t3"),
    zoteroCliBin: typeof raw.zoteroCliBin === "string" && raw.zoteroCliBin ? raw.zoteroCliBin : join(home, ".local/bin/zotero-cli"),
    runtimeMode,
  };
}
function loadNotebookConfig(raw, configPath) {
  if (raw?.notebook == null) return null;
  const nb = raw.notebook;
  const controlRe = /[\x00-\x1f\x7f-\x9f]/;
  const safeRel = (s) =>
    typeof s === "string" &&
    s.length > 0 &&
    !controlRe.test(s) &&
    !s.startsWith("/") &&
    !s.includes("\\") &&
    s.split("/").every((seg) => seg.length > 0 && seg !== "." && seg !== ".." && !seg.startsWith("."));
  if (typeof nb !== "object" || Array.isArray(nb)) {
    console.error(`Invalid ${configPath}: notebook must be an object.`);
    process.exit(1);
  }
  const safeRoot =
    typeof nb.root === "string" &&
    nb.root.length > 1 &&
    nb.root.startsWith("/") &&
    !nb.root.endsWith("/") &&
    !controlRe.test(nb.root) &&
    !nb.root.includes("\\") &&
    nb.root.slice(1).split("/").every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
  if (!safeRoot || typeof nb.vault !== "string" || !nb.vault.trim() || controlRe.test(nb.vault)) {
    console.error(`Invalid ${configPath}: notebook.root must be a clean absolute path and notebook.vault must be non-empty.`);
    process.exit(1);
  }
  const dirs = nb.dirs === undefined ? ["Library/Literature", "Library/Ideas", "Library/LabNotebook", "Library/Projects"] : nb.dirs;
  if (!Array.isArray(dirs) || !dirs.every(safeRel)) {
    console.error(`Invalid ${configPath}: notebook.dirs must be an array of safe relative paths.`);
    process.exit(1);
  }
  const reviewDir = nb.reviewDir === undefined ? "Review" : nb.reviewDir;
  if (!safeRel(reviewDir)) {
    console.error(`Invalid ${configPath}: notebook.reviewDir must be a safe relative path.`);
    process.exit(1);
  }
  return { root: nb.root, vault: nb.vault.trim(), dirs, reviewDir };
}
const rawLocalConfig = (() => {
  const configPath = process.env.ZMC_T3_CONFIG || join(root, "t3.local.json");
  return existsSync(configPath) ? { configPath, raw: JSON.parse(readFileSync(configPath, "utf8")) } : null;
})();
const t3Config = loadT3Config();
const t3Notebook = rawLocalConfig ? loadNotebookConfig(rawLocalConfig.raw, rawLocalConfig.configPath) : null;
const addon = JSON.parse(readFileSync(join(root, "addon.json"), "utf8"));
const out = join(root, "dist", "addon");

rmSync(join(root, "dist"), { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// Zotero 10 refuses a manifest without applications.zotero.update_url.
writeFileSync(join(out, "manifest.json"), JSON.stringify({
  manifest_version: 2,
  name: t3Profile === "trial" ? "Zotero Agent (T3 trial)" : addon.name,
  version: addon.version,
  description: addon.description,
  homepage_url: addon.homepage,
  icons: { 48: "assets/logo.svg", 96: "assets/logo.svg" }, // one SVG that follows the light/dark scheme: the same mark as the panel
  applications: { zotero: { id: addon.id, update_url: addon.updateUrl, strict_min_version: addon.minZotero, strict_max_version: "*" } },
}, null, 2));

for (const f of ["bootstrap.js", "prefpane.xhtml", "prefpane.js", "LICENSE"]) cpSync(join(root, f), join(out, f));
cpSync(join(root, "assets"), join(out, "assets"), { recursive: true });

// Two scripts, IIFE (Gecko's subscript loader takes no module syntax): plugin.js is what Zotero loads at startup,
// panel.js (host, agent runtime, UI) is read the first time the panel opens.
const common = { bundle: true, format: "iife", target: "firefox140", platform: "neutral", mainFields: ["module", "main"], legalComments: "none", charset: "utf8", minify: !dev || !!process.env.ZMC_MINIFY, define: { "process.env.NODE_ENV": '"production"', __TEST_HOOKS__: String(dev), __T3_PROFILE__: JSON.stringify(t3Profile), __T3_CONFIG__: JSON.stringify(t3Config) } };
await build({ ...common, entryPoints: [join(root, "src", "zotero", "plugin.ts")], outfile: join(out, "plugin.js"), globalName: "ZoteroChat" });
const bridge = (await build({
  entryPoints: [join(root, "src", "t3", "bridge.ts")], bundle: true, platform: "node",
  format: "cjs", target: "node24", write: false, minify: !dev, define: { __T3_PROFILE__: JSON.stringify(t3Profile), __T3_CONFIG__: JSON.stringify(t3Config) },
})).outputFiles[0].text;
const define = { ...common.define, __T3_NOTEBOOK__: JSON.stringify(t3Profile === "trial" ? null : t3Notebook), __T3_BRIDGE_SOURCE__: JSON.stringify(bridge),
  __T3_BRIDGE_HASH__: JSON.stringify(createHash("sha256").update(bridge).digest("hex")) };
// Each translation repeats the same 655 keys. Ship the key table once, preserving English fallback.
const catalogs = {
  name: "compact-catalogs",
  setup(builder) {
    builder.onLoad({ filter: /\/locales\/[^/]+\.ts$/ }, async ({ path }) => {
      if (path.endsWith("/languages.ts") || path.endsWith("/en.ts")) return;
      const catalog = (await import(pathToFileURL(path).href)).default;
      const values = Object.keys(en).map(key => catalog[key]);
      return { contents: `import en from "./en.ts";
        const values = ${JSON.stringify(values)};
        export default Object.fromEntries(Object.keys(en).map((key, i) => [key, values[i]]));` };
    });
  },
};
await build({ ...common, define, plugins: dev ? [] : [catalogs], entryPoints: [join(root, "src", "zotero", "panel.ts")], outfile: join(out, "panel.js"), globalName: "ZoteroChatPanel" });

const xpi = join(root, "dist", `${addon.slug}.xpi`);
execFileSync("zip", ["-9", "-q", "-r", xpi, "."], { cwd: out });
console.log(`built ${xpi}`);
