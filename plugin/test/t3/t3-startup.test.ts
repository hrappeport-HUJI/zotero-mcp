import { PIN, T3_PROFILE } from "./fixtures.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";


test("the Trial menu warms on idle, retries failed validation and never loads panel.js during startup", async () => {
  const script = buildSync({
    entryPoints: ["src/zotero/plugin.ts"],
    bundle: true,
    write: false,
    format: "iife",
    target: "firefox140",
    globalName: "ZoteroChat",
    platform: "neutral",
    mainFields: ["module", "main"],
    charset: "utf8",
    legalComments: "none",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"', __TEST_HOOKS__: "false", __T3_PROFILE__: JSON.stringify(T3_PROFILE) },
  }).outputFiles[0]!;
  assert(script.contents.length < 12_000);
  assert(!script.text.includes("za-fig-overlay-style"));
  const idle: (() => Promise<void>)[] = [];
  const win = { document: { getElementById: () => null }, requestIdleCallback: (fn: () => Promise<void>) => idle.push(fn) };
  let loads = 0,
    attempts = 0,
    errors = 0;
  let selection!: (event: object) => void;
  const context = {
    Components: { utils: { now: Date.now } },
    ChromeUtils: {},
    IOUtils: {},
    PathUtils: {},
    Cc: {},
    Ci: {},
    Services: {
      obs: { addObserver() {}, removeObserver() {} },
      scriptloader: {
        loadSubScript(_: string, scope: any) {
          loads++;
          scope.ZoteroChatPanel = {
            async registerDiscussions() {
              if (!attempts++) throw Error("temporarily unavailable");
            },
            async waitForTrialClose() {},
          };
        },
      },
    },
    Zotero: {
      Profile: { dir: PIN.profileDir },
      Prefs: { get: (key: string) => (key === "httpServer.port" ? PIN.port : key.endsWith("settings") ? JSON.stringify({ t3: { enabled: true } }) : undefined) },
      PreferencePanes: { register: async () => {} },
      logError: () => {
        errors++;
      },
      getMainWindow: () => win,
      getMainWindows: () => [win],
      Reader: {
        registerEventListener(type: string, callback: typeof selection) {
          if (type === "renderTextSelectionPopup") selection = callback;
        },
      },
    },
  };
  const plugin = runInNewContext(script.text + "\nZoteroChat.createPlugin({id:'test',rootURI:'test/'})", context);
  await plugin.startup();
  assert.equal(loads, 0);
  await idle.shift()!();
  assert.equal(errors, 1);
  selection({});
  await idle.shift()!();
  selection({});
  assert.equal(idle.length, 0);
  assert.equal(attempts, 2);
  assert.equal(loads, 1);
  await plugin.shutdown();
});
