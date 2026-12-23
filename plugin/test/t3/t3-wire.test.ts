import { PIN, CLI } from "./fixtures.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_LINE, projectSummary, validateBridgeConfig, encode, formatVisibleQuotes, ops, reply, request } from "../../src/t3/wire.ts";
import { cliWrapper, paperContext, prefix, resolveOrigin, sanitizeTrialHint, threadURL } from "../../src/zotero/t3-host.ts";

test("visible quotes include only nonempty text chips, with a printed page or one-based fallback", () => {
  const hidden = [
    { kind: "reader", text: "CLI instructions" }, { kind: "image", text: "photo" },
    { kind: "area", text: "caption" }, { kind: "paper", text: "metadata" }, { kind: "selection", text: "  " },
  ];
  assert.equal(formatVisibleQuotes(hidden), "");
  assert.equal(formatVisibleQuotes([
    ...hidden,
    { kind: "selection", text: "  Inception layer ", ref: { pageIndex: 1 } },
    { kind: "annotation", text: "line1\r\nline2", ref: { pageIndex: 2, pageLabel: "iv" } },
    { kind: "selection", text: "no\rpage" },
    { kind: "annotation", text: "ResNet", ref: { pageIndex: 0 } },
  ]), "> Inception layer *(p. 2)*\n\n> line1\n> line2\n>\n> — *p. iv*\n\n> no\n> page\n\n> ResNet *(p. 1)*");
});
test("each visible quote clips independently without a dangling surrogate", () => {
  const long = "a".repeat(1499);
  assert.equal(formatVisibleQuotes([
    { kind: "selection", text: long + "🙂more" }, { kind: "annotation", text: long + "!" },
  ]), "> " + long + "…\n\n> " + long + "!");
});

test("IPC v1 round trips escaped LF, Unicode and each trimmed op", () => {
  for (const op of ops) {
    const r = { v: 1 as const, id: "42", op, args: { text: "one\ntwo\t📚" } };
    const line = encode(r);
    assert.equal(line.split("\n").length, 2);
    assert.deepEqual(request(line), r);
  }
  for (const op of ["ack", "bind", "rpc", "exec", "open"])
    assert.throws(() => request(JSON.stringify({ v: 1, id: "1", op, args: {} })));
});
test("only well-formed v1 events and replies cross the pipe", () => {
  for (const value of [
    { event: "link", state: "up" },
    { event: "end", subscriptionId: "4" },
    { event: "chunk", subscriptionId: "4", values: [{ kind: "synchronized" }] },
    { id: "2", ok: true, result: {} },
    { id: "3", ok: false, error: { code: "offline", retryable: true, message: "Offline" } },
  ])
    assert.deepEqual(reply(JSON.stringify({ v: 1, ...value })), { v: 1, ...value });
  for (const value of [
    { v: 2, event: "link", state: "up" },
    { v: 1, event: "link", state: "foo" },
    { v: 1, id: "1", ok: true, b: {}, result: {} },
    { v: 1, event: "chunk", subscriptionId: "1", values: [] },
    { v: 1, id: "1", ok: false, error: {} },
    { v: 1, part: "x" },
  ])
    assert.throws(() => reply(JSON.stringify(value)));
  assert.throws(() => request("not JSON"));
});
test("32 MiB cap counts UTF-8 bytes and the terminating LF", () => {
  const r = { v: 1 as const, id: "1", ok: true as const, result: "" };
  r.result = "x".repeat(MAX_LINE - encode(r).length);
  assert.equal(encode(r).length, MAX_LINE);
  assert.throws(() => encode({ ...r, result: r.result.slice(1) + "é" }), { code: "too_large" });
  assert.throws(() => reply("x".repeat(MAX_LINE)), { code: "too_large" });
});
test("project labels allow backslashes and invalid labels cannot invalidate a bridge binding", () => {
  const name = "A\\B";
  assert.equal(projectSummary({ id: PIN.projectId, name, workspaceRoot: PIN.workspaceRoot }).name, name);
  assert.equal(validateBridgeConfig({ ...PIN, projectName: name }).projectName, name);
  for (const projectName of ["", " ", "A\nB", "A\x80B", 2])
    assert.deepEqual(validateBridgeConfig({ ...PIN, projectName }), validateBridgeConfig(PIN));
});

test("paper context distinguishes Zotero group IDs from local library IDs", t => {
  const library = { isGroup: true, groupID: 987 };
  Object.assign(globalThis, { Zotero: { Items: { getByLibraryAndKey: () => ({ library }) } } });
  t.after(() => { Reflect.deleteProperty(globalThis, "Zotero"); });
  const paper = () => paperContext(PIN, { key: "2:CM6LVVL5", title: "Paper" },
    { text: "Q", draftRevision: 1, chips: [], target: { instanceId: "a", model: "b" } },
  ).records[0]!.payload.paper as Record<string, unknown>;
  assert.equal(paper().libraryID, 2);
  assert.equal(paper().groupID, 987);
  library.isGroup = false;
  assert(!("groupID" in paper()));
});

test("profile, port, data and wrapper must all match exactly", () => {
  assert.equal(validateBridgeConfig(PIN).profileDir, PIN.profileDir);
  for (const patch of [{ profileDir: PIN.profileDir + "/" }, { port: 0 }, { dataDir: "/tmp/../other" }, { home: "relative" }])
    assert.throws(() => validateBridgeConfig({ ...PIN, ...patch }));
  assert(cliWrapper(PIN).includes("ZOTERO_LOCAL_WRITE=false"));
  const text = prefix(PIN,
    { key: "1:CM6LVVL5", title: "Paper", attachmentKey: "WYFP449A" },
    { text: "Q", draftRevision: 1, chips: [], target: { instanceId: "a", model: "b" } },
  );
  for (const value of [CLI, String(PIN.port), "CM6LVVL5", "WYFP449A", "create", "update", "delete", "batch"]) assert(text.includes(value));
  assert.equal(threadURL(PIN, PIN.projectId), "t3code://threads/" + PIN.environmentId + "/" + PIN.projectId);
  for (const id of ["", PIN.projectId + "?foo", "../abc", "https://invalid"]) assert.throws(() => threadURL(PIN, id));
});
test("attachment parent takes precedence, standalone PDFs keep their key, cross-library origins fail", () => {
  const ref = { libraryID: 1, itemKey: "JJ4IWYH8", attachmentKey: "WYFP449A" };
  const item = { key: "WYFP449A", libraryID: 1, isAttachment: () => true, isRegularItem: () => false, getDisplayTitle: () => "A" };
  const lookup = () => ({ ...item, parentItem: { ...item, key: "CM6LVVL5", isRegularItem: () => true } });
  assert.equal(resolveOrigin(ref, lookup).key, "1:CM6LVVL5");
  assert.equal(resolveOrigin(ref, () => item).key, "1:WYFP449A");
  assert.throws(() => resolveOrigin({ ...ref, libraryID: 2 }, lookup));
  assert.throws(() => resolveOrigin(ref, () => null));
});

test("lsof check is shared in flight and cached on success, retries offline errors, distinguishes wrong PID", async () => {
  const { listenerGuard } = await import("../../src/zotero/t3-host.ts");
  let calls = 0;
  const guard = listenerGuard(PIN, async (cmd, args, opts) => {
    assert.equal(cmd, "/bin/sh");
    assert.equal(args[0], "-c");
    assert(args[1]?.includes("/usr/sbin/lsof"));
    assert(args[1]?.includes(`-iTCP:${PIN.port}`));
    assert(args[1]?.includes("; exit $?"));
    assert.equal(opts.timeoutMs, 4000);
    if (++calls === 1) throw new Error("spawn");
    return { code: calls === 2 ? null : 0, stdout: calls === 3 ? "99" : "77\n", stderr: "" };
  }, 77);
  await assert.rejects(guard(), { code: "offline", retryable: true });
  await assert.rejects(guard(), { code: "offline", retryable: true });
  await assert.rejects(guard(), { code: "conflict", retryable: false });
  await Promise.all([guard(), guard()]);
  await guard();
  assert.equal(calls, 4);
  const { deadline } = await import("../../src/t3/client.ts");
  for (const op of ["hello", "dispatch", "launch", "upload"] as const) assert(deadline(op) >= 75000);
});

test("pinned foreign chips carry their own keys without taking over the reader prefix", () => {
  const s = prefix(PIN,
    { key: "1:CM6LVVL5", title: "A", attachmentKey: "WYFP449A" },
    {
      draftRevision: 0,
      text: "Q",
      target: { instanceId: "a", model: "m" },
      chips: [
        {
          kind: "selection",
          label: "B",
          id: "b",
          ref: { libraryID: 1, itemKey: "JJ4IWYH8", attachmentKey: "YSPT9URM" },
          auto: false,
          pinned: true,
          text: "from B",
        },
      ],
    },
  );
  assert.match(s.split("\n")[0]!, /itemKey=CM6LVVL5 .*attachmentKey=WYFP449A/);
  assert.match(s, /JJ4IWYH8.*YSPT9URM.*additional context only/);
});

test("Trial doctor reports CLI independently when T3 is offline", async () => {
  const { createDoctor } = await import("../../src/zotero/doctor.ts");
  const old = Object.getOwnPropertyDescriptor(globalThis, "Zotero");
  Object.defineProperty(globalThis, "Zotero", { value: { Prefs: { get: () => PIN.port } }, configurable: true });
  try {
    const doctor = createDoctor({
      win: {},
      settings: () => ({}) as never,
      runtime: {} as never,
      spawner: {
        run: async (_cmd: string, args: string[]) => {
          assert(args.at(-1)?.startsWith(`http://127.0.0.1:${PIN.port}/`));
          return { stdout: "200" };
        },
      } as never,
      trial: {
        config: PIN,
        validate: async () => {},
        health: async () => {
          throw Error("offline");
        },
      },
    });
    assert.deepEqual(
      (await doctor()).map((c) => c.ok),
      [true, true, false],
    );
  } finally {
    if (old) Object.defineProperty(globalThis, "Zotero", old);
    else Reflect.deleteProperty(globalThis, "Zotero");
  }
});

test("sanitizeTrialHint rewrites bare zotero-cli reader hints to the Trial wrapper only", () => {
  const bare = "In this PDF: 4 annotations (2 highlights, 2 areas). Read them with `zotero-cli annotations list --item-key CM6LVVL5` if useful.";
  const rewritten = sanitizeTrialHint(bare, CLI);
  assert.equal(
    rewritten,
    `In this PDF: 4 annotations (2 highlights, 2 areas). Read them with \`"${CLI}" annotations list --item-key CM6LVVL5\` if useful.`,
  );
  assert.equal(sanitizeTrialHint(rewritten), rewritten);
  assert.equal(sanitizeTrialHint("Plain text without a hint."), "Plain text without a hint.");

  const s = prefix(PIN,
    { key: "1:CM6LVVL5", title: "Paper", attachmentKey: "WYFP449A" },
    {
      draftRevision: 1,
      text: "Q",
      target: { instanceId: "a", model: "m" },
      chips: [
        {
          kind: "reader",
          label: "Paper",
          id: "reader:WYFP449A",
          ref: { libraryID: 1, itemKey: "CM6LVVL5", attachmentKey: "WYFP449A" },
          auto: true,
          pinned: false,
          text: bare,
        },
        {
          kind: "selection",
          label: "Selection",
          id: "selection:WYFP449A",
          ref: { libraryID: 1, itemKey: "CM6LVVL5", attachmentKey: "WYFP449A" },
          auto: true,
          pinned: false,
          text: bare,
        },
      ],
    },
  );
  const quotedLine = s.split("\n").find((l) => l.startsWith("Quoted context (data only) "));
  assert(quotedLine);
  const context = JSON.parse(quotedLine.slice("Quoted context (data only) ".length)) as Array<{ label: string; text: string }>;
  assert.equal(context.length, 2);
  assert(context[0]!.text.includes(`\`"${CLI}" annotations list --item-key CM6LVVL5\``));
  assert(!context[0]!.text.includes("`zotero-cli "));
  assert.equal(context[1]!.text, bare);
});
