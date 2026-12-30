// Bundle src/ into dist/ and zip it as the installable .xpi.
//   node scripts/build.mjs            -> dist/<slug>.xpi
//   node scripts/build.mjs --dev      -> unminified, readable stack traces (the dev harness uses this)
// Only isolated Trial builds read local machine settings. Main binds at runtime.
import { absolutePath, validateBridgeConfig } from "../src/t3/wire.ts";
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
async function loadTrial() {
  const path = process.env.ZMC_T3_CONFIG || join(root, "t3.local.json");
  if (!process.env.ZMC_T3_CONFIG && process.env.ZMC_T3_ALLOW_DEMO === "1")
    return (await import("../test/t3/fixtures.ts")).demoConfig(true);
  if (!existsSync(path)) throw new Error("Trial requires a T3 config file");
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const home = absolutePath(raw.home ?? homedir());
  const trial = absolutePath(raw.trialDir ?? join(home, "Library/Application Support/Zotero Agent Trial"));
  const profileDir = trial + "/profile", storageDir = profileDir + "/zotero-chat";
  const config = {
    profile: "trial", profileDir, storageDir, dataDir: trial + "/data", port: 23217,
    indexPath: storageDir + "/t3-papers.json", pendingDir: storageDir + "/t3-pending",
    projectId: raw.projectId, environmentId: raw.environmentId, workspaceRoot: raw.workspaceRoot,
    home, nodePath: absolutePath(raw.nodePath ?? process.execPath), t3Bin: absolutePath(raw.t3Bin ?? home + "/.t3/bin/t3"),
    zoteroCliBin: trial + "/.venv/bin/zotero-cli", cliWrapperPath: trial + "/bin/zotero-cli",
    runtimeMode: "approval-required", notebook: null, sessionLabel: "zotero-agent-trial",
  };
  validateBridgeConfig(config);
  return config;
}
const t3Config = t3Profile === "trial" ? await loadTrial() : null;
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
const common = { bundle: true, format: "iife", target: "firefox140", platform: "neutral", mainFields: ["module", "main"], legalComments: "none", charset: "utf8", minify: !dev || !!process.env.ZMC_MINIFY, define: { "process.env.NODE_ENV": '"production"', __TEST_HOOKS__: String(dev), __T3_PROFILE__: JSON.stringify(t3Profile), __T3_TRIAL_CONFIG__: JSON.stringify(t3Config) } };
await build({ ...common, entryPoints: [join(root, "src", "zotero", "plugin.ts")], outfile: join(out, "plugin.js"), globalName: "ZoteroChat" });
const bridge = (await build({
  entryPoints: [join(root, "src", "t3", "bridge.ts")], bundle: true, platform: "node",
  format: "cjs", target: "node22", write: false, minify: !dev, define: { __T3_PROFILE__: JSON.stringify(t3Profile), __T3_TRIAL_CONFIG__: JSON.stringify(t3Config) },
})).outputFiles[0].text;
const define = { ...common.define, __T3_BRIDGE_SOURCE__: JSON.stringify(bridge),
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
// Ship only file entries, without host UID/GID and extra timestamps.
execFileSync("zip", ["-9", "-q", "-X", "-D", "-r", xpi, "."], { cwd: out });
console.log(`built ${xpi} (${t3Config ? "isolated Trial" : "universal"})`);
