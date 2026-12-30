import { PIN } from "./fixtures.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { blank, type Paper } from "../../src/t3/papers.ts";
import { confirmed, project, rewindTarget, rowKey, visible, type Projection, type Row, type Snapshot } from "../../src/t3/projection.ts";
import { requestCard, response } from "../../src/t3/requests.ts";
import { handoffs } from "../../src/t3/handoffs.ts";

import { replay } from "../../src/ui/transcript.ts";

const types = [
  "user_message",
  "assistant_message",
  "reasoning",
  "command_execution",
  "file_change",
  "dynamic_tool",
  "file_search",
  "web_search",
  "approval_request",
  "user_input_request",
  "proposed_plan",
  "todo_list",
  "checkpoint",
  "run_interrupt_request",
  "run_interrupt_result",
  "system_notice",
  "error",
  "compaction",
  "handoff",
  "notification",
  "fork",
  "thread_created",
  "subagent",
  "secret_request",
  "link_request",
  "feedback_request",
  "handoff_request",
];
const at = "2026-12-19T08:00:00Z";
function row(type: string, position: number): Row {
  const id = String(position);
  return {
    sourceThreadId: "T",
    sourceItemId: id,
    position,
    item: {
      id,
      type,
      updatedAt: at,
      status: "completed",
      runId: "R",
      text: "text" + id,
      messageId: type.endsWith("_message") ? "M" + id : undefined,
      requestId: type.endsWith("_request") ? "Q" + id : undefined,
      steps: [{ text: "A", status: "running" }],
      url: "sensitive-url",
      fields: "sensitive-fields",
    },
  };
}
function snapshot(rows: Row[]): Snapshot {
  return {
    snapshotSequence: 1,
    historyCursor: null,
    hasMoreHistory: false,
    projection: {
      thread: {
        id: "T",
        projectId: PIN.projectId,
        title: "Thread",
        runtimeMode: "approval-required",
        modelSelection: { instanceId: "codex", model: "A" },
      },
      visibleTurnItems: rows,
      messages: [],
      runs: [{ id: "R", status: "completed", modelSelection: { instanceId: "codex", model: "A" } }],
      runtimeRequests: [],
    },
  };
}
test("all 27 variants and future items are inert, ordered, and replayable with stable source keys", () => {
  assert.equal(types.length, 27);
  const rows = [...types, "future"].map(row);
  const s = snapshot(rows.slice().reverse());
  const before = structuredClone(s);
  const result = project(PIN, s, [], blank());
  assert.equal(result.events.filter((e) => e.t !== "turn_start" && e.t !== "turn_end").length, 24);
  for (const r of rows) assert(result.meta.has(rowKey(PIN, "T", r)));
  for (const e of result.events) if (e.t === "tool") assert.equal(result.meta.get(e.id)?.key, e.id);
  assert(!JSON.stringify(result.events).includes("sensitive"));
  assert(result.events.some((e) => e.t === "notice" && e.message.includes("Unsupported")));
  assert(result.events.some((e) => e.t === "plan" && e.entries[0]?.status === "in_progress"));
  assert.deepEqual(s, before);
  const repeated = project(PIN, snapshot([...rows, ...rows]), [], blank());
  assert.deepEqual(replay(result.events), replay(repeated.events));
  assert.equal(replay(result.events).running, null);
});
test("completed T3 renders and assistant photos survive history replay without promoting previews or other threads", () => {
  const render = row("dynamic_tool", 0);
  const page = { attachmentId: "T-chart-html", title: "Growth", height: 654, heights: [[320, 844], [640, 654]] };
  Object.assign(render.item, { toolName: "t3-code.html_render", output: { htmlRender: page } });
  const answer = row("assistant_message", 1);
  answer.item.attachments = [{ type: "image", id: "photo", name: "Photo" }, { type: "file", id: "doc" }];
  const result = project(PIN, snapshot([answer]), [{items: [render], hasMoreHistory: false, nextCursor: null}], blank());
  assert.deepEqual(result.meta.get(rowKey(PIN, "T", render))?.visuals, [{ attachmentId: page.attachmentId, title: "Growth", height: 844 }]);
  const turn = result.events.find(e => e.t === "text")!;
  assert.deepEqual(result.meta.get(turn.turn)?.visuals, [{ attachmentId: "photo", title: "Photo" }]);
  for (const patch of [{ status: "running" }, { toolName: "t3-code.html_preview" }, { toolName: "other" },
    { outputIndicatesFailure: true }, { output: { htmlRender: { ...page, attachmentId: "different-thread-html" } } }]) {
    const r = { ...render, item: { ...render.item, ...patch } };
    assert.equal(project(PIN, snapshot([r]), [], blank()).meta.get(rowKey(PIN, "T", r))?.visuals, undefined);
  }
});
test("history positions restart, overlapping live records win, distinct messages with equal text survive", () => {
  const first = row("user_message", 0),
    answer = row("assistant_message", 1);
  const next = row("user_message", 2);
  next.item.text = first.item.text;
  const s = snapshot([next, answer]);
  const page = { items: [first, { ...answer, item: { ...answer.item, text: "old" } }], hasMoreHistory: false, nextCursor: null };
  const pages = [page, page];
  assert.equal(visible(s, pages, PIN).size, 3);
  assert.deepEqual(
    replay(project(PIN, s, pages, blank()).events),
    replay(project(PIN, snapshot([first, answer, next]), [], blank()).events),
  );
  assert(confirmed(s, pages, "M0"));
  assert.notEqual(rowKey(PIN, "T", first), rowKey(PIN, "T", { ...first, sourceThreadId: "T2" }));
});
test("optimistic user replaced once by ID, journal defines origin, untouched history stays elsewhere", () => {
  const paper: Paper = {
    ...blank(),
    pending: {
      kind: "send",
      commandId: "C",
      threadId: "T",
      messageId: "M0",
      at,
      stage: "uncertain",
      chips: [],
      draftRevision: 0,
      prefixLength: 4,
      payload: { text: "text0" },
    },
  };
  const pending = project(PIN, snapshot([]), [], paper, true);
  assert.equal(pending.meta.get("M0")?.pending, "sending");
  assert.equal(project(PIN, null, [], paper).meta.get("M0")?.pending, "uncertain");
  const s = snapshot([row("user_message", 0), row("assistant_message", 1), row("user_message", 2)]);
  const done = project(PIN, s, [], paper);
  assert.deepEqual(done.events[0], pending.events[0]);
  assert.equal(done.meta.get("M0")?.pending, undefined);
  assert.equal(done.meta.get("M0")?.origin, "zotero");
  assert.equal(done.meta.get("M2")?.origin, "elsewhere");
  assert.equal(done.events.filter((e) => e.t === "user").length, 2);
  assert.deepEqual(done, project(PIN, s, [], { ...paper, pending: null, sent: { M0: { chips: [], prefixLength: 4 } } }));
});
test("a waiting run blocks before visible text, pending approval wins, closed and rolled back runs stop", () => {
  const s = snapshot([]);
  const run = s.projection.runs[0]!;
  run.status = "waiting";
  assert.equal(project(PIN, s, [], blank()).sync, "working");
  s.projection.runtimeRequests.push({ id: "Q", status: "pending" });
  assert.equal(project(PIN, s, [], blank()).sync, "approval");
  s.projection.visibleTurnItems.push(row("assistant_message", 1));
  assert(replay(project(PIN, s, [], blank()).events).running);
  run.status = "interrupted";
  assert.equal(replay(project(PIN, s, [], blank()).events).running, null);
  run.status = "rolled_back";
  assert.equal(project(PIN, s, [], blank()).events.length, 0);
});

test("a command, reply and checkpoint in one run share a bubble, separate answers keep separate IDs", () => {
  const s = snapshot([row("user_message", 0), row("command_execution", 1), row("assistant_message", 2), row("checkpoint", 3)]);
  const state = project(PIN, s, [], blank());
  const messages = replay(state.events).messages;
  assert.equal(messages.length, 2);
  const reply = messages[1]!;
  assert(reply.role === "assistant");
  assert.deepEqual(
    reply.blocks.map((b) => b.type),
    ["tool", "text"],
  );
  assert.equal(state.meta.get(reply.id)?.messageId, "M2");
  s.projection.visibleTurnItems.push(row("assistant_message", 4));
  assert.equal(replay(project(PIN, s, [], blank()).events).messages.length, 3);
});

test("message, turn-item and plan deltas use UTF-16 offsets and validate mirrors atomically", async () => {
  const { appendDelta } = await import("../../src/t3/projection.ts");
  const message = row("assistant_message", 1),
    reasoning = row("reasoning", 2),
    plan = row("proposed_plan", 3);
  for (const r of [message, reasoning, plan]) Object.assign(r.item, { status: "running", streaming: true, text: "🙂" });
  Object.assign(plan.item, { planId: "P", markdown: "🙂" });
  const s = snapshot([message, reasoning, plan]);
  s.projection.turnItems = [message.item, reasoning.item, plan.item];
  s.projection.plans = [{ id: "P", kind: "proposed_plan", status: "draft", markdown: "🙂" }];
  s.projection.messages = [{ id: "M1", role: "assistant", text: "🙂", streaming: true }];
  const d = { target: "message" as const, id: "M1", mirrorItemId: "1", sequence: 2, offset: 2, chunk: "x", occurredAt: at };
  for (const invalid of [{ offset: 1 }, { offset: 4 }, { mirrorItemId: "2" }, { id: "missing" }, { mirrorItemId: "missing" }])
    assert.equal(appendDelta(s, { ...d, ...invalid }), null);
  assert.equal(s.projection.messages[0]!.text, "🙂");
  const first = appendDelta(s, { ...d, done: true })!;
  assert.equal(first.projection.messages[0]!.streaming, false);
  assert.equal(first.projection.visibleTurnItems[0]!.item.text, "🙂x");
  assert.equal(appendDelta(first, d), first);
  assert.equal(appendDelta(first, { ...d, offset: 3, sequence: 3 }), null);
  const second = appendDelta(first, { ...d, target: "turn-item", id: "2", mirrorItemId: undefined, sequence: 3 })!;
  const third = appendDelta(second, { ...d, target: "plan", id: "P", mirrorItemId: "3", sequence: 4 })!;
  assert.equal(third.projection.plans![0]!.markdown, "🙂x");
  const fresh = structuredClone(s);
  for (const r of fresh.projection.visibleTurnItems)
    r.item[r === fresh.projection.visibleTurnItems[2] ? "markdown" : "text"] = "🙂x";
  const a = project(PIN, third, [], blank()),
    b = project(PIN, fresh, [], blank());
  assert.deepEqual([...a.meta.keys()], [...b.meta.keys()]);
  assert.deepEqual(replay(a.events), replay(b.events));
});

test("attribution follows the historical attempt, provider report outranks request and unknown stays unknown", () => {
  const a = row("assistant_message", 1),
    b = row("assistant_message", 2),
    c = row("assistant_message", 3);
  a.item.providerTurnId = "turn";
  c.item.runId = "gap";
  const s = snapshot([a, b, c]);
  s.projection.providerTurns = [{ id: "turn", model: "actual", runAttemptId: "attempt" }];
  s.projection.attempts = [{ id: "attempt", runId: "R", driver: "historical", providerInstanceId: "other" }];
  s.projection.runs[0]!.modelSelection = {
    instanceId: "old",
    model: "requested",
    options: [{ id: "thought_level", value: "high" }],
  };
  const { meta } = project(PIN, s, [], blank());
  assert.deepEqual(meta.get(rowKey(PIN, "T", a))!.attribution, {
    basis: "reported",
    driver: "historical",
    instanceId: "other",
    model: "actual",
    effort: "high",
  });
  assert.equal(meta.get(rowKey(PIN, "T", b))!.attribution?.basis, "requested");
  assert.equal(meta.get(rowKey(PIN, "T", c))!.attribution?.basis, "unknown");
});

test("same-slot claim must match name, type, size and MIME even when final ID differs", async () => {
  const { claims } = await import("../../src/t3/projection.ts");
  const r = row("user_message", 1);
  const a = { name: "crop.png", type: "image", id: "pending", sizeBytes: 40, mimeType: "image/png" };
  const q = {
    threadId: "T",
    messageId: "M1",
    kind: "send",
    payload: { attachments: [a] },
  } as unknown as import("../../src/t3/papers.ts").Pending;
  r.item.attachments = [{ ...a, id: "final", relativeUrl: "/api/assets/expired" }];
  assert.deepEqual(claims(snapshot([r]), [], q), [{ ...a, id: "final" }]);
  for (const wrong of [{ sizeBytes: 4 }, { name: "bad" }, { type: "file" }, { mimeType: "image/jpeg" }]) {
    r.item.attachments = [{ ...a, ...wrong }];
    assert.equal(claims(snapshot([r]), [], q), null);
  }
});

test("annotation writes allow one-time approval only, including flags, argv and shell continuations", () => {
  const r = row("approval_request", 1);
  const p = snapshot([r]).projection;
  p.runtimeRequests.push({ id: "Q1", status: "pending", responseCapability: { type: "live" } });
  r.item.options = ["accept", "acceptForSession", "acceptAlways", "decline", "cancel"].map((decision) => ({
    decision,
    label: decision,
  }));
  for (const input of [
    "zotero-cli annotations --item-key X create",
    { command: "zotero-cli", args: ["annotations", "update"] },
    "zotero-cli \\\nannotations \\\r\n update",
    ["/Trial/zotero-cli", "annotations", "--item-key", "X", "delete"],
    { command: "zotero-cli annotations \\\nbatch" },
  ]) {
    r.item.input = input;
    const card = requestCard(p, r, "k");
    assert(card?.kind === "approval" && card.directWrite && card.actionable);
    assert.deepEqual(
      card.options.map((o) => o.decision),
      ["accept", "decline", "cancel"],
    );
    assert.throws(() => response(card, { decision: "acceptForSession" }), { code: "invalid" });
    assert.throws(() => response(card, { decision: "acceptAlways" }), { code: "unsupported" });
  }
  for (const separator of [";", "|", "&&", "\n"]) {
    r.item.input = "zotero-cli annotations list" + separator + " echo create";
    const card = requestCard(p, r, "k");
    assert(card?.kind === "approval" && !card.directWrite);
    assert.deepEqual(
      card.options.map((o) => o.decision),
      ["accept", "acceptForSession", "decline", "cancel"],
    );
  }
  delete r.item.options;
  r.item.command = ["zotero-cli", "annotations", "create"];
  const defaults = requestCard(p, r, "k");
  assert(defaults?.kind === "approval" && defaults.directWrite);
  assert.deepEqual(
    defaults.options.map((o) => o.decision),
    ["decline", "cancel", "accept"],
  );
});

test("pending requests outside the bounded window direct the reader to T3", () => {
  const s = snapshot([]);
  const items = [row("approval_request", 1), row("user_input_request", 2)];
  for (const r of items)
    s.projection.runtimeRequests.push({ id: r.item.requestId!, status: "pending", responseCapability: { type: "live" } });
  const result = project(PIN, s, [{ items, nextCursor: null, hasMoreHistory: false }], blank());
  assert.equal(result.requests.length, 2);
  for (const card of result.requests) {
    assert.equal(card.status, "pending");
    assert.equal(card.actionable, false);
    assert.match(card.notActionableReason!, /outside recent history.*Open in T3/);
  }
});

test("failed, superseded and native handoffs drop prior omission banners without losing unrelated history", () => {
  const paper = blank();
  const saved = { dismissed: false, omitted: [], targetRunId: "R" };
  paper.handoffs = { H: saved, other: saved };
  for (const status of ["failed", "superseded", "resolved_native"]) {
    const s = snapshot([]);
    s.projection.contextHandoffs = [
      { id: "H", targetRunId: "R", transferId: "transfer", status: status === "resolved_native" ? "ready" : status },
    ];
    s.projection.contextTransfers = [{ id: "transfer", status }];
    assert.deepEqual(handoffs(s, [], paper), { other: saved });
    assert.equal(paper.handoffs.H, saved);
  }
});

test("only completed local-thread assistant rows propose, with stable origin and links on every alias", () => {
  const origin = { key: "1:CM6LVVL5" as const, title: "Attention", attachmentKey: "WYFP449A" };
  const text =
    "zotero://open-pdf/library/items/WYFP449A?page=4&annotation=SPUBCW9A\n```za-marks\n" +
    JSON.stringify({ v: 1, attachmentKey: "WYFP449A", marks: [{ page: 5, kind: "note", at: [0, 1] }] }) +
    "\n```";
  const rows = [row("user_message", 1), row("assistant_message", 2), row("assistant_message", 3), row("assistant_message", 4)];
  for (const r of rows) {
    r.item.text = text;
    r.item.runId = "R" + r.position;
  }
  rows[2]!.item.streaming = true;
  rows[3]!.sourceThreadId = "other";
  const paper: Paper = {
    ...blank(),
    threadId: "T",
    anchors: [
      {
        id: "a",
        kind: "area",
        label: "Figure",
        state: "linked",
        rowKeys: [],
        ref: { libraryID: 1, attachmentKey: "WYFP449A", annotationKey: "SPUBCW9A" },
      },
    ],
  };
  const s = snapshot(rows);
  const view = project(PIN, s, [], paper, false, origin);
  assert.equal(view.marks.length, 1);
  assert.equal(view.marks[0]!.anchorId, "a");
  const key = rowKey(PIN, "T", rows[1]!);
  assert.equal(view.marks[0]!.batchId, key);
  const ev = view.events.find((e) => e.t === "text");
  assert(ev?.t === "text");
  assert.deepEqual(view.meta.get(ev.turn)?.proposalIds, [view.marks[0]!.id]);
  assert.equal(view.meta.get(ev.turn)?.origin, "elsewhere");
  assert.deepEqual(view.meta.get(key)?.anchorIds, ["a"]);
  assert.deepEqual(project(PIN, s, [], { ...paper, anchors: view.anchors }, false, origin).anchors, view.anchors);
  assert.deepEqual(
    project(PIN, s, [], paper, false, { ...origin, key: "2:CM6LVVL5", libraryPath: "groups/500" }).meta.get(key)?.anchorIds,
    [],
  );
});

test("an explicit reference pairs earlier answers, ambiguous corrections stay unpaired and cross-group links are ignored", () => {
  const origin = { key: "2:CM6LVVL5" as const, title: "Group", attachmentKey: "WYFP449A", libraryPath: "groups/42" };
  const rows = [1, 2, 3, 4].map((n) => row("assistant_message", n));
  const url = "zotero://open-pdf/groups/42/items/WYFP449A?annotation=SPUBCW9A";
  rows.forEach((r, i) => {
    r.item.runId = "R" + i;
    r.item.text = url;
  });
  rows[1]!.item.text = "Correction: M1. " + url;
  rows[2]!.item.text = "Correction: unclear. " + url;
  rows[3]!.item.text = url.replace("42", "44");
  const p: Paper = {
    ...blank(),
    threadId: "T",
    anchors: [
      {
        id: "A",
        kind: "area",
        label: "Figure",
        rowKeys: [],
        state: "linked",
        ref: { libraryID: 2, attachmentKey: "WYFP449A", annotationKey: "SPUBCW9A" },
      },
    ],
  };
  const v = project(PIN, snapshot(rows), [], p, false, origin);
  const [first, revision] = rows.map((r) => rowKey(PIN, "T", r));
  assert.deepEqual(v.corrections, [{ by: "reference", originalKey: first, revisionKey: revision, anchorId: "A" }]);
  assert.deepEqual(
    v.anchors[0]?.rowKeys,
    rows.slice(0, 3).map((r) => rowKey(PIN, "T", r)),
  );
  assert.equal(v.meta.get(revision!)?.revises, first);
  assert.deepEqual(v.meta.get(first!)?.revisedBy, [revision]);
});

test("only assistant correction headings pair, with no guessing for partial history or unresolved references", () => {
  const origin = { key: "1:CM6LVVL5" as const, title: "Paper", attachmentKey: "WYFP449A" };
  const rows = [row("assistant_message", 1), row("user_message", 2), row("assistant_message", 3)];
  rows[0]!.item.runId = "first";
  rows[1]!.item.text = "Correction: M1";
  const paper: Paper = {
    ...blank(),
    threadId: "T",
    anchors: [
      {
        id: "A",
        kind: "area",
        label: "Figure",
        state: "linked",
        rowKeys: rows.map((r) => rowKey(PIN, "T", r)),
        ref: { libraryID: 1, attachmentKey: origin.attachmentKey },
      },
    ],
  };
  const s = snapshot(rows);
  for (const text of [
    "Correct, and then a linear projection follows.",
    "Corrects M1",
    "Revise M1",
    "Correction to M1",
    "Yes.",
    "Revision: M99",
    "Correction: message unknown",
    "Correction: " + rowKey(PIN, "other", rows[0]!),
    "Correction: turn-item:unloaded",
    "Correction: " + rowKey(PIN, "T", row("assistant_message", 999)),
    "Revised answer: " + crypto.randomUUID(),
  ]) {
    rows[2]!.item.text = text;
    assert.deepEqual(project(PIN, s, [], paper, false, origin).corrections, [], text);
  }
  for (const text of ["  **Correction:** M1", "Revision — updated", "Revised answer: updated"]) {
    rows[2]!.item.text = text;
    const paged = { ...s, hasMoreHistory: true, historyCursor: "more" };
    assert.deepEqual(project(PIN, paged, [], paper, false, origin).corrections, []);
    const complete = project(PIN, paged, [{ items: [], hasMoreHistory: false, nextCursor: null }], paper, false, origin);
    assert.equal(complete.corrections[0]?.by, "reference");
  }
});

test("interrupted run suppresses duplicate notices/checkpoints and keeps one notice when no assistant row exists", () => {
  const s = snapshot([
    row("user_message", 0),
    row("run_interrupt_request", 1),
    row("assistant_message", 2),
    row("run_interrupt_result", 3),
    row("checkpoint", 4),
  ]);
  s.projection.runs[0]!.status = "interrupted";
  const proj = project(PIN, s, [], blank());
  const tr = replay(proj.events);
  assert.equal(tr.messages.length, 2);
  assert.equal(tr.messages[1]!.role, "assistant");
  assert.equal(tr.messages[1]!.stop, "cancelled");
  assert.equal(proj.events.filter((e) => e.t === "notice").length, 0);

  const noAsst = snapshot([
    row("user_message", 0),
    row("run_interrupt_request", 1),
    row("run_interrupt_result", 2),
    row("checkpoint", 3),
  ]);
  noAsst.projection.runs[0]!.status = "interrupted";
  const noAsstProj = project(PIN, noAsst, [], blank());
  assert.equal(noAsstProj.events.filter((e) => e.t === "notice").length, 1);
  assert.equal(noAsstProj.events.find((e) => e.t === "notice")?.t, "notice");
});

test("assistant replies inherit zotero origin from their run while user_message origin stays strictly local", () => {
  const uZ = row("user_message", 0);
  const aZ = row("assistant_message", 1);
  uZ.item.runId = "RZ";
  aZ.item.runId = "RZ";
  const uT = row("user_message", 2);
  const aT = row("assistant_message", 3);
  uT.item.runId = "RT";
  aT.item.runId = "RT";
  const uForeignSameRun = row("user_message", 4);
  uForeignSameRun.item.runId = "RZ";
  const s = snapshot([uZ, aZ, uT, aT, uForeignSameRun]);
  s.projection.runs = [
    { id: "RZ", status: "completed", userMessageId: "M0" },
    { id: "RT", status: "completed", userMessageId: "M2" },
  ];
  const paper: Paper = {
    ...blank(),
    sent: { M0: { chips: [], prefixLength: 0, runId: "RZ" } },
  };
  const { meta } = project(PIN, s, [], paper);
  assert.equal(meta.get(rowKey(PIN, "T", uZ))?.origin, "zotero");
  assert.equal(meta.get(rowKey(PIN, "T", aZ))?.origin, "zotero");
  assert.equal(meta.get(rowKey(PIN, "T", uT))?.origin, "elsewhere");
  assert.equal(meta.get(rowKey(PIN, "T", aT))?.origin, "elsewhere");
  assert.equal(meta.get(rowKey(PIN, "T", uForeignSameRun))?.origin, "elsewhere");
});

test("local optimistic and confirmed rows slice exactly their prefix, older native sends only drop the link", () => {
  const link = "[Paper](t3-context://v1/zotero/z1)\n\n";
  const prefix = link + "> Inception layer *(p. 2)*\n\n";
  const question = link + "> my own quote\n\nWhy?";
  const chips = [{ id: "q", kind: "selection" as const, label: "Quote", ref: { libraryID: 1 }, text: "Inception layer" }];
  const p = blank();
  p.pending = {
    kind: "launch", commandId: "C", threadId: "T", messageId: "M0", at, stage: "uncertain", draftRevision: 0,
    chips, prefixLength: prefix.length, payload: { initialMessage: { text: prefix + question } },
  };
  const expected = { t: "user", id: "M0", text: question, chips };
  assert.deepEqual(project(PIN, null, [], p).events[0], expected);
  const current = row("user_message", 0), older = row("user_message", 1);
  current.item.text = prefix + question;
  older.item.text = link + "Older?";
  p.sent.M0 = p.pending;
  p.pending = null;
  p.sent.M1 = { chips, prefixLength: 0 };
  assert.deepEqual(project(PIN, snapshot([current, older]), [], p).events, [expected, { ...expected, id: "M1", text: "Older?" }]);
});

test("native context strips with no local send and joins paged attachments, local image slots and legacy prefixes", () => {
  const local = row("user_message", 2), remote = row("user_message", 1), old = row("user_message", 3);
  const ref = "[Paper](t3-context://v1/zotero/z1)\n\n";
  local.item.text = ref + "local";
  remote.item.text = ref + "remote";
  remote.item.attachments = [];
  old.item.text = "legacy:old";
  const file = { id: "a", name: "Fig.png", type: "image" as const, mimeType: "image/png", sizeBytes: 10 };
  const paper = blank();
  const context = { version: 1, records: [{ payload: { page: 4 } }] };
  paper.sent.M2 = {
    contextJson: '{"local":true}', prefixLength: 0, attachments: [file], imageSlots: [1],
    chips: [
      { id: "q", kind: "selection", label: "Quote", ref: { libraryID: 1 } },
      { id: "c", kind: "area", label: "Area", ref: { libraryID: 1 } },
    ],
  };
  local.item.context = context;
  paper.sent.M3 = { prefixLength: 7, chips: [] };
  const s = snapshot([local, old]);
  const v = project(PIN, s, [{
    items: [remote], nextCursor: null, hasMoreHistory: false,
    messages: [{ role: "user", text: remote.item.text, id: "M1", context, attachments: [{ ...file, id: "b" }] }],
  }], paper);
  const users = v.events.filter((e) => e.t === "user");
  assert.deepEqual(users.map((e) => e.text), ["remote", "local", "old"]);
  assert.deepEqual(users.flatMap((e) => e.chips.map((c) => [c.attachmentId, c.slot])), [["b", 0], [undefined, undefined], ["a", 0]]);
  for (const id of ["M1", "M2"]) assert.deepEqual(JSON.parse(v.meta.get(id)!.sentContext!), context);
  delete local.item.context;
  assert.deepEqual(JSON.parse(project(PIN, s, [], paper).meta.get("M2")!.sentContext!), { local: true });
  local.item.context = { version: 1, records: [] };
  s.projection.messages.push({ role: "user", id: "M2", text: "local", context });
  assert.deepEqual(JSON.parse(project(PIN, s, [], paper).meta.get("M2")!.sentContext!), context);
  delete paper.sent.M2.contextJson;
  assert.deepEqual(JSON.parse(project(PIN, s, [], paper).meta.get("M2")!.sentContext!), context);
  s.projection.messages[0]!.context = { version: 1, records: [] };
  const history = { items: [], nextCursor: null, hasMoreHistory: false,
    messages: [{ role: "user", id: "M2", text: "local", context }] };
  assert.deepEqual(JSON.parse(project(PIN, s, [history], paper).meta.get("M2")!.sentContext!), context);
  assert.equal(project(PIN, s, [], paper).meta.get("M2")!.sentContext, undefined);
});

test("only Codex workspace preparation disappears and a handoff produces one divider without a notice", () => {
  const prep = row("command_execution", 1), cmd = row("command_execution", 2), answer = row("assistant_message", 3);
  prep.sourceItemId = "turn-item:provider:codex:native-item:workspace-preparation%3Arun%3Athread%3AT%3Aordinal%3A1";
  for (const r of [prep, cmd]) Object.assign(r.item, { title: "Workspace ready", input: "Preparing workspace" });
  const divider = row("handoff", 0);
  divider.item.contextHandoffId = "H";
  const v = project(PIN, snapshot([divider, prep, cmd, answer, row("assistant_message", 4)]), [], blank());
  assert.equal(v.meta.get(rowKey(PIN, "T", divider))?.handoffId, "H");
  assert(!v.events.some((e) => e.t === "notice"));
  assert.deepEqual(v.events.filter((e) => e.t === "tool").map((e) => e.id), [rowKey(PIN, "T", cmd)]);
  assert.deepEqual(v.events.filter((e) => e.t === "turn_start").map((e) => v.meta.get(e.turn)?.handoffId), ["H", undefined]);
});

test("streamed proposal JSON stays off the feed and the raw complete answer still produces proposals", () => {
  const answer = row("assistant_message", 1);
  const o = { key: "1:CM6LVVL5" as const, attachmentKey: "WYFP449A", title: "Attention" };
  answer.item.text = 'Answer\n<details><summary>Suggested PDF marks</summary>\n```za-marks\n{"v":1,';
  answer.item.streaming = true;
  const s = snapshot([answer]);
  const check = (streaming: boolean) => {
    const v = project(PIN, s, [], blank(), false, o);
    const text = v.events.find((e) => e.t === "text")!;
    assert.equal(text.delta, "Answer");
    assert.equal(!!v.meta.get(text.turn)?.marksPendingStream, streaming);
    assert.equal(v.marks.length, streaming ? 0 : 1);
  };
  check(true);
  answer.item.text += '"attachmentKey":"WYFP449A","marks":[{"page":1,"kind":"note","at":[0,1]}]}\n```\n</details>';
  answer.item.streaming = false;
  check(false);
});

test("a rejected complete marks block leaves a hint and preserves the original answer", () => {
  const o = { key: "1:CM6LVVL5" as const, attachmentKey: "WYFP449A", title: "Attention" };
  for (const body of ["{", '{"v":1,"attachmentKey":"WYFP449A","marks":[{"page":0}]}']) {
    const answer = row("assistant_message", 1);
    const raw = "Answer\n<details open>\n```za-marks\n" + body + "\n```\n</details>";
    answer.item.text = raw;
    const s = snapshot([answer]);
    const view = project(PIN, s, [], blank(), false, o);
    assert.deepEqual(view.marks, []);
    assert.equal(view.events.find((e) => e.t === "text")!.delta, "Answer\n\nNo valid PDF marks were found in this reply.");
    assert.equal(answer.item.text, raw);
    answer.item.streaming = true;
    assert.equal(project(PIN, s, [], blank(), false, o).events.find((e) => e.t === "text")!.delta, "Answer");
  }
});

function rewindFixture(): Projection {
  return {
    thread: {
      id: "T",
      projectId: PIN.projectId,
      title: "Paper",
      runtimeMode: "approval-required",
      modelSelection: { instanceId: "codex_1", model: "gpt" },
      activeProviderThreadId: "PT1",
    },
    visibleTurnItems: [
      { sourceThreadId: "T", sourceItemId: "u1", position: 0, item: { id: "u1", type: "user_message", messageId: "M1", runId: "R1", text: "First", status: "completed", updatedAt: at } },
      { sourceThreadId: "T", sourceItemId: "a1", position: 1, item: { id: "a1", type: "assistant_message", messageId: "A1", runId: "R1", text: "One", status: "completed", updatedAt: at } },
      { sourceThreadId: "T", sourceItemId: "u2", position: 2, item: { id: "u2", type: "user_message", messageId: "M2", runId: "R2", text: "Second", status: "completed", updatedAt: at } },
      { sourceThreadId: "T", sourceItemId: "a2", position: 3, item: { id: "a2", type: "assistant_message", messageId: "A2", runId: "R2", text: "Two", status: "completed", updatedAt: at } },
    ],
    messages: [],
    runs: [
      { id: "R1", ordinal: 1, status: "completed", userMessageId: "M1", activeAttemptId: "ATT1" },
      { id: "R2", ordinal: 2, status: "completed", userMessageId: "M2", activeAttemptId: "ATT2" },
    ],
    runtimeRequests: [],
    providerThreads: [{ id: "PT1", driver: "codex", providerInstanceId: "codex_1", providerSessionId: "sess-1" }],
    attempts: [
      { id: "ATT1", runId: "R1", providerThreadId: "PT1", providerTurnId: "TURN1" },
      { id: "ATT2", runId: "R2", providerThreadId: "PT1", providerTurnId: "TURN2" },
    ],
    providerTurns: [
      { id: "TURN1", runAttemptId: "ATT1", providerThreadId: "PT1", model: "gpt" },
      { id: "TURN2", runAttemptId: "ATT2", providerThreadId: "PT1", model: "gpt" },
    ],
    checkpointScopes: [{ id: "S0", repositoryPath: null, kind: "root_run" }],
    checkpoints: [
      { id: "CP0", scopeId: "S0", ordinalWithinScope: 0, appRunOrdinal: null, status: "missing" },
      { id: "CP1", scopeId: "S0", ordinalWithinScope: 1, appRunOrdinal: 1, status: "missing" },
      { id: "CP2", scopeId: "S0", ordinalWithinScope: 2, appRunOrdinal: 2, status: "missing" },
    ],
  };
}

test("rewindTarget enforces T3 rollback preconditions across non-git checkpoints, switches, and conversationOnly", () => {
  const p = rewindFixture();
  assert.deepEqual(rewindTarget(p, "M1"), { runId: "R1", scopeId: "S0", checkpointId: "CP0", targetOrdinal: 0, laterTurns: 1 });
  assert.deepEqual(rewindTarget(p, "M2"), { runId: "R2", scopeId: "S0", checkpointId: "CP1", targetOrdinal: 1, laterTurns: 0 });

  // Provider switch: rewinding to ordinal 0 (whole thread) stays eligible when activeProviderThread matches modelSelection
  const switched = rewindFixture();
  switched.providerThreads!.push({ id: "PT2", driver: "claudeAgent", providerInstanceId: "claude_1", providerSessionId: "sess-2" });
  switched.thread.activeProviderThreadId = "PT2";
  switched.thread.modelSelection = { instanceId: "claude_1", model: "sonnet" };
  assert.deepEqual(rewindTarget(switched, "M1"), { runId: "R1", scopeId: "S0", checkpointId: "CP0", targetOrdinal: 0, laterTurns: 1 });
  assert.equal(rewindTarget(switched, "M2"), null);

  // Rejections
  const working = rewindFixture();
  working.runs[1]!.status = "running";
  assert.equal(rewindTarget(working, "M1"), null);

  const pendingReq = rewindFixture();
  pendingReq.runtimeRequests.push({ id: "REQ1", status: "pending" });
  assert.equal(rewindTarget(pendingReq, "M2"), null);

  const archived = rewindFixture();
  archived.thread.archivedAt = at;
  assert.equal(rewindTarget(archived, "M2"), null);

  const stale = rewindFixture();
  stale.checkpoints![1]!.status = "stale";
  assert.equal(rewindTarget(stale, "M2"), null);

  const repoScope = rewindFixture();
  repoScope.checkpointScopes![0]!.repositoryPath = "/tmp/repo";
  assert.equal(rewindTarget(repoScope, "M2"), null);

  const mismatchInst = rewindFixture();
  mismatchInst.thread.modelSelection = { instanceId: "other", model: "gpt" };
  assert.equal(rewindTarget(mismatchInst, "M2"), null);

  const noSession = rewindFixture();
  noSession.providerThreads![0]!.providerSessionId = null;
  assert.equal(rewindTarget(noSession, "M2"), null);

  const convOnly = rewindFixture();
  convOnly.checkpoints![1]!.conversationOnly = true;
  assert.equal(rewindTarget(convOnly, "M2"), null);
  convOnly.runs[1]!.contextHandoffId = "H1";
  convOnly.contextHandoffs = [{ id: "H1", targetRunId: "R2", delivery: { status: "inline" } }];
  assert.deepEqual(rewindTarget(convOnly, "M2")?.checkpointId, "CP1");
});

test("project populates meta.rewind only when eligible and suppresses when canRewind is false or pending exists", () => {
  const s: Snapshot = { snapshotSequence: 1, hasMoreHistory: false, historyCursor: null, projection: rewindFixture() };
  const idle = project(PIN, s, [], blank(), false, undefined, true);
  assert.deepEqual(idle.meta.get("M1")?.rewind, { laterTurns: 1 });
  assert.deepEqual(idle.meta.get("M2")?.rewind, { laterTurns: 0 });
  assert.equal(idle.meta.get("M1")?.rewind, idle.meta.get(rowKey(PIN, "T", s.projection.visibleTurnItems[0]!))?.rewind);

  const blocked = project(PIN, s, [], blank(), false, undefined, false);
  assert.equal(blocked.meta.get("M1")?.rewind, undefined);
  assert.equal(blocked.meta.get("M2")?.rewind, undefined);

  const withPending = blank();
  withPending.pending = {
    commandId: "C", messageId: "MP", threadId: "T", kind: "send", stage: "uncertain",
    payload: { text: "waiting" }, at, draftRevision: 0, chips: [], prefixLength: 0,
  };
  const pendingView = project(PIN, s, [], withPending, false, undefined, true);
  assert.equal(pendingView.meta.get("M1")?.rewind, undefined);
  assert.equal(pendingView.meta.get("MP")?.rewind, undefined);
});

const noteOrigin = { key: "1:AA123456" as const, title: "Paper", attachmentKey: "BB123456" };
const validNote = '```za-note\n{"v":1,"title":"Claim","body":"Prose"}\n```';

test("za-note suppresses streamed JSON and carries a complete proposal and handoff onto turn metadata", () => {
  const answer = row("assistant_message", 1);
  answer.item.contextHandoffId = "transfer";
  for (const streaming of [true, false]) {
    answer.item.streaming = streaming;
    answer.item.text = "Answer\n<details><summary>Suggested note</summary>" +
      (streaming ? validNote.slice(0, 20) : validNote + "</details>");
    const view = project(PIN, snapshot([answer]), [], blank(), false, noteOrigin);
    const text = view.events.find((e) => e.t === "text")!;
    assert.equal(text.delta, "Answer");
    const meta = view.meta.get(text.turn)!;
    assert.equal(meta.handoffId, "transfer");
    assert.equal(!!meta.notePendingStream, streaming);
    assert.equal(meta.noteProposal?.title, streaming ? undefined : "Claim");
  }
});

test("za-note hints only for malformed completed replies, independently of PDF marks", () => {
  const answer = row("assistant_message", 1);
  for (const prefix of ["", "Answer\n"]) {
    answer.item.text = prefix + "```za-note\n{}\n```";
    const view = project(PIN, snapshot([answer]), [], blank(), false, noteOrigin);
    assert.equal(view.events.find((e) => e.t === "text")!.delta,
      (prefix ? "Answer\n\n" : "") + "Could not parse the suggested vault note.");
  }
});

test("za-marks and za-note in one answer both survive projection", () => {
  const answer = row("assistant_message", 1);
  answer.item.text = "Answer\n```za-marks\n" +
    JSON.stringify({ v: 1, attachmentKey: noteOrigin.attachmentKey, marks: [{ page: 1, kind: "note", at: [0, 1] }] }) +
    "\n```\n" + validNote;
  const view = project(PIN, snapshot([answer]), [], blank(), false, noteOrigin);
  const text = view.events.find((e) => e.t === "text")!;
  assert.equal(text.delta, "Answer");
  assert.equal(view.marks.length, 1);
  assert.equal(view.meta.get(text.turn)?.noteProposal?.body, "Prose");
  assert.equal(view.meta.get(text.turn)?.proposalIds?.length, 1);
});

test("a note inside a marks disclosure still counts toward the one-note limit", () => {
  const answer = row("assistant_message", 1);
  const marks = "```za-marks\n" + JSON.stringify({
    v: 1, attachmentKey: noteOrigin.attachmentKey, marks: [{ page: 1, kind: "note", at: [0, 1] }],
  }) + "\n```";
  for (const duplicate of [false, true]) {
    answer.item.text = "Answer\n<details>\n" + marks + "\n" + validNote + "</details>" + (duplicate ? "\n" + validNote : "");
    const view = project(PIN, snapshot([answer]), [], blank(), false, noteOrigin);
    const text = view.events.find((e) => e.t === "text")!;
    assert.equal(text.delta, duplicate ? "Answer\n\nCould not parse the suggested vault note." : "Answer");
    assert.equal(view.meta.get(text.turn)?.noteProposal?.title, duplicate ? undefined : "Claim");
    assert.equal(view.marks.length, 1);
  }
});
