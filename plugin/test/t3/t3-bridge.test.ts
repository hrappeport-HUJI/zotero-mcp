import { PIN, T3_PROFILE, RUNTIME_MODE } from "./fixtures.ts";
// Exercise the actual compiled Node entry in memory. No real CLI, files, network or tokens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { promisify } from "node:util";
import { PassThrough } from "node:stream";
import { runInNewContext } from "node:vm";
import { setImmediate as tick } from "node:timers/promises";
import { buildSync } from "esbuild";
import { encode, type Args, type Op } from "../../src/t3/wire.ts";

const script = buildSync({
  entryPoints: ["src/t3/bridge.ts"],
  platform: "node",
  format: "cjs",
  target: "node22",
  bundle: true,
  write: false,
  define: { __T3_PROFILE__: JSON.stringify(T3_PROFILE), __T3_TRIAL_CONFIG__: JSON.stringify(T3_PROFILE === "trial" ? PIN : null) },
}).outputFiles[0]!.text;
const threadId = crypto.randomUUID();
function harness(failure = "", discovery = false) {
  const stdout = new EventEmitter(),
    stdin = new PassThrough();
  const env = {
    environmentId: PIN.environmentId,
    capabilities: { inlineMessageContext: failure !== "legacy" },
    serverVersion: failure === "version" ? "0.2.0" : "0.1.18",
    orchestrationProtocolVersion: failure === "protocol" ? 3 : 2,
  };
  let intervals = 0;
  const exits: number[] = [];
  const proc = Object.assign(new EventEmitter(), { argv: discovery ? ["--discover"] : [], stdin, stdout,
    getuid: () => 501,
    stderr: { write() {} }, exit: (code: number) => exits.push(code) });
  const sent: any[] = [],
    lines: any[] = [],
    cli: string[][] = [],
    renewals: (() => void)[] = [],
    timeouts: (() => void)[] = [];
  let serial = 0;
  let resume!: () => void;
  const pause = new Promise<void>((resolve) => (resume = resolve));
  const attachment = { type: "image", name: "figure.png", id: "sent-image", mimeType: "image/png", sizeBytes: 3 };
  let downloads = 0, snapshotReads = 0;
  const snapshot = {
    threadId,
    snapshotSequence: 4,
    projection: {
      messages: [{ role: "user", attachments: [attachment] }],
      visibleTurnItems: [] as any[],
      thread: {
        id: threadId,
        projectId: failure === "thread" ? "wrong" : PIN.projectId,
        modelSelection: { instanceId: "codex", model: "a" },
      },
    },
  };
  const sockets: Socket[] = [];
  class Socket extends EventEmitter {
    static OPEN = 1;
    readyState = 1;
    onmessage?: (e: { data: string }) => void;
    onclose?: () => void;
    constructor(url: string) {
      super();
      sockets.push(this);
      assert(url.startsWith("ws://127.0.0.1:3773/ws?orchestrationProtocol=2&wsTicket="));
      queueMicrotask(() => this.emit("open"));
    }
    push(frame: unknown) {
      this.onmessage?.({ data: JSON.stringify(frame) });
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
    send(raw: string) {
      const f = JSON.parse(raw);
      sent.push(f);
      if (f.tag === "orchestration.dispatchCommand" || f.tag === "orchestration.launchThread")
        this.push({ _tag: "Exit", requestId: f.id, exit: { _tag: "Success", value: snapshot } });
      if (f.tag === "attachments.createUploadUrl" || f.tag === "attachments.delete")
        this.push({
          _tag: "Exit",
          requestId: f.id,
          exit: {
            _tag: "Success",
            value:
              f.tag === "attachments.delete"
                ? {}
                : {
                    attachmentId: "pending-1",
                    relativeUrl:
                      failure === "url"
                        ? "https://example.org/file"
                        : failure === "dot"
                          ? "/api/attachments/upload/.."
                          : "/api/attachments/upload/ok.png",
                  },
          },
        });
      if (f.tag === "assets.createUrl") {
        const relativeUrl = failure === "cross" ? "//example.org/api/assets/token/figure.png" :
          failure === "traversal" ? "/api/assets/../../auth" : "/api/assets/private-token/figure.png";
        this.push({ _tag: "Exit", requestId: f.id, exit: { _tag: "Success", value: { relativeUrl } } });
      }
      if (f.tag === "server.getConfig")
        this.push({
          _tag: "Exit",
          requestId: f.id,
          exit: {
            _tag: "Success",
            value: {
              environment: env,
              privateConfig: "withheld",
              providers: [
                {
                  instanceId: "codex",
                  driver: "codex",
                  enabled: true,
                  installed: true,
                  status: "ready",
                  auth: { status: "authenticated" },
                  supportedRuntimeModes: failure === "ask-only" ? ["approval-required"] : undefined,
                  models: [
                    {
                      name: "A",
                      slug: "a",
                      capabilities: {
                        optionDescriptors: [
                          { id: "effort", type: "select", role: "mode", options: [] },
                          {
                            id: "reasoningEffort",
                            type: "select",
                            role: "reasoning",
                            options: [{ id: "high", label: "High", isDefault: true }],
                          },
                        ],
                      },
                    },
                  ],
                },
                { instanceId: "disabled", driver: "x", enabled: false, models: [] },
              ],
            },
          },
        });
    }
  }
  Object.assign(stdout, {
    write: (line: string) => {
      const m = JSON.parse(line);
      lines.push(m);
      return m.event !== "chunk";
    },
  });
  const fake = {
    "node:fs": {
      constants: { O_RDONLY: 0, O_NOFOLLOW: 1, O_NONBLOCK: 2 },
      openSync: () => 22,
      closeSync: () => {},
      fstatSync: () => ({ isFile: () => true, size: failure === "large-local" ? 16 * 1024 * 1024 : 8,
        uid: failure === "other-owner" ? 502 : 501, nlink: failure === "hardlink" ? 2 : 1 }),
      readSync: (_fd: number, b: Buffer) => b.write(failure === "bad-local" ? "0000000000000000" : "89504e470d0a1a0a", "hex"),
      realpathSync: (p: string) => (failure === "symlink" ? "/wrong" : p === "/tmp" ? "/private/tmp" : p),
      lstatSync: () => ({ isFile: () => true, size: 3 }),
      readFileSync: (path: string) =>
        path.startsWith(PIN.pendingDir + "/")
          ? Buffer.from("png")
          : JSON.stringify({
              host: "127.0.0.1",
              port: 3773,
              origin: failure === "origin" ? "http://example.org" : "http://127.0.0.1:3773",
            }),
    },
    "node:events": { once },
    "node:util": { promisify },
    "node:child_process": {
      execFile: Object.assign(() => assert.fail(), {
        [promisify.custom]: (_cmd: string, args: string[]) => {
          cli.push(args);
          const id = "probe-" + cli.length;
          const work = async () => {
            if (failure === "expired" && args[2] === "revoke")
              throw Object.assign(Error("CLI failure"), { stderr: "Session not found" });
            if (failure === "slow-" + args[2] && cli.length > 1) await pause;
            return { stdout: JSON.stringify({ sessionId: id, token: "withheld" }) };
          };
          return Object.assign(work(), { child: {} });
        },
      }),
    },
  };
  runInNewContext(script, {
    require: (name: keyof typeof fake) => fake[name],
    process: proc,
    Buffer,
    TextEncoder,
    URL,
    AbortSignal,
    WebSocket: Socket,
    setTimeout: (cb: () => void, ms: number) => {
      if (ms === 2880000) renewals.push(cb);
      if (ms === 20000) timeouts.push(cb);
      if (ms < 1000) queueMicrotask(cb);
    },
    clearTimeout() {},
    setInterval: () => { intervals++; return { unref() {} }; },
    fetch: async (url: string, options: RequestInit) => {
      assert.equal(options.redirect, "error");
      const path = new URL(url).pathname;
      if (path.endsWith("/bounded")) snapshotReads++;
      if (discovery && path === "/api/projects") {
        if (failure === "projects") throw new Error("withheld private failure");
        const p = { id: PIN.projectId, title: "Selected", workspaceRoot: PIN.workspaceRoot, private: "withheld" };
        return { ok: true, json: async () => ({ projects: [p, { ...p, archivedAt: "then" },
          { ...p, deletedAt: "then" }, { ...p, workspaceRoot: "/tmp/../wrong" }, { ...p, id: "bad" }] }) };
      }
      if (path.startsWith("/api/assets/")) {
        assert.equal(options.headers, undefined);
        assert(options.signal);
        assert.equal(new URL(url).origin, "http://127.0.0.1:3773");
        downloads++;
        if (failure === "missing" || (failure === "expired-asset" && downloads === 1)) return new Response("", { status: 404 });
        if (failure === "html") return new Response("<p>Chart</p>", { headers: { "Content-Type": "text/html; charset=utf-8" } });
        const headers = new Headers({ "Content-Type": failure === "mime" ? "image/svg+xml" : "image/png; charset=utf-8" });
        if (failure === "length") headers.set("Content-Length", String(16 * 1024 * 1024));
        return new Response(failure === "size" ? new Uint8Array(15 * 1024 * 1024 + 1) : "png", { headers });
      }
      if (path.endsWith("/history")) return {
        ok: true, status: 200, json: async () => ({ items: [
          { sourceThreadId: threadId, item: { attachments: [{ ...attachment, id: "in-history" }] } },
          { sourceThreadId: "other", item: { attachments: [{ ...attachment, id: "foreign-history" }] } },
        ] }),
      };
      if (path.startsWith("/api/attachments/upload/")) {
        assert.equal(url, "http://127.0.0.1:3773/api/attachments/upload/ok.png");
        assert.equal(options.method, "POST");
        assert.equal(options.body?.toString(), "png");
        assert.deepEqual(Object.keys(options.headers!), ["Content-Type"]);
        return { status: failure === "post" ? 200 : 204 };
      }
      const value =
        path === "/.well-known/t3/environment"
          ? env
          : path === "/api/projects"
            ? { projects: [{ id: PIN.projectId, workspaceRoot: failure === "project" ? "/wrong" : PIN.workspaceRoot }] }
            : path === "/api/auth/websocket-ticket/rpc"
              ? { ticket: "withheld" }
              : snapshot;
      return { ok: true, status: 200, json: async () => value };
    },
  });
  const call = async (op: Op, args: Args = {}) => {
    const id = String(++serial);
    stdin.write(encode({ v: 1, id, op, args }));
    await tick();
    return lines.find((r) => r.id === id);
  };
  return { lines, exits, intervals: () => intervals, sockets, cli, sent, call, stdout, stdin, proc, renewals, timeouts, resume: () => resume(),
    snapshot, attachment, snapshotReads: () => snapshotReads };
}

test("loopback and project pins fail closed before work, setup failure revokes", async () => {
  const bad = harness("origin");
  assert.equal((await bad.call("hello", PIN)).ok, false);
  assert.equal(bad.cli.length, 0);
  const project = harness("project");
  assert.equal((await project.call("hello", PIN)).ok, false);
  assert.deepEqual(
    project.cli.map((a) => a[2]),
    ["issue", "revoke"],
  );
  assert.equal(project.sockets.length, 0);
  const outside = harness("thread");
  assert((await outside.call("hello", PIN)).ok);
  for (const op of ["snapshot", "history", "subscribe", "dispatch", "detail"] as const)
    assert.equal((await outside.call(op, { threadId })).error.code, "conflict");
  assert(outside.sent.every((r) => r.tag === "server.getConfig"));
  await outside.call("close");
});
test("no raw config, forbidden commands or unvalidated uploads. One Ack waits for drain, renewal resumes from the applied sequence", async () => {
  const h = harness();
  await h.call("hello", PIN);
  assert.equal((await h.call("config")).result[0].instanceId, "codex");
  assert.equal(
    (await h.call("dispatch", { threadId, type: "thread.archive", commandId: crypto.randomUUID() })).error.code,
    "unsupported",
  );
  for (const op of ["upload", "discard"] as const) assert.equal((await h.call(op)).error.code, "invalid");
  const sub = await h.call("subscribe", { threadId, afterSequence: 4 });
  const r = h.sent.at(-1);
  assert.equal(r.tag, "orchestration.subscribeThread");
  assert.deepEqual(r.payload, {
    threadId,
    afterSequence: 4,
    requestCompletionMarker: true,
    acceptBoundedSnapshot: true,
    acceptTextDeltas: true,
  });
  h.sockets[0]!.push({
    _tag: "Chunk",
    requestId: r.id,
    values: [{ kind: "event", sequence: 8, event: { threadId } }, { kind: "synchronized" }],
  });
  await tick();
  assert.equal(h.lines.at(-1).subscriptionId, sub.id);
  assert(!h.sent.some((x) => x._tag === "Ack"));
  h.stdout.emit("drain");
  await tick();
  assert.equal(h.sent.filter((x) => x._tag === "Ack").length, 1);
  h.renewals[0]!();
  await tick();
  assert.equal(h.sockets.length, 2);
  assert.equal(h.sockets[0]!.readyState, 3);
  assert.deepEqual(
    h.lines.filter((l) => l.event === "link").map((l) => l.state),
    ["up"],
  );
  assert.equal(h.sent.at(-1).payload.afterSequence, 8);
  assert.deepEqual(
    h.cli.map((a) => a[2]),
    ["issue", "issue", "revoke"],
  );
  await h.call("unsubscribe", { subscriptionId: sub.id });
  assert.equal(h.sent.at(-1)._tag, "Interrupt");
  await h.call("close");
  assert.equal(h.cli.at(-1)?.[2], "revoke");
  assert(!JSON.stringify(h.lines).includes("withheld"));
});
for (const signal of ["SIGTERM", "SIGINT", "EOF"])
  test(signal + " revokes exactly one owned lease", async () => {
    const h = harness();
    await h.call("hello", PIN);
    if (signal === "EOF") h.stdin.end();
    else h.proc.emit(signal);
    await tick();
    assert.deepEqual(
      h.cli.map((a) => a[2]),
      ["issue", "revoke"],
    );
    assert.equal(h.cli[1]!.at(-1), "probe-1");
  });

test("accept patch releases only on protocol 2, project unavailable providers and reasoning descriptors", async () => {
  for (const failure of ["protocol", "version"]) {
    const h = harness(failure);
    const { error } = await h.call("hello", PIN);
    assert.equal(error.code, "unsupported");
    assert.match(error.message, /not validated/);
    assert.equal(h.cli.length, 0);
  }
  const h = harness();
  assert.equal((await h.call("hello", PIN)).result.serverVersion, "0.1.18");
  const { result } = await h.call("config");
  assert.equal(result[0].models[0].effort.default, "high");
  assert.equal(result[1].available, false);
  assert.equal(result[1].unavailableReason, "Disabled");
  await h.call("close");
});

test("Effect faults affect only their own stream or call and clean Exit has no error", async () => {
  const h = harness();
  await h.call("hello", PIN);
  for (const tag of ["Defect", "ClientProtocolError", "Exit"]) {
    const s = await h.call("subscribe", { threadId, afterSequence: 1, acceptTextDeltas: false });
    assert.equal(h.sent.at(-1).payload.acceptTextDeltas, false);
    h.sockets[0]!.push({ _tag: tag, requestId: h.sent.at(-1).id, exit: { _tag: "Success" } });
    await tick();
    const end = h.lines.at(-1);
    assert.equal(end.subscriptionId, s.id);
    assert.equal(end.event, "end");
    assert.equal(end.error?.code, tag === "Exit" ? undefined : "offline");
  }
  await h.call("detail", { threadId, itemId: "item" });
  h.sockets[0]!.push({ _tag: "Defect", requestId: h.sent.at(-1).id });
  await tick();
  assert.equal(h.lines.at(-1).error.code, "offline");
  assert((await h.call("config")).ok);
  assert.equal(h.sockets.length, 1);
  await h.call("close");
});

test("pending upload only reads local basenames, requires signed loopback path and 204, discards owned IDs", async () => {
  const data = { file: "crop.png", name: "figure.png", type: "image", mimeType: "image/png" };
  for (const failure of ["", "url", "dot", "post", "symlink"]) {
    const h = harness(failure);
    await h.call("hello", PIN);
    for (const file of [".", "..", "a/../file", "/tmp/file", "x\\y", "bad\0file"]) {
      assert.equal((await h.call("upload", { ...data, file })).error.code, "invalid");
    }
    assert.equal(h.sent.filter((x) => x.tag === "attachments.createUploadUrl").length, 0);
    const r = await h.call("upload", data);
    if (!failure) {
      assert.deepEqual(r.result, { id: "pending-1", type: "image", name: "figure.png", mimeType: "image/png", sizeBytes: 3 });
      assert.equal((await h.call("discard", { attachmentId: "claimed-id" })).ok, false);
      assert.equal((await h.call("discard", { attachmentId: r.result.id })).ok, true);
    } else assert.equal(r.ok, false);
    assert.deepEqual(
      h.sent.filter((f) => f.tag === "attachments.delete").map((f) => f.payload.attachmentId),
      failure === "symlink" ? [] : ["pending-1"],
    );
    await h.call("close");
  }
});

test("unary timeout returns retryable offline without taking the bridge down", async () => {
  const h = harness();
  await h.call("hello", PIN);
  await h.call("detail", { threadId, itemId: "slow" });
  h.timeouts.at(-1)!();
  await tick();
  assert.equal(h.lines.at(-1).error.code, "offline");
  assert.equal(h.lines.at(-1).error.retryable, true);
  assert((await h.call("config")).ok);
  assert.equal(h.sockets.length, 1);
  await h.call("close");
});

test("an expired lease is removed from the shutdown cleanup set", async () => {
  const h = harness("expired");
  await h.call("hello", PIN);
  await h.call("close");
  h.proc.emit("exit");
  assert.equal(h.cli.filter((a) => a[2] === "revoke").length, 1);
});

test("renewal leaves RPC live and shutdown waits for late issue and revocation", async () => {
  for (const mode of ["slow-issue", "slow-revoke"]) {
    const h = harness(mode);
    await h.call("hello", PIN);
    h.renewals[0]!();
    await tick();
    assert((await h.call("config")).ok);
    assert.equal(await h.call("close"), undefined);
    h.resume();
    await tick();
    assert.deepEqual(
      h.cli
        .filter((a) => a[2] === "revoke")
        .map((a) => a[3])
        .sort(),
      ["probe-1", "probe-2"],
    );
    assert(h.lines.some((r) => r.id === "3" && r.ok));
  }
});

test("successful launch and dispatch release upload ownership until journal recovery", async () => {
  for (const op of ["launch", "dispatch"] as const) {
    const h = harness();
    await h.call("hello", PIN);
    const upload = await h.call("upload", { file: "a.png", name: "figure.png", type: "image", mimeType: "image/png" });
    const message = { messageId: crypto.randomUUID(), text: "look", attachments: [upload.result] };
    const command =
      op === "launch"
        ? { projectId: PIN.projectId, title: "Paper", modelSelection: { instanceId: "codex", model: "a" }, initialMessage: message }
        : { type: "message.dispatch", ...message };
    assert((await h.call(op, { ...command, threadId, commandId: crypto.randomUUID() })).ok);
    assert.equal((await h.call("discard", { attachmentId: upload.result.id })).ok, false);
    assert(!h.sent.some((f) => f.tag === "attachments.delete"));
    await h.call("close");
  }
});

test("chat permissions respect the provider, trial lock and current state of this thread", async () => {
  for (const failure of ["", "ask-only"]) {
    const h = harness(failure);
    await h.call("hello", PIN);
    const p = h.snapshot.projection;
    Object.assign(p.thread, { runtimeMode: "approval-required" });
    Object.assign(p, { runs: [] });
    const common = { threadId, commandId: crypto.randomUUID() };
    const opts = { ...common, type: "thread.runtime-mode.set", runtimeMode: "auto", expected: "approval-required" };
    const launch = { ...common, projectId: PIN.projectId, title: "Paper", modelSelection: p.thread.modelSelection,
      initialMessage: { messageId: crypto.randomUUID(), text: "Hi", attachments: [] } };
    for (const runtimeMode of ["full-access", "unknown", null]) {
      assert.equal((await h.call("dispatch", { ...opts, runtimeMode })).ok, false);
      assert.equal((await h.call("launch", { ...launch, runtimeMode })).ok, false);
    }
    assert.equal((await h.call("dispatch", { ...opts, expected: "auto" })).ok, false);
    for (const state of [{ runs: [{ status: "running" }] }, { runs: [{ status: "queued" }] },
      { runs: [], runtimeRequests: [{ status: "pending" }] }]) {
      Object.assign(p, state);
      assert.equal((await h.call("dispatch", opts)).ok, false);
    }
    Object.assign(p, { runtimeRequests: [] });
    Object.assign(p.thread, { archivedAt: "yesterday" });
    assert.equal((await h.call("dispatch", opts)).ok, false);
    Object.assign(p.thread, { archivedAt: null });
    assert(!h.sent.some(f => f.tag === "orchestration.dispatchCommand" || f.tag === "orchestration.launchThread"));
    const allowed = T3_PROFILE === "main" && !failure;
    assert.equal((await h.call("dispatch", opts)).ok, allowed);
    if (allowed) assert.deepEqual(h.sent.at(-1).payload, { ...common, type: opts.type, runtimeMode: "auto" });
    assert.equal((await h.call("launch", { ...launch, runtimeMode: "auto-accept-edits" })).ok, allowed);
    if (allowed) assert.equal(h.sent.at(-1).payload.runtimeMode, "auto-accept-edits");
    await h.call("close");
  }
});

test("hello negotiates context and both send operations forward only referenced, bounded records", async () => {
  const h = harness();
  assert.equal((await h.call("hello", PIN)).result.inlineMessageContext, true);
  const ref = "[Paper](t3-context://v1/zotero/z1)";
  const record = { version: 1, contextId: "z1", label: "Paper", kind: "zotero", payload: { q: "q".repeat(59992) } };
  const context = { version: 1, records: [record] };
  const message = { messageId: crypto.randomUUID(), text: ref + "\n\nquestion", context, attachments: [] };
  const common = { threadId, commandId: crypto.randomUUID() };
  assert.equal(JSON.stringify(record.payload).length, 60000);
  assert((await h.call("launch", {
    ...common, projectId: PIN.projectId, title: "Paper", modelSelection: { instanceId: "codex", model: "a" }, initialMessage: message,
  })).ok);
  assert.equal(RUNTIME_MODE, "approval-required");
  assert.equal(h.sent.at(-1).payload.runtimeMode, RUNTIME_MODE);
  assert.deepEqual(h.sent.at(-1).payload.initialMessage, message);
  const dispatch = { ...common, ...message, type: "message.dispatch" };
  assert((await h.call("dispatch", dispatch)).ok);
  assert.deepEqual(h.sent.at(-1).payload.context, context);
  for (const invalid of [
    { text: "question" }, { text: ref.replace("z1", "z12") },
    { text: "```md\n" + ref + "\n```" }, { text: "~~~\n" + ref },
    { text: "````text\n```\n" + ref + "\n````" },
    { context: { version: 2, records: [record] } },
    { context: { version: 1, records: Array(51).fill({ ...record, payload: {} }) } },
    { context: { version: 1, records: [{ ...record, version: 2 }] } },
    { context: { version: 1, records: [{ ...record, payload: { q: record.payload.q + "!" } }] } },
  ]) assert.equal((await h.call("dispatch", { ...dispatch, ...invalid })).error.code, "invalid");
  assert.equal(h.sent.filter((f) => f.tag === "orchestration.dispatchCommand").length, 1);
  await h.call("close");
  const legacy = harness("legacy");
  assert.equal((await legacy.call("hello", PIN)).result.inlineMessageContext, false);
  assert.equal((await legacy.call("dispatch", dispatch)).ok, false);
  await legacy.call("close");
});

test("context validation counts serialized UTF-8 bytes and skips unmatched brackets", async () => {
  const h = harness();
  await h.call("hello", PIN);
  const send = (q: string, text: string) => h.call("dispatch", {
    threadId, type: "message.dispatch", commandId: crypto.randomUUID(), messageId: crypto.randomUUID(), attachments: [], text,
    context: { version: 1, records: [{ version: 1, contextId: "z1", label: "Paper", kind: "zotero", payload: { q } }] },
  });
  const q = "文".repeat(19996) + "אב";
  assert.equal(Buffer.byteLength(JSON.stringify({ q })), 60000);
  const ref = "[Paper](t3-context://v1/zotero/z1)";
  assert((await send(q, ref)).ok);
  assert.equal((await send(q + "!", ref)).error.code, "invalid");
  assert.equal((await send(q, "[".repeat(119999))).error.code, "invalid");
  assert((await send(q, "[".repeat(119900) + "\n" + ref)).ok);
  await h.call("close");
});

const imageArgs = { threadId, attachmentId: "sent-image", fileName: "figure.png", mimeType: "image/png" };
test("only same-thread render outputs can request an HTML attachment, with server metadata", async () => {
  const h = harness("html");
  await h.call("hello", PIN);
  const row = (id: string, toolName = "t3-code.html_render", sourceThreadId = threadId as string) => ({
    sourceThreadId, item: { type: "dynamic_tool", status: "completed", toolName,
      output: { htmlRender: { attachmentId: threadId + "-" + id + "-html", title: "Test / figure", height: 260 } } },
  });
  h.snapshot.projection.visibleTurnItems.push(row("ok"), row("preview", "t3-code.html_preview"), row("foreign", undefined, "elsewhere"));
  const visual = (id: string) => h.call("visual", { threadId, attachmentId: threadId + "-" + id + "-html", fileName: "evil", mimeType: "image/png" });
  assert.deepEqual((await visual("ok")).result, { mime: "text/html", data: "<p>Chart</p>" });
  for (const id of ["preview", "foreign", "missing"]) assert.equal((await visual(id)).ok, false);
  assert.deepEqual(h.sent.filter(f => f.tag === "assets.createUrl").map(f => f.payload.resource), [
    { _tag: "attachment", attachmentId: threadId + "-ok-html", fileName: "Test   figure.html", mimeType: "text/html", disposition: "inline" },
  ]);
  assert(!JSON.stringify(h.lines).includes("private-token"));
  await h.call("close");
});

test("temporary PNG previews are limited to the user's own files embedded in this chat", async () => {
  for (const failure of ["", "symlink", "bad-local", "large-local", "other-owner", "hardlink"]) {
    const h = harness(failure);
    await h.call("hello", PIN);
    const pngs = ["/private/tmp/chat-png-test-1230.png", "/tmp/plot.png"];
    const blocked = ["/private/tmp/plot.svg", "/tmp/.secret/plot.png", "/private/tmp-other/plot.png"];
    h.snapshot.projection.visibleTurnItems.push({ sourceThreadId: threadId, item: {
      type: "assistant_message", text: [...pngs, ...blocked].map(p => `![test](${p})`).join("\n"),
    } });
    for (const path of [...pngs, ...blocked, "/tmp/unreferenced.png"])
      assert.equal((await h.call("visual", { threadId, path })).ok, !failure && T3_PROFILE === "main" && pngs.includes(path), path);
    await h.call("close");
  }
});
test("project and Codex pictures must be embedded by the assistant and contain real image bytes", async () => {
  const path = PIN.workspaceRoot + "/figure 1.png";
  const generated = PIN.home + "/.codex-t3/generated_images/session/plot.png";
  const blocked = ["/private/other.png", PIN.workspaceRoot + "-other/file.png", PIN.workspaceRoot + "/.hidden/file.png",
    PIN.workspaceRoot + "/../outside.png", PIN.workspaceRoot + "/file.txt", PIN.home + "/.codex-t3/private.png"];
  for (const failure of ["", "symlink", "bad-local", "large-local"]) {
    const h = harness(failure);
    await h.call("hello", PIN);
    const pic = (path: string) => h.call("visual", { threadId, path });
    const userPath = PIN.workspaceRoot + "/user.png";
    h.snapshot.projection.visibleTurnItems.push(
      { sourceThreadId: threadId, item: { type: "user_message", text: `![alt](${userPath})` } },
      { sourceThreadId: threadId, item: { type: "assistant_message", text: [path, generated, ...blocked].map(p => `![](<${p}>)`).join("\n") } },
    );
    if (failure) assert.equal((await pic(path)).ok, false);
    else {
      assert.deepEqual((await pic(path)).result, { mime: "image/png", data: "iVBORw0KGgo=" });
      assert.equal((await pic(generated)).ok, T3_PROFILE === "main");
      for (const p of [...blocked, userPath, PIN.workspaceRoot + "/unused.png"]) assert.equal((await pic(p)).ok, false, p);
    }
    assert(!h.sent.some(f => f.tag === "assets.createUrl"));
    await h.call("close");
  }
});
test("live message and turn-item attachments are available without another snapshot, scoped to their source", async () => {
  const h = harness();
  await h.call("hello", PIN);
  await h.call("subscribe", { threadId, afterSequence: 4 });
  const record = (id: string) => ({ attachments: [{ ...h.attachment, id }] });
  const events = [
    { type: "thread.message-sent", payload: { message: record("sent") } },
    { type: "thread.message-sent", payload: record("direct") },
    { type: "message.updated", payload: record("updated") },
    { type: "turn-item.created", payload: record("item") },
    { type: "turn-item.updated", payload: { sourceThreadId: threadId, item: record("row") } },
    { type: "turn-item.updated", payload: { sourceThreadId: "other", item: record("foreign") } },
    { type: "turn-item.updated", sourceThreadId: "other", payload: record("foreign-event") },
    { type: "thread.message-sent", payload: { message: { threadId: "other", ...record("other-message") } } },
    { type: "run.updated", payload: record("unrelated") },
  ];
  h.sockets[0]!.push({
    _tag: "Chunk", requestId: h.sent.at(-1).id,
    values: events.map((e, i) => ({ kind: "event", sequence: 5 + i, event: { threadId, ...e } })),
  });
  await tick();
  h.stdout.emit("drain");
  await tick();
  for (const attachmentId of ["sent", "direct", "updated", "item", "row"])
    assert.equal((await h.call("asset", { ...imageArgs, attachmentId })).ok, true);
  assert.equal(h.snapshotReads(), 1);
  for (const attachmentId of ["foreign", "foreign-event", "other-message", "unrelated"])
    assert.equal((await h.call("asset", { ...imageArgs, attachmentId })).error.code, "missing");
  assert.equal(h.sent.filter((f) => f.tag === "assets.createUrl").length, 5);
  await h.call("close");
});

test("asset refreshes once on a miss and never signs foreign snapshot or history rows", async () => {
  const h = harness();
  await h.call("hello", PIN);
  await h.call("snapshot", { threadId });
  const row = (sourceThreadId: string, id: string) => ({ sourceThreadId, item: { attachments: [{ ...h.attachment, id }] } });
  h.snapshot.projection.visibleTurnItems.push(row(threadId, "late"), row("other", "foreign"));
  assert.equal((await h.call("asset", { ...imageArgs, attachmentId: "late" })).ok, true);
  assert.equal(h.snapshotReads(), 2);
  await h.call("history", { threadId, cursor: "older" });
  for (const attachmentId of ["foreign", "foreign-history", "absent"]) {
    const before = h.snapshotReads();
    assert.equal((await h.call("asset", { ...imageArgs, attachmentId })).error.code, "missing");
    assert.equal(h.snapshotReads(), before + 1);
  }
  assert.equal(h.sent.filter((f) => f.tag === "assets.createUrl").length, 1);
  await h.call("close");
});

test("asset signs only verified thread images, including history, and remints once on 404", async () => {
  const h = harness("expired-asset");
  await h.call("hello", PIN);
  await h.call("snapshot", { threadId });
  for (const invalid of [
    { threadId: crypto.randomUUID() }, { attachmentId: "in-history" }, { mimeType: "image/jpeg" }, { fileName: "other.png" },
  ]) assert.equal((await h.call("asset", { ...imageArgs, ...invalid })).ok, false);
  assert(!h.sent.some((f) => f.tag === "assets.createUrl"));
  const image = { mime: "image/png", data: "cG5n" };
  assert.deepEqual((await h.call("asset", imageArgs)).result, image);
  const minted = h.sent.filter((f) => f.tag === "assets.createUrl");
  assert.equal(minted.length, 2);
  assert.deepEqual(minted[0].payload, { resource: {
    _tag: "attachment", attachmentId: "sent-image", fileName: "figure.png", mimeType: "image/png", disposition: "inline",
  } });
  await h.call("history", { threadId, cursor: "older" });
  assert.deepEqual((await h.call("asset", { ...imageArgs, attachmentId: "in-history" })).result, image);
  assert(!JSON.stringify(h.lines).includes("private-token"));
  await h.call("close");
});

test("asset rejects other projects, off-origin paths, bad MIME and oversized declared or streamed bodies", async () => {
  for (const failure of ["thread", "cross", "traversal", "mime", "length", "size", "missing"]) {
    const h = harness(failure);
    await h.call("hello", PIN);
    const result = await h.call("asset", imageArgs);
    assert.equal(result.ok, false, failure);
    assert.equal(result.error.code,
      failure === "thread" ? "conflict" : failure === "size" ? "too_large" : failure === "missing" ? "missing" : "invalid");
    assert.equal(h.sent.filter((f) => f.tag === "assets.createUrl").length,
      failure === "thread" ? 0 : failure === "missing" ? 2 : 1);
    await h.call("close");
  }
});

test("checkpoint.rollback hardcodes restoreFiles: false and validates idle non-repo checkpoint preconditions", async () => {
  const h = harness();
  await h.call("hello", PIN);
  const p = h.snapshot.projection as any;
  p.runs = [{ id: "R1", ordinal: 1, status: "completed" }];
  p.runtimeRequests = [];
  p.checkpointScopes = [{ id: "S0", repositoryPath: null, kind: "root_run" }];
  p.checkpoints = [{ id: "CP0", scopeId: "S0", ordinalWithinScope: 0, appRunOrdinal: null, status: "missing" }];

  // Even if caller passes restoreFiles: true, outgoing RPC MUST hardcode restoreFiles: false
  const cmdId = crypto.randomUUID();
  const ok = await h.call("dispatch", {
    type: "checkpoint.rollback",
    threadId,
    commandId: cmdId,
    scopeId: "S0",
    checkpointId: "CP0",
    restoreFiles: true,
  });
  assert.equal(ok.ok, true);
  const dispatched = h.sent.filter((f) => f.tag === "orchestration.dispatchCommand").at(-1);
  assert.deepEqual(dispatched.payload, {
    type: "checkpoint.rollback",
    threadId,
    commandId: cmdId,
    scopeId: "S0",
    checkpointId: "CP0",
    restoreFiles: false,
  });

  // Reject stale checkpoint
  p.checkpoints[0].status = "stale";
  assert.equal((await h.call("dispatch", {
    type: "checkpoint.rollback", threadId, commandId: crypto.randomUUID(), scopeId: "S0", checkpointId: "CP0",
  })).error.code, "conflict");
  p.checkpoints[0].status = "missing";

  // Reject tracked-repo scope
  p.checkpointScopes[0].repositoryPath = "/tmp/repo";
  assert.equal((await h.call("dispatch", {
    type: "checkpoint.rollback", threadId, commandId: crypto.randomUUID(), scopeId: "S0", checkpointId: "CP0",
  })).error.code, "conflict");
  p.checkpointScopes[0].repositoryPath = null;

  // Reject active run
  p.runs[0].status = "running";
  assert.equal((await h.call("dispatch", {
    type: "checkpoint.rollback", threadId, commandId: crypto.randomUUID(), scopeId: "S0", checkpointId: "CP0",
  })).error.code, "conflict");
  p.runs[0].status = "completed";

  // Reject pending runtime request
  p.runtimeRequests = [{ id: "REQ1", status: "pending" }];
  assert.equal((await h.call("dispatch", {
    type: "checkpoint.rollback", threadId, commandId: crypto.randomUUID(), scopeId: "S0", checkpointId: "CP0",
  })).error.code, "conflict");
  p.runtimeRequests = [];

  // Reject archived thread
  p.thread.archivedAt = "2026-12-20T00:00:00Z";
  assert.equal((await h.call("dispatch", {
    type: "checkpoint.rollback", threadId, commandId: crypto.randomUUID(), scopeId: "S0", checkpointId: "CP0",
  })).error.code, "conflict");
  await h.call("close");
});

test("no connection or timer before hello, and no reconfiguration afterwards", async () => {
  const h = harness();
  assert.equal((await h.call("config")).error.code, "offline");
  assert.equal(h.intervals(), 0);
  assert.equal(h.sockets.length, 0);
  assert.equal(h.cli.length, 0);
  if (T3_PROFILE === "trial") {
    for (const key of ["profileDir", "dataDir", "t3Bin", "home", "workspaceRoot", "storageDir", "pendingDir", "indexPath"] as const)
      assert.equal((await h.call("hello", { ...PIN, [key]: PIN[key] + "/other" })).ok, false);
    for (const patch of [{ projectId: crypto.randomUUID() }, { environmentId: crypto.randomUUID() },
      { runtimeMode: "auto" }, { port: 23119 }, { profile: "main" }, { notebook: {} }])
      assert.equal((await h.call("hello", { ...PIN, ...patch })).ok, false);
    assert.equal(h.cli.length, 0);
  }
  assert((await h.call("hello", PIN)).ok);
  assert.equal((await h.call("hello", PIN)).error.code, "conflict");
  assert.equal(h.intervals(), 1);
  await h.call("close");
});

test("discovery is one read-only lease, bounded, filtered, revoked on failure and has no timers or sockets", async () => {
  for (const failure of ["", "projects", "origin", "protocol", "large"]) {
    const h = harness(failure, true);
    h.stdin.write((failure === "large" ? "x".repeat(16385) :
      JSON.stringify({ v: 1, op: "discover", home: PIN.home, t3Bin: PIN.t3Bin })) + "\n");
    await tick();
    assert.deepEqual(h.exits, [0]);
    assert.equal(h.lines.length, 1);
    assert(!JSON.stringify(h.lines).includes("withheld"));
    assert.equal(h.intervals() + h.renewals.length + h.timeouts.length + h.sockets.length, 0);
    const success = T3_PROFILE === "main" && !failure;
    assert.equal(h.lines[0].ok, success);
    if (success) assert.deepEqual(h.lines[0].result.projects, [{ id: PIN.projectId, name: "Selected", workspaceRoot: PIN.workspaceRoot }]);
    if (success || (T3_PROFILE === "main" && failure === "projects")) {
      assert.deepEqual(h.cli.map(a => [...a]), [
        ["auth", "session", "issue", "--scope", "orchestration:read", "--ttl", "5m", "--label", "zotero-agent-discovery", "--json"],
        ["auth", "session", "revoke", "probe-1"],
      ]);
    } else assert.equal(h.cli.length, 0);
  }
});
