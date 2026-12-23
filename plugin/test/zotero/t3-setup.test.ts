import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";
import type { Spawner } from "../../src/types.ts";
import { createT3Setup } from "../../src/zotero/t3-setup.ts";
import { cliWrapper, createT3Host, registerDiscussions, openT3Host, waitForTrialClose } from "../../src/zotero/t3-host.ts";
import { withDefaults } from "../../src/zotero/defaults.ts";
import { demoConfig } from "../t3/fixtures.ts";

function fixture(t: TestContext) {
  const home = mkdtempSync(tmpdir() + "/agent's vault-");
  const profile = home + "/profile", base = profile + "/zotero-chat", data = home + "/Zotero";
  const cli = home + "/.local/bin/zotero-cli", wrapper = base + "/bin/zotero-cli";
  const t3 = home + "/.t3/bin/t3", runtime = home + "/.t3/userdata/server-runtime.json";
  const demo = demoConfig(false);
  const settings = withDefaults({ t3: { enabled: true, environmentId: demo.environmentId, workspaceRoot: demo.workspaceRoot,
    projectId: demo.projectId, projectName: "Saved", runtimeMode: "auto" } });
  const state = { version: "v22.1.0", pid: "42", online: true, installed: true, project: true,
    environment: { environmentId: demo.environmentId, serverVersion: "0.1.17", orchestrationProtocolVersion: 2 } };
  const calls: string[] = [];
  const spawner: Spawner = {
    spawn: assert.fail,
    async baseEnv() { return { PATH: "/usr/bin:/bin", NODE_OPTIONS: "bad", LD_PRELOAD: "bad", API_KEY: "secret" }; },
    async run(cmd, args, { env }) {
      calls.push(cmd);
      assert(!env.NODE_OPTIONS && !env.API_KEY && !env.LD_PRELOAD);
      let stdout: string;
      if (cmd === "/bin/sh") stdout = env.NAME === "node" ? process.execPath : env.NAME === "zotero-cli" ? cli : state.pid;
      else if (cmd === process.execPath) { assert.deepEqual(args, ["-v"]); stdout = state.version; }
      else {
        assert.equal(cmd, "/usr/bin/curl");
        assert.equal(args.at(-1), "http://127.0.0.1:3773/.well-known/t3/environment");
        stdout = JSON.stringify(state.environment);
      }
      return { code: cmd === "/usr/bin/curl" && !state.online ? 1 : 0, stdout, stderr: "" };
    },
  };
  const prefs: Record<string, unknown> = { "httpServer.enabled": true, "httpServer.localAPI.enabled": true, "httpServer.port": 23119 };
  const globals = {
    Services: { appinfo: { OS: "Darwin", processID: 42 }, dirsvc: { get: () => ({ path: home }) } },
    Ci: {}, Cc: { "@mozilla.org/file/local;1": { createInstance() {
      let path: string;
      return {
        initWithPath(p: string) { path = p; },
        exists: () => path === t3 ? state.installed : path !== "/usr/sbin/lsof" && existsSync(path),
        isExecutable: () => !!(statSync(path).mode & 0o111), isDirectory: () => statSync(path).isDirectory(),
        isSymlink: () => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false,
      };
    } } },
    PathUtils: { parent: dirname, filename: basename },
    IOUtils: {
      exists: existsSync, readUTF8: (p: string) => readFileSync(p, "utf8"),
      makeDirectory: (p: string) => mkdirSync(p, { recursive: true }),
      writeUTF8(p: string, text: string, { tmpPath }: { tmpPath: string }) {
        writeFileSync(tmpPath, text);
        renameSync(tmpPath, p);
      },
      setPermissions: chmodSync,
    },
    Zotero: {
      Prefs: { get: (k: string) => prefs[k] }, Profile: { dir: profile }, DataDirectory: { dir: data },
      Notifier: { registerObserver() {}, unregisterObserver() {} }, Reader: { _readers: [] }, logError: assert.fail,
    },
  };
  Object.assign(globalThis, globals);
  t.after(async () => {
    await waitForTrialClose();
    for (const k of Object.keys(globals)) Reflect.deleteProperty(globalThis, k);
    rmSync(home, { recursive: true, force: true });
  });
  for (const dir of [profile, data, dirname(cli), dirname(t3), dirname(runtime)]) mkdirSync(dir, { recursive: true });
  writeFileSync(t3, "#!/bin/sh\nexit 1", { mode: 0o700 });
  writeFileSync(runtime, JSON.stringify({ host: "127.0.0.1", port: 3773, origin: "http://127.0.0.1:3773" }));
  writeFileSync(home + "/cli", '#!/bin/sh\necho "$ZOTERO_LOCAL_WRITE|$ZOTERO_API_KEY|$ZOTERO_LOCAL_PORT|$HOME|$ZOTERO_DB_PATH|$*"\n', { mode: 0o700 });
  symlinkSync(home + "/cli", cli);
  const setup = createT3Setup({ dataDir: base, spawner, getSettings: () => state.project ? settings : withDefaults({}), t3Locked: false });
  return { setup, state, spawner, prefs, globals, settings, calls, home, base, data, cli, wrapper, runtime,
    open: (id = demo.projectId) => openT3Host(base, spawner, () => ({ ...settings, t3: { ...settings.t3!, projectId: id } })) };
}

test("passive checks only look up binaries, probe node -v and GET the public loopback environment", async t => {
  const { setup, state, calls, base, globals, runtime, settings } = fixture(t);
  globals.Services.appinfo.OS = "Linux";
  assert.deepEqual(await setup.status(), { supported: false, state: "not-installed" });
  globals.Services.appinfo.OS = "Darwin";
  state.installed = false;
  assert.equal((await setup.status()).state, "not-installed");
  assert.deepEqual(calls, []);
  state.installed = true;
  state.version = "v21.4.0";
  const old = await setup.status();
  assert.equal(old.state, "node-missing");
  assert.match(old.detail!, /^Node 22\+ required .*21\.4\.0/);
  state.version = "v24.0.0";
  state.online = false;
  assert.equal((await setup.status()).state, "not-running");
  state.online = true;
  state.environment.orchestrationProtocolVersion = 1;
  assert.equal((await setup.status()).state, "unsupported");
  state.environment.orchestrationProtocolVersion = 2;
  state.project = false;
  assert.equal((await setup.status()).state, "needs-project");
  state.project = true;
  assert.equal((await setup.status()).projectName, "Saved");
  writeFileSync(runtime, JSON.stringify({ host: "other", origin: "http://other:3773", port: 3773 }));
  assert.equal((await setup.status()).state, "not-running");
  assert.equal(calls.at(-1), process.execPath);
  assert(!existsSync(base));
  const { projectName, ...binding } = settings.t3!;
  assert.equal(withDefaults({ t3: { ...binding, projectName: "A\\B" } }).t3?.projectName, "A\\B");
  for (const invalid of ["A\nB", " ", 1])
    assert.deepEqual(withDefaults({ t3: { ...binding, projectName: invalid } as never }).t3, binding);
  for (const patch of [{ projectId: "broken" }, { runtimeMode: "bogus" }, { environmentId: 2 }, { workspaceRoot: "/a/./b" }])
    assert.equal(withDefaults({ t3: { ...settings.t3, ...patch } as never }).t3, undefined);
});

test("vault must be a real directory with Library/Literature", async t => {
  const { home, setup } = fixture(t);
  const validate = setup.validateNotebookRoot!;
  assert.equal((await validate(home)).ok, false);
  mkdirSync(home + "/Library/Literature", { recursive: true });
  assert.equal((await validate(home)).ok, true);
  symlinkSync(home, home + "/linked");
  for (const path of [home + "/linked", home + "/.", home + "/../", "relative", home + "\n", home + "\\", home + "/cli"])
    assert.equal((await validate(path)).ok, false);
});

test("profile and listener gate wrapper creation, exact legacy upgrade, shell quoting and read-only subcommands", async t => {
  const { open, wrapper, data, cli, prefs, state, base } = fixture(t);
  prefs["httpServer.port"] = 1234;
  await assert.rejects(open(), { code: "conflict" });
  prefs["httpServer.port"] = 23119;
  state.pid = "99";
  await assert.rejects(open(), { code: "conflict" });
  assert(!existsSync(base));
  state.pid = "42";
  mkdirSync(dirname(wrapper), { recursive: true });
  writeFileSync(wrapper, `#!/bin/sh
export ZOTERO_LOCAL=true ZOTERO_LOCAL_PORT=23119 ZOTERO_LOCAL_WRITE=false ZOTERO_DB_PATH="${data}/zotero.sqlite"
unset ZOTERO_LOCAL_API_KEY ZOTERO_API_KEY ZOTERO_LOCAL_SERVER_ID
exec "${cli}" "$@"\n`);
  const owner = await open();
  assert.equal(readFileSync(wrapper, "utf8"), cliWrapper(owner.config));
  for (const path of [wrapper, dirname(wrapper), owner.config.storageDir + "/cli-home"])
    assert.equal(statSync(path).mode & 0o777, 0o700);
  for (const args of ["search", "get", "read", "layout", "annotations list", "notes list", "collections list",
    "annotations --json list", "ann -v --verbose --json-schema list", "collections search", "coll --json search",
    "duplicates find", "db status", "library", "library --json", "library list", "--verbose --json search", "ann --help", "-v"]) {
    const r = spawnSync(wrapper, args.split(" "), { encoding: "utf8", env: { ZOTERO_API_KEY: "secret" } });
    assert.equal(r.status, 0, args);
    assert.equal(r.stdout.trim(), `false||23119|${owner.config.storageDir}/cli-home|${data}/zotero.sqlite|${args}`);
  }
  for (const args of ["annotations create", "notes create", "edit", "delete", "add", "batch", "db index",
    "config", "plugin", "open", "library --json delete", "annotations --json create", "db -v index",
    "--json -v notes delete", "collections add", "duplicates merge", "library delete", "--unknown", "ann"]) {
    const r = spawnSync(wrapper, args.split(" "), { encoding: "utf8" });
    assert.equal(r.status, 1, args);
    assert.match(r.stderr, /read-only/);
  }
  assert(!existsSync(owner.config.indexPath));
  await owner.dispose();
});


test("Trial upgrades only the literal old wrapper after checking its parent, file and temp path", async t => {
  const { home, base, prefs, globals, spawner } = fixture(t);
  Object.assign(prefs, { "httpServer.port": 23217, useDataDir: true, dataDir: home + "/data" });
  globals.Zotero.DataDirectory.dir = home + "/data";
  mkdirSync(home + "/data");
  const path = home + "/bin/zotero-cli";
  const config = { ...demoConfig(true), profileDir: home + "/profile", storageDir: base,
    indexPath: base + "/t3-papers.json", pendingDir: base + "/t3-pending", dataDir: home + "/data",
    nodePath: process.execPath, cliWrapperPath: path, zoteroCliBin: home + "/.venv/bin/zotero-cli" };
  const legacy = `#!/bin/sh
r="${home}"
export HOME="$r/cli-home" ZOTERO_LOCAL=true ZOTERO_LOCAL_PORT=23217 ZOTERO_DB_PATH="$r/data/zotero.sqlite"
unset ZOTERO_LOCAL_API_KEY ZOTERO_API_KEY ZOTERO_LOCAL_SERVER_ID
exec "$r/.venv/bin/zotero-cli" "$@"`;
  const validate = async () => {
    const owner = createT3Host(config, base, spawner);
    try { await owner.validate(); } finally { await owner.dispose(); }
  };
  for (const link of [dirname(path), path, path + ".tmp"]) {
    mkdirSync(dirname(link), { recursive: true });
    if (link.endsWith(".tmp")) writeFileSync(path, legacy);
    symlinkSync(home + "/missing", link);
    await assert.rejects(validate(), { code: "conflict" });
    assert(lstatSync(link).isSymbolicLink());
    if (link.endsWith(".tmp")) assert.equal(readFileSync(path, "utf8"), legacy);
    unlinkSync(link);
  }
  for (const source of [legacy + "\n\n", legacy + "\necho unexpected", legacy.replace("23217", "23119")]) {
    writeFileSync(path, source);
    await assert.rejects(validate(), { code: "conflict" });
    assert.equal(readFileSync(path, "utf8"), source);
  }
  for (const source of [legacy, legacy + "\n"]) {
    writeFileSync(path, source);
    chmodSync(path, 0o600);
    const before = statSync(path).ino;
    await validate();
    assert.notEqual(statSync(path).ino, before);
    assert.equal(statSync(path).mode & 0o777, 0o700);
    assert.equal(readFileSync(path, "utf8"), cliWrapper(config));
    assert.match(readFileSync(path, "utf8"), / ZOTERO_LOCAL_WRITE=false /);
  }
});

test("only a complete numeric library ID and user or group pair reach the isolated CLI", async t => {
  const { open, home, wrapper } = fixture(t);
  writeFileSync(home + "/cli", `#!/bin/sh
echo "$ZOTERO_LIBRARY_ID|$ZOTERO_LIBRARY_TYPE|$ZOTERO_LOCAL_API_KEY|$ZOTERO_API_KEY|$ZOTERO_LOCAL_SERVER_ID|$ZOTERO_NO_CLAUDE|$ZOTERO_LOCAL_WRITE"
`);
  const owner = await open();
  try {
    for (const [id, type, expected] of [
      ["123", "group", "123|group"], ["0", "user", "0|user"], ["42", undefined, "|"], [undefined, "user", "|"],
      ["", "group", "|"], ["-1", "group", "|"], ["1\n", "group", "|"], ["123x", "user", "|"], ["1", "other", "|"],
    ] as const) {
      const r = spawnSync(wrapper, ["library"], { encoding: "utf8", env: {
        ZOTERO_LIBRARY_ID: id, ZOTERO_LIBRARY_TYPE: type, ZOTERO_API_KEY: "secret",
        ZOTERO_LOCAL_API_KEY: "secret", ZOTERO_LOCAL_SERVER_ID: "secret", ZOTERO_LOCAL_WRITE: "true",
      } });
      assert.equal(r.status, 0);
      assert.equal(r.stdout.trim(), expected + "||||true|false");
    }
  } finally { await owner.dispose(); }
});

function previousWrapper(version: number, base: string, data: string, cli: string) {
  if (version === 1) return `#!/bin/sh
export ZOTERO_LOCAL=true ZOTERO_LOCAL_PORT=23119 ZOTERO_LOCAL_WRITE=false ZOTERO_DB_PATH="${data}/zotero.sqlite"
unset ZOTERO_LOCAL_API_KEY ZOTERO_API_KEY ZOTERO_LOCAL_SERVER_ID
exec "${cli}" "$@"`;
  const quote = (path: string) => "'" + path.replaceAll("'", "'\\''") + "'";
  return `#!/bin/sh
# zotero-agent-readonly-v2
export HOME=${quote(base + "/cli-home")} ZOTERO_NO_CLAUDE=true ZOTERO_LOCAL=true ZOTERO_LOCAL_PORT=23119 ZOTERO_LOCAL_WRITE=false ZOTERO_DB_PATH=${quote(data + "/zotero.sqlite")}
unset ZOTERO_LOCAL_API_KEY ZOTERO_API_KEY ZOTERO_LOCAL_SERVER_ID ZOTERO_LIBRARY_ID
allowed() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -v) [ "$#" -eq 1 ] && return 0 || shift ;;
      --verbose|--json|--json-schema) shift ;;
      config|search|s|get|g|layout|outline|read|export|related|coverage|synthesize|path|plugin|open|help) return 0 ;;
      --help|-h|--version) [ "$#" -eq 1 ]; return $? ;;
      annotations|ann|notes|n|collections|coll|library) case "$2" in list|--help|-h) return 0 ;; esac; return 1 ;;
      duplicates) case "$2" in find|--help|-h) return 0 ;; esac; return 1 ;;
      db) case "$2" in status|--help|-h) return 0 ;; esac; return 1 ;;
      *) return 1 ;;
    esac
  done
  return 1
}
allowed "$@" || { echo 'Zotero Agent permits read-only commands only' >&2; exit 1; }
exec ${quote(cli)} "$@"
`;
}

test("v1 and v2 wrapper upgrades accept relocated CLI and data paths only for exact templates", async t => {
  const { open, base, cli, data, wrapper } = fixture(t);
  mkdirSync(dirname(wrapper), { recursive: true });
  for (const version of [1, 2]) {
    for (const [oldData, oldCli] of [[data, "/old agent's/bin/zotero-cli"], ["/old agent's data", cli]] as const) {
      const prior = previousWrapper(version, base, oldData, oldCli);
      writeFileSync(wrapper, prior);
      const owner = await open();
      try {
        assert.equal(readFileSync(wrapper, "utf8"), cliWrapper(owner.config));
        assert.equal(statSync(wrapper).mode & 0o777, 0o700);
      } finally { await owner.dispose(); }
      for (const changed of [prior.replace("WRITE=false", "WRITE=true"), prior + "\necho changed",
        previousWrapper(version, base, "/data/../invalid", oldCli), previousWrapper(version, base, oldData, "relative")]) {
        writeFileSync(wrapper, changed);
        await assert.rejects(open(), { code: "conflict" });
        assert.equal(readFileSync(wrapper, "utf8"), changed);
      }
    }
  }
});

test("unexpected files and symlinks including dangling temp files are never overwritten", async t => {
  const { open, home, wrapper, base } = fixture(t);
  for (const path of [base, dirname(wrapper), wrapper, wrapper + ".tmp"]) {
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(home + "/absent", path);
    await assert.rejects(open(), { code: "conflict" });
    assert(lstatSync(path).isSymbolicLink());
    unlinkSync(path);
  }
  writeFileSync(wrapper, "#!/bin/sh\necho unexpected");
  await assert.rejects(open(), { code: "conflict" });
  assert.equal(readFileSync(wrapper, "utf8"), "#!/bin/sh\necho unexpected");
});

test("two windows share one binding and a different project waits for final shutdown", async t => {
  const { open } = fixture(t);
  const [a, b] = await Promise.all([open(), open()]);
  assert.equal(a.port, b.port);
  const next = crypto.randomUUID();
  await a.dispose();
  await assert.rejects(open(next), { code: "conflict" });
  const close = b.port.close.bind(b.port);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  b.port.close = async () => { await gate; await close(); };
  const closing = b.dispose();
  let resolved = false;
  const pending = open(next).then(host => { resolved = true; return host; });
  await new Promise(resolve => setImmediate(resolve));
  assert(!resolved);
  release();
  await closing;
  const other = await pending;
  assert.notEqual(other.port, b.port);
  assert.equal(other.config.projectId, next);
  await other.dispose();
});

test("discovery uses a clean one-shot bridge and prefers the matching legacy project without writing its index", async t => {
  const { home, setup, spawner, base, settings } = fixture(t);
  const source = "// test bridge";
  const hash = "a".repeat(64);
  Object.assign(globalThis, { __T3_BRIDGE_SOURCE__: source, __T3_BRIDGE_HASH__: hash });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "__T3_BRIDGE_SOURCE__");
    Reflect.deleteProperty(globalThis, "__T3_BRIDGE_HASH__");
  });
  const saved = settings.t3!;
  const index = base + "/t3-papers.json";
  mkdirSync(base);
  const legacy = JSON.stringify({ profile: "main", projectId: saved.projectId, environmentId: saved.environmentId });
  writeFileSync(index, legacy);
  let reply!: (line: string) => void;
  const projects = [
    { id: crypto.randomUUID(), name: "Other", workspaceRoot: "/projects/a" },
    { id: saved.projectId, name: "Saved", workspaceRoot: saved.workspaceRoot },
  ];
  spawner.spawn = async (cmd, args, opts) => {
    assert.equal(cmd, process.execPath);
    assert.deepEqual(args, [base + "/t3-bridge/bridge-" + hash + ".cjs", "--discover"]);
    assert.equal(readFileSync(args[0]!, "utf8"), source);
    assert.deepEqual(opts.env, { HOME: home, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" });
    let exit!: (code: number) => void;
    return {
      pid: 1, exited: new Promise<number>(resolve => { exit = resolve; }),
      onStdoutLine(fn) { reply = fn; }, onStderr(fn) { fn("private"); }, kill: assert.fail,
      write(text) {
        assert.deepEqual(JSON.parse(text), { v: 1, op: "discover", home, t3Bin: home + "/.t3/bin/t3" });
        reply(JSON.stringify({ v: 1, ok: true, result: { environmentId: saved.environmentId, serverVersion: "0.1.17", projects } }));
        exit(0);
      },
    };
  };
  assert.equal((await setup.discover()).suggestedProjectId, saved.projectId);
  assert.equal(readFileSync(index, "utf8"), legacy);
  writeFileSync(index, "{");
  projects.pop();
  assert.equal((await setup.discover()).suggestedProjectId, projects[0]!.id);
  assert.equal(readFileSync(index, "utf8"), "{");
});

test("main derives the notebook from the selected vault and rejects a changed wrapper before use", async t => {
  const { home, wrapper, open, settings } = fixture(t);
  mkdirSync(home + "/Library/Literature", { recursive: true });
  settings.t3!.notebookRoot = home;
  const host = await open();
  assert.deepEqual(host.config.notebook, {
    root: home, vault: basename(home), reviewDir: "Review",
    dirs: ["Library/Literature", "Library/Ideas", "Library/LabNotebook", "Library/Projects"],
  });
  writeFileSync(wrapper, cliWrapper(host.config) + "echo unexpected");
  await assert.rejects(host.validate(), { code: "conflict" });
  await host.dispose();
});

test("switching windows drain the prior binding outside the queue and reread settings", async t => {
  const { open, settings, base, spawner } = fixture(t);
  const [a, b] = await Promise.all([open(), open()]);
  await a.dispose();
  const stale = crypto.randomUUID(), next = crypto.randomUUID();
  settings.t3!.projectId = stale;
  const pending = openT3Host(base, spawner, () => settings);
  await new Promise(resolve => setImmediate(resolve));
  // Another queued request can still borrow the old binding while B is closing.
  const old = await open();
  assert.equal(old.port, b.port);
  await old.dispose();
  settings.t3!.projectId = next;
  const closing = b.dispose();
  const [first, second] = await Promise.all([pending, open(next)]);
  await closing;
  assert.equal(first.config.projectId, next);
  assert.equal(first.port, second.port);
  assert.notEqual(first.port, b.port);
  await Promise.all([first.dispose(), second.dispose()]);
});

test("an open queued behind shutdown uses settings from the end of shutdown", async t => {
  const { open, base, spawner, settings } = fixture(t);
  const original = await open();
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const close = original.port.close.bind(original.port);
  original.port.close = async () => { await gate; await close(); };
  const closing = original.dispose();
  let reads = 0;
  const pending = openT3Host(base, spawner, () => { reads++; return settings; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 0);
  settings.t3!.projectId = crypto.randomUUID();
  resume();
  await closing;
  const owner = await pending;
  assert.equal(owner.config.projectId, settings.t3!.projectId);
  await owner.dispose();
});

test("disposing a loaded old project preserves the new project's cold discussion menu", async t => {
  const { open, prefs, globals, base, settings } = fixture(t);
  const { Bridge } = await import("../../src/t3/client.ts");
  t.mock.method(Bridge.prototype, "call", async () => ({}));
  const parent = { key: "PAPER123", libraryID: 1, isRegularItem: () => true, isAttachment: () => false, getDisplayTitle: () => "Paper" };
  Object.assign(globals.Zotero, { Items: { getByLibraryAndKey: () => parent } });
  let menu!: (event: any) => void;
  Object.assign(globals.Zotero.Reader, { registerEventListener(_: string, handler: typeof menu) { menu = handler; } });
  const owner = await open();
  writeFileSync(owner.config.indexPath, JSON.stringify({ ...owner.config, version: 1, papers: {} }));
  const handle = await owner.port.acquire({ libraryID: 1, itemKey: parent.key });
  handle.release();
  const next = { ...settings.t3!, projectId: crypto.randomUUID() };
  prefs["extensions.zotero-chat.settings"] = JSON.stringify({ t3: next });
  writeFileSync(base + "/t3-papers.json", JSON.stringify({
    ...next, version: 1, profile: "main", papers: { "1:PAPER123": {
      sent: {}, draft: { revision: 0, text: "", chips: [] }, pending: null, threadId: null,
      anchors: [{ state: "linked", rowKeys: ["r"], id: "anchor",
        ref: { libraryID: 1, attachmentKey: "ATTACH12", annotationKey: "ANN12345" } }],
    } },
  }));
  await registerDiscussions("test", assert.fail, () => true);
  const commands = () => {
    const labels: string[] = [];
    menu({ reader: { _item: { key: "ATTACH12", libraryID: 1, parentItem: parent, isPDFAttachment: () => true } },
      params: { ids: ["ANN12345"] }, append: (cmd: { label: string }) => labels.push(cmd.label) });
    return labels;
  };
  assert.deepEqual(commands(), ["Open discussion in Zotero Agent"]);
  await owner.dispose();
  assert.deepEqual(commands(), ["Open discussion in Zotero Agent"]);
});
