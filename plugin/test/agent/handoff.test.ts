// Single-writer continuity: a saved chat handed to another app (desktop, terminal) and taken back.
// Session layer: session/load counts the replayed user turns and turns a "thread is open elsewhere" refusal into
// ActiveWriterError. Chat layer: handoff() lets go of the agent, resumeFromExternal() never falls back to a fresh
// session while the other app still holds the conversation, and sent pictures are stored by id, never as base64.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import type { AcpClient } from "../../src/agent/acp.ts";
import { BACKENDS, handoffTarget, resumeCommand } from "../../src/agent/backends.ts";
import { createRuntime } from "../../src/agent/index.ts";
import { ActiveWriterError, JsonRpcError, ResumeError, isActiveWriter } from "../../src/agent/jsonrpc.ts";
import { AcpAgentSession } from "../../src/agent/session.ts";
import type { AgentRuntime, AgentSession, ChatEvent, ContextChip, PanelHost, PanelSettings, PromptInput, ReplayedTurn, SavedSession, StartOpts } from "../../src/types.ts";
import { Chat } from "../../src/ui/chat.ts";
import { env } from "../../src/ui/dom.ts";
import { withDefaults } from "../../src/zotero/defaults.ts";
import { cleanupTemp, fakeBridgeDir, hermeticSpawner, tempDir } from "./helpers.ts";

env.win = globalThis as never;

type Obj = Record<string, unknown>;

/** An AcpClient stand-in: session/load replays `history` as session/update frames, then answers (or refuses). */
function fakeClient(history: Obj[], refuse?: JsonRpcError): AcpClient & { closed: number } {
  const listeners = new Set<(u: Obj, sid?: string) => void>();
  const early: [Obj, string | undefined][] = [];
  const push = (u: Obj, sid?: string) => { if (!listeners.size) early.push([u, sid]); else for (const l of [...listeners]) l(u, sid); };
  const c = {
    closed: 0,
    account: undefined,
    async initialize() { return { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } }; },
    async request(method: string, params?: unknown) {
      if (method === "session/load") {
        const sid = (params as { sessionId: string }).sessionId;
        for (const u of history) push(u, sid);
        if (refuse) throw refuse;
        return {};
      }
      return method === "session/new" ? { sessionId: "fresh-1" } : {};
    },
    async requestUnbounded(method: string, params?: unknown) { return c.request(method, params); },
    notify() {},
    onUpdate(l: (u: Obj, sid?: string) => void) {
      listeners.add(l);
      for (const [u, sid] of early.splice(0)) l(u, sid);
      return () => { listeners.delete(l); };
    },
    handleRequests() {},
    stderrTail() { return ""; },
    async close() { c.closed++; },
  };
  return c as unknown as AcpClient & { closed: number };
}

const OPTS: StartOpts = { backend: "claude-code", cwd: "/tmp", brief: "", resumeSessionId: "sess-1" };
const user = (text: string): Obj => ({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
const agent = (text: string): Obj => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

describe("session/load: replayed turns and the active-writer refusal", () => {
  it("counts distinct user turns (a multi-chunk message is one), emits none of them, and keeps session-level facts", async () => {
    const client = fakeClient([
      user("first "), user("question"), agent("answer"),
      { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read", kind: "read", status: "completed" },
      user("second"), { sessionUpdate: "tool_call", toolCallId: "t2", title: "Read", kind: "read", status: "completed" }, user("third"), agent("ok"),
      { sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact" }] },
    ]);
    const s = await AcpAgentSession.open(client, BACKENDS["claude-code"], OPTS);
    const seen: ChatEvent[] = [];
    s.on((e) => seen.push(e));
    assert.equal(s.replayedTurns, 3);
    assert.equal(s.canCompact, true, "available_commands_update replayed during load still reaches the session");
    assert.deepEqual(seen, [], "replayed history is never a live event");
    await s.close();
  });

  it("captures replayedHistory, strips injected wrappers, coalesces thought/text, merges tools, and ignores mid-message session facts", async () => {
    const client = fakeClient([
      user("<zotero-context>\nPaper context\n</zotero-context>\n\n<zotero-panel-brief>\nBrief\n</zotero-panel-brief>\n\nWho are you?"),
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi! " } },
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "I'm Claude." } },
      // Empty wrapper-only message should be skipped.
      user("<system-reminder>\nInternal only\n</system-reminder>"),
      // Claude Desktop multi-chunk turn with a session fact arriving mid-message.
      user("<system-reminder>\nThis conversation is now continuing in the Claude desktop app.\n</system-reminder>\n"),
      { sessionUpdate: "usage_update", used: 100, size: 1000 },
      user("now?"),
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Let me " } },
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "check." } },
      { sessionUpdate: "tool_call", toolCallId: "tc1", title: "Search", kind: "search", status: "pending", rawInput: { q: "x" } },
      { sessionUpdate: "tool_call_update", toolCallId: "tc1", status: "completed", content: [{ type: "content", content: { type: "text", text: "found" } }] },
      agent("Still Claude!"),
    ]);
    const s = await AcpAgentSession.open(client, BACKENDS["claude-code"], OPTS);
    assert.equal(s.replayedTurns, 2);
    assert.deepEqual(s.replayedHistory, [
      { text: "Who are you?", events: [{ t: "text", turn: "", delta: "Hi! I'm Claude." }] },
      {
        text: "now?",
        events: [
          { t: "thought", turn: "", delta: "Let me check." },
          { t: "tool", turn: "", id: "tc1", title: "Search", kind: "search", status: "done", input: { q: "x" }, output: "found" },
          { t: "text", turn: "", delta: "Still Claude!" },
        ],
      },
    ]);
    await s.close();
  });

  it("a fresh session has no replay count", async () => {
    const client = fakeClient([]);
    const s = await AcpAgentSession.open(client, BACKENDS["claude-code"], { backend: "claude-code", cwd: "/tmp", brief: "" });
    assert.equal(s.replayedTurns, undefined);
    await s.close();
  });

  it("data.reason thread_active_writer becomes ActiveWriterError, and the client is closed", async () => {
    const client = fakeClient([user("x")], new JsonRpcError({ code: -32000, message: "Thread busy", data: { reason: "thread_active_writer" } }));
    await assert.rejects(AcpAgentSession.open(client, BACKENDS["claude-code"], OPTS), (e: Error) => e instanceof ActiveWriterError && e.name === "ActiveWriterError");
    assert.equal(client.closed, 1);
  });

  it("a message that says the session is locked or in use is an active writer too", async () => {
    for (const message of ["session is locked by another process", "Session already in use", "active writer present"]) {
      const client = fakeClient([], new JsonRpcError({ code: -32603, message }));
      await assert.rejects(AcpAgentSession.open(client, BACKENDS["claude-code"], OPTS), ActiveWriterError, message);
    }
  });

  it("any other refusal is still a ResumeError", async () => {
    const client = fakeClient([], new JsonRpcError({ code: -32002, message: "Resource not found: session sess-1" }));
    await assert.rejects(AcpAgentSession.open(client, BACKENDS["claude-code"], OPTS), ResumeError);
  });

  it("a long replay keeps the latest of each session fact (not the first hundred updates), and the title reaches the first listener", async () => {
    const history: Obj[] = [
      { sessionUpdate: "available_commands_update", availableCommands: [{ name: "init" }] },
      { sessionUpdate: "session_info_update", title: "Early title" },
    ];
    for (let i = 0; i < 150; i++) history.push(user(`q${i}`), { sessionUpdate: "usage_update", used: i + 1, size: 1000 }, agent(`a${i}`));
    history.push({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact" }] }); // after 150 usage updates
    history.push({ sessionUpdate: "session_info_update", title: null }); // a "clear" later must not drop the title
    const s = await AcpAgentSession.open(fakeClient(history), BACKENDS["claude-code"], OPTS);
    assert.equal(s.replayedTurns, 150);
    assert.equal(s.canCompact, true, "the commands announced after 150 other facts still count");
    const seen: ChatEvent[] = [];
    s.on((e) => seen.push(e));
    assert.deepEqual(seen, [{ t: "session_title", title: "Early title" }], "the replayed title reaches the first listener");
    const again: ChatEvent[] = [];
    s.on((e) => again.push(e));
    assert.deepEqual(again, [], "and only once");
    await s.close();
  });

  it("locked, open-elsewhere and in-use refusals are all an active writer; a missing session is not", () => {
    for (const message of ["Thread is locked", "conversation locked by another process", "Session already open in another client", "thread already in use"]) {
      assert.equal(isActiveWriter(new JsonRpcError({ code: -32603, message })), true, message);
    }
    for (const message of ["Resource not found: session sess-1", "Internal error", "unknown session"]) {
      assert.equal(isActiveWriter(new JsonRpcError({ code: -32603, message })), false, message);
    }
    assert.equal(isActiveWriter(new Error("Thread is locked")), false, "only an agent's own answer counts");
  });

  it("a 'thread is locked' answer to session/load becomes ActiveWriterError", async () => {
    const client = fakeClient([], new JsonRpcError({ code: -32603, message: "Thread is locked by another process" }));
    await assert.rejects(AcpAgentSession.open(client, BACKENDS["claude-code"], OPTS), ActiveWriterError);
  });

  it("the mock bridge's replay (one user turn) is counted through the real runtime", async () => {
    const rt = createRuntime({ spawner: hermeticSpawner(), bridgeDir: fakeBridgeDir(), nodePath: process.execPath });
    const s = await rt.start({ backend: "claude-code", cwd: tempDir("zmc-handoff-"), brief: "", resumeSessionId: "kept-1", env: { MOCK_VARIANT: "claude" } });
    try { assert.equal(s.replayedTurns, 1); } finally { await s.close(); }
  });
});

// ───────────────────────────── the chat ─────────────────────────────

class FakeSession implements AgentSession {
  readonly backend = "claude-code" as const;
  readonly supportsImages = true;
  readonly canCompact = false;
  closed = false;
  prompts: PromptInput[] = [];
  private ls = new Set<(e: ChatEvent) => void>();
  private n = 0;
  readonly sessionId: string;
  readonly replayedTurns?: number;
  readonly replayedHistory?: readonly ReplayedTurn[];
  constructor(id: string, replayed?: number, history?: readonly ReplayedTurn[]) {
    this.sessionId = id;
    if (replayed !== undefined) this.replayedTurns = replayed;
    if (history !== undefined) this.replayedHistory = history;
  }
  models() { return []; }
  currentModel() { return undefined; }
  defaultModel() { return undefined; }
  modes() { return []; }
  currentMode() { return undefined; }
  efforts() { return []; }
  currentEffort() { return undefined; }
  async setModel() {}
  async setMode() {}
  async setEffort() {}
  on(l: (e: ChatEvent) => void) { this.ls.add(l); return () => { this.ls.delete(l); }; }
  async prompt(p: PromptInput) {
    this.prompts.push(p);
    const turn = `t${++this.n}`;
    for (const l of this.ls) { l({ t: "turn_start", turn }); l({ t: "text", turn, delta: "ok" }); l({ t: "turn_end", turn, stop: "end_turn" }); }
  }
  async cancel() {}
  respondPermission() {}
  async compact() {}
  /** While set, close() waits on it: the process is still going away. */
  hold: Promise<void> | null = null;
  async close() { this.closed = true; if (this.hold) await this.hold; }
}

interface Rig {
  chat: Chat;
  starts: StartOpts[];
  sessions: FakeSession[];
  saved: Map<string, ChatEvent[]>;
  images: Map<string, { mime: string; data: string }>;
  /** What the next start does: a session (with this many replayed turns / history) or a refusal. */
  next: { replayed?: number; history?: readonly ReplayedTurn[]; fail?: Error } | null;
  set(patch: Partial<PanelSettings>): void;
}

const chats: Chat[] = [];
after(async () => { await Promise.all(chats.map((c) => c.dispose())); cleanupTemp(); });

function rig(): Rig {
  let settings = withDefaults({});
  const r = { starts: [], sessions: [], saved: new Map(), images: new Map(), next: null } as unknown as Rig;
  const runtime = {
    async start(o: StartOpts) {
      r.starts.push(o);
      const plan = r.next;
      if (plan?.fail) throw plan.fail;
      const s = new FakeSession(o.resumeSessionId ?? `new-${r.starts.length}`, o.resumeSessionId ? (plan?.replayed ?? plan?.history?.length) : undefined, o.resumeSessionId ? plan?.history : undefined);
      r.sessions.push(s);
      return s;
    },
  } as unknown as AgentRuntime;
  const host = {
    runtime,
    reading: {
      async saveSentImage(sid: string, img: { mime: string; data: string }) { const id = `img${r.images.size + 1}`; r.images.set(`${sid}/${id}`, img); return id; },
    },
    getSettings: () => settings,
    async setSettings(p: Partial<PanelSettings>) { settings = { ...settings, ...p }; },
    prepareSession: async () => ({ cwd: "/tmp/zmc", brief: "", env: {} }),
    paperContext: async () => [],
    paperTitle: () => null,
    describeContext: (chips: ContextChip[]) => ({ text: "", images: chips.flatMap((c) => (c.image ? [c.image] : [])) }),
    async appendEvent(s: SavedSession, ev: ChatEvent) { r.saved.set(s.id, [...(r.saved.get(s.id) ?? []), ev]); },
    loadEvents: async (id: string) => r.saved.get(id) ?? [],
    async renameSession() {},
  } as unknown as PanelHost;
  r.chat = new Chat({ host, onChange() {}, blockReason: () => null, turnEnded() {}, setupFailed() {}, sessionChanged() {}, expand: async (t) => t, shownChanged() {} });
  r.set = (p) => { settings = { ...settings, ...p }; };
  chats.push(r.chat);
  return r;
}

const PIC: ContextChip = { id: "img:1", kind: "image", label: "Pasted image", auto: false, pinned: false, ref: { libraryID: 0 }, image: { mime: "image/png", data: "iVBORw0KGgoAAAANSUhEUg==" } };
const notices = (r: Rig) => r.chat.tr.messages.flatMap((m) => (m.role === "notice" ? [m.message] : []));

describe("Chat: handoff and taking the conversation back", () => {
  it("handoff refuses a chat with no agent session yet", async () => {
    const r = rig();
    assert.equal(await r.chat.handoff(), null);
    assert.equal(r.chat.externallyActive, false);
  });

  it("handoff saves, lets go of the agent and holds sending; resuming with no newer turns says so calmly", async () => {
    const r = rig();
    await r.chat.send("hello", []);
    const first = r.sessions[0]!;
    const target = await r.chat.handoff();
    assert.equal(target?.agentSessionId, first.sessionId);
    assert.equal(first.closed, true, "Zotero's own process for the chat is stopped");
    assert.equal(r.chat.externallyActive, true);
    await assert.rejects(r.chat.ensureSession(), /externally active/, "a prewarm cannot start a session meanwhile");
    await r.chat.send("ignored while away", []);
    assert.equal(r.starts.length, 1, "nothing starts while the chat is handed off");

    r.next = { replayed: 1 };
    assert.equal(await r.chat.resumeFromExternal(), true);
    assert.equal(r.chat.externallyActive, false);
    assert.equal(r.starts.at(-1)?.resumeSessionId, first.sessionId);
    assert.equal(notices(r).at(-1), "Resumed in Zotero");
  });

  it("imports newer replayedHistory turns directly into the transcript across multiple round-trips", async () => {
    const r = rig();
    await r.chat.send("Turn 1", []);
    await r.chat.handoff();
    const t1: ReplayedTurn = { text: "Turn 1", events: [{ t: "text", turn: "", delta: "ok" }] };
    const t2: ReplayedTurn = {
      text: "Turn 2 from Desktop",
      events: [
        { t: "thought", turn: "", delta: "thinking" },
        { t: "tool", turn: "", id: "tc2", title: "Read", kind: "read", status: "done" },
        { t: "text", turn: "", delta: "Reply 2" },
      ],
    };
    r.next = { history: [t1, t2] };
    assert.equal(await r.chat.resumeFromExternal(), true);
    assert.ok(!notices(r).some((m) => /may not appear above/.test(m)));
    assert.equal(notices(r).at(-1), "Continued elsewhere");
    const users1 = r.chat.tr.messages.filter((m) => m.role === "user").map((m) => m.text);
    assert.deepEqual(users1, ["Turn 1", "Turn 2 from Desktop"]);
    const saved1 = r.saved.get(r.chat.saved!.id) ?? [];
    assert.ok(saved1.some((e) => e.t === "user" && e.text === "Turn 2 from Desktop"));
    assert.ok(saved1.some((e) => e.t === "text" && e.delta === "Reply 2"));

    // Second round-trip: Zotero Turn 3 -> External Turn 4 (with an extra internal turn before Turn 3).
    await r.chat.send("Turn 3", []);
    await r.chat.handoff();
    const extra: ReplayedTurn = { text: "compact", events: [] };
    const t3: ReplayedTurn = { text: "Turn 3", events: [{ t: "text", turn: "", delta: "ok" }] };
    const t4: ReplayedTurn = { text: "Turn 4 from Desktop", events: [{ t: "text", turn: "", delta: "Reply 4" }] };
    r.next = { history: [t1, t2, extra, t3, t4] };
    assert.equal(await r.chat.resumeFromExternal(), true);
    const users2 = r.chat.tr.messages.filter((m) => m.role === "user").map((m) => m.text);
    assert.deepEqual(users2, ["Turn 1", "Turn 2 from Desktop", "Turn 3", "Turn 4 from Desktop"]);
    const saved2 = r.saved.get(r.chat.saved!.id) ?? [];
    assert.ok(saved2.some((e) => e.t === "user" && e.text === "Turn 4 from Desktop"));
    assert.ok(saved2.some((e) => e.t === "text" && e.delta === "Reply 4"));
  });

  it("newer turns made in the other app fall back to a count notice when replayedHistory is unavailable", async () => {
    const r = rig();
    await r.chat.send("one", []);
    await r.chat.handoff();
    r.next = { replayed: 4 };
    assert.equal(await r.chat.resumeFromExternal(), true);
    assert.equal(notices(r).at(-1), "Continued elsewhere · resumed with 3 newer turns in agent context (messages sent outside Zotero may not appear above)");
    assert.equal(r.chat.tr.messages.at(-1)?.role, "notice");
    assert.ok((r.saved.get(r.chat.saved!.id) ?? []).some((e) => e.t === "notice" && /Continued elsewhere/.test(e.message)), "the divider is saved with the chat");
  });

  it("an app that still holds the conversation keeps the chat handed off: no fresh session, no backend switch", async () => {
    const r = rig();
    await r.chat.send("hello", []);
    const id = r.sessions[0]!.sessionId;
    await r.chat.handoff();
    r.set({ backend: "codex" }); // a changed agent must not turn this into a fresh codex chat either
    r.next = { fail: new ActiveWriterError("thread_active_writer") };
    assert.equal(await r.chat.resumeFromExternal(), false);
    assert.equal(r.chat.externallyActive, true);
    assert.match(r.chat.externalError ?? "", /still open in the external app.*Retry/);
    assert.ok(r.starts.slice(1).every((s) => s.resumeSessionId === id && s.backend === "claude-code"), JSON.stringify(r.starts));
    assert.equal(r.starts.length, 2, "exactly one resume attempt, no fallback start");

    r.next = { replayed: 1 };
    assert.equal(await r.chat.resumeFromExternal(), true, "Retry once the other app is closed");
    assert.equal(r.chat.externalError, null);
  });

  it("ensureSession never falls back to a fresh session on ActiveWriterError (a resume from History)", async () => {
    const r = rig();
    await r.chat.send("hello", []);
    const s = r.chat.saved!;
    await r.chat.reset();
    await r.chat.load(s);
    r.next = { fail: new ActiveWriterError("session is locked") };
    await assert.rejects(r.chat.ensureSession(), ActiveWriterError);
    assert.ok(r.starts.slice(1).every((x) => x.resumeSessionId === s.agentSessionId));
  });

  it("a new chat or another saved chat clears the handed-off state", async () => {
    const r = rig();
    await r.chat.send("hello", []);
    await r.chat.handoff();
    await r.chat.reset();
    assert.equal(r.chat.externallyActive, false);
    assert.equal(r.chat.externalError, null);
  });

  it("handoff refuses while an answer runs or a question waits", async () => {
    const r = rig();
    await r.chat.send("hello", []);
    const turn = "tq";
    r.chat.dispatch({ t: "turn_start", turn });
    assert.equal(await r.chat.handoff(), null, "busy");
    r.chat.dispatch({ t: "permission", turn, id: "p1", title: "Run?", kind: "execute", options: [{ id: "ok", name: "Allow", kind: "allow_once" }] });
    r.chat.dispatch({ t: "turn_end", turn, stop: "end_turn" });
    assert.equal(await r.chat.handoff(), null, "an unanswered permission");
    assert.equal(r.chat.externallyActive, false);
  });

  it("sent pictures are stored through the host and the saved chat keeps only their id", async () => {
    const r = rig();
    await r.chat.send("look", [PIC]);
    const events = r.saved.get(r.chat.saved!.id) ?? [];
    const u = events.find((e) => e.t === "user");
    assert.ok(u && u.t === "user");
    assert.equal(u.chips[0]?.imageId, "img1");
    assert.equal(r.images.get(`${r.chat.saved!.id}/img1`)?.data, PIC.image!.data);
    assert.ok(!JSON.stringify(events).includes(PIC.image!.data), "no base64 in the JSONL");
    assert.equal(r.sessions[0]!.prompts[0]?.images?.length, 1, "the agent still gets the picture");
  });
});

describe("resume commands: only an id that is safe to paste", () => {
  it("resumeCommand refuses an empty id or one that starts with '-' (it would be read as an option)", () => {
    for (const id of ["", "-flag", "--dangerously-skip-permissions", "a b", "x;rm", "$(id)", ".hidden"]) {
      assert.equal(resumeCommand("claude-code", "/tmp", id), null, JSON.stringify(id));
      assert.equal(handoffTarget("claude-code", "/tmp", id), null, JSON.stringify(id));
    }
    assert.equal(resumeCommand("claude-code", "/tmp", "abc-123"), "cd '/tmp' && claude --resume abc-123");
    assert.equal(resumeCommand("opencode", "/tmp", "ses_abc"), "cd '/tmp' && opencode --session ses_abc");
  });

  it("Codex and Claude Code open their apps only for a lowercase UUID; any other safe id still gets the CLI command", () => {
    const uuid = "0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
    assert.equal(handoffTarget("codex", "/tmp", uuid)?.appUrl, `codex://threads/${uuid}`);
    const upper = handoffTarget("codex", "/tmp", uuid.toUpperCase());
    assert.equal(upper?.appUrl, undefined);
    assert.equal(upper?.terminalCmd, `cd '/tmp' && codex resume ${uuid.toUpperCase()}`);

    const claude = handoffTarget("claude-code", "/tmp", uuid);
    assert.equal(claude?.appLabel, "Claude Desktop");
    assert.equal(claude?.appUrl, `claude://resume?session=${uuid}`);
    assert.equal(claude?.desktopCmd, `cd '/tmp' && claude --desktop --resume ${uuid}`);
    assert.equal(claude?.terminalCmd, `cd '/tmp' && claude --resume ${uuid}`);
    const claudeUpper = handoffTarget("claude-code", "/tmp", uuid.toUpperCase());
    assert.equal(claudeUpper?.appUrl, undefined);
    assert.equal(claudeUpper?.desktopCmd, `cd '/tmp' && claude --desktop --resume ${uuid.toUpperCase()}`);
    assert.equal(handoffTarget("claude-code", "/tmp", "sess-1")?.appUrl, undefined);
  });
});

describe("Chat: the handoff is atomic and taking the chat back fails closed", () => {
  const held = () => { let release!: () => void; const p = new Promise<void>((r) => { release = r; }); return { p, release }; };

  it("a second handoff while one runs is refused at once, and the first still completes", async () => {
    const r = rig();
    await r.chat.send("hello", []);
    const gate = held();
    r.sessions[0]!.hold = gate.p;
    const first = r.chat.handoff();
    assert.equal(await r.chat.handoff(), null, "refused while the first one runs");
    gate.release();
    assert.equal((await first)?.agentSessionId, r.sessions[0]!.sessionId);
    assert.equal(r.chat.externallyActive, true);
    assert.equal(await r.chat.handoff(), null, "and once handed off there is nothing more to hand");
  });

  it("no session starts while the handoff waits for Zotero's process to go", async () => {
    const r = rig();
    await r.chat.send("hello", []);
    const gate = held();
    r.sessions[0]!.hold = gate.p;
    const p = r.chat.handoff();
    await assert.rejects(r.chat.ensureSession(), /handing off/);
    await r.chat.send("meanwhile", []);
    assert.equal(r.starts.length, 1, "neither a prewarm nor a send started anything");
    gate.release();
    assert.ok(await p);
  });

  it("a new chat started mid-handoff is never marked handed off", async () => {
    const r = rig();
    await r.chat.send("hello", []);
    const gate = held();
    r.sessions[0]!.hold = gate.p;
    const p = r.chat.handoff();
    await r.chat.reset();
    gate.release();
    assert.equal(await p, null);
    assert.equal(r.chat.externallyActive, false, "the new, empty chat can be used at once");
    assert.equal(r.chat.saved, null);
  });

  it("another saved chat opened mid-handoff is never marked handed off", async () => {
    const r = rig();
    await r.chat.send("one", []);
    const other = r.chat.saved!;
    await r.chat.reset();
    await r.chat.send("two", []);
    const gate = held();
    r.sessions.at(-1)!.hold = gate.p;
    const p = r.chat.handoff();
    await r.chat.load(other);
    gate.release();
    assert.equal(await p, null);
    assert.equal(r.chat.saved?.id, other.id);
    assert.equal(r.chat.externallyActive, false);
  });

  it("any failed resume keeps the chat handed off on its own agent: no fresh session, no switch, Retry", async () => {
    const r = rig();
    await r.chat.send("hello", []);
    const id = r.sessions[0]!.sessionId;
    await r.chat.handoff();
    r.set({ backend: "codex" });
    for (const fail of [new ResumeError("Resource not found: session"), new Error("spawn ENOENT")]) {
      const before = r.starts.length;
      r.next = { fail };
      assert.equal(await r.chat.resumeFromExternal(), false);
      assert.equal(r.chat.externallyActive, true);
      assert.match(r.chat.externalError ?? "", new RegExp(`Could not resume this conversation in Zotero yet: ${fail.message}.*Retry`));
      assert.equal(r.starts.length, before + 1, "one attempt, no fallback start");
      assert.equal(r.starts.at(-1)?.resumeSessionId, id);
      assert.equal(r.starts.at(-1)?.backend, "claude-code");
      assert.equal(r.chat.backend, "claude-code", "the chat stays on the agent it was made with");
      assert.ok(!notices(r).some((m) => /fresh/i.test(m)), "no 'started fresh' notice");
    }
    await r.chat.send("still held", []);
    assert.equal(r.sessions.length, 1, "sending stays held after a failed resume");
    r.next = { replayed: 1 };
    assert.equal(await r.chat.resumeFromExternal(), true, "Retry resumes the same conversation");
    assert.equal(r.sessions.at(-1)?.sessionId, id);
  });
});
