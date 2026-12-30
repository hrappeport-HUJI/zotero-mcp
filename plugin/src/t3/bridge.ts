// Node-only child. Never forward CLI stderr, credentials, raw configuration or RPC failures.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { readFileSync, lstatSync, realpathSync, openSync, closeSync, constants, fstatSync, readSync } from "node:fs";
import { imagePath, renderedPage } from "./visual.ts";
import { codeFences, contextFits, sameTarget, MAX_LINE, T3_TRIAL_LOCKED, TRIAL_BUILD_CONFIG, validateBridgeConfig, validateEnvironment, absolutePath, runtimeOrigin, projectSummary, type T3BridgeConfig, check, encode, fault, offline, request, uuid } from "./wire.ts";
import { chatMode, forMode, type Args, type Attachment, type Fault, type MessageContext, type Reply, type Request } from "./wire.ts";
import { requestCard, response } from "./requests.ts";
import type { Answer, ProviderChoice, Target } from "./contracts.ts";

const run = promisify(execFile);
let binding: T3BridgeConfig;
const cli = async (bin: string, ...args: string[]) => {
  const result = run(bin, ["auth", "session", ...args], { encoding: "utf8", timeout: 12000 });
  result.child.stdin?.end();
  return (await result).stdout;
};
const leases = new Map<string, number>();
const issuing = new Set<ReturnType<typeof issue>>();
const revoking = new Map<string, Promise<void>>();
function revoke(id: string) {
  const pending = revoking.get(id);
  if (pending) return pending;
  const work = release(id).finally(() => revoking.delete(id));
  revoking.set(id, work);
  return work;
}
async function release(id: string) {
  try {
    if (Date.now() < leases.get(id)!) await cli(binding.t3Bin, "revoke", id);
    leases.delete(id);
  } catch (e: any) {
    if (/not found|expired|already revoked/i.test(String(e.stderr) + String(e.stdout))) {
      leases.delete(id);
      return;
    }
    process.stderr.write("T3 session revocation failed\n");
  }
}
async function issue(): Promise<{ sessionId: string; token: string }> {
  const session = JSON.parse(
    await cli(binding.t3Bin,
      "issue",
      "--scope",
      "orchestration:read",
      "--scope",
      "orchestration:operate",
      "--ttl",
      "1h",
      "--label",
      binding.sessionLabel,
      "--json",
    ),
  );
  leases.set(session.sessionId, Date.parse(session.expiresAt) || Date.now() + 3600000);
  return session;
}
const sanitize = (e: any): Fault => (e?.retryable !== undefined && typeof e?.code === "string" ? e : offline());
async function write(record: Reply) {
  if (!process.stdout.write(encode(record))) await once(process.stdout, "drain");
}

function providers(config: any): ProviderChoice[] {
  return config.providers.map((p: any) => {
    const reason =
      p.unavailableReason ||
      (!p.enabled
        ? "Disabled"
        : !p.installed
          ? "Not installed"
          : p.auth?.status !== "authenticated"
            ? "Not signed in"
            : p.status !== "ready" || p.availability === "unavailable"
              ? "Not ready"
              : !p.models?.some((m: any) => !m.isLegacy)
                ? "No models"
                : undefined);
    return {
      instanceId: p.instanceId,
      driver: p.driver,
      label: p.displayName || p.driver,
      available: !reason,
      unavailableReason: reason,
      supportedRuntimeModes: p.supportedRuntimeModes?.filter((m: unknown) => chatMode(m) || m === "full-access"),
      models: (p.models ?? [])
        .filter((m: any) => !m.isLegacy)
        .map((m: any) => {
          const opts = m.capabilities?.optionDescriptors?.filter((d: any) => d.type === "select") ?? [];
          const d =
            opts.find((o: any) => o.role === "reasoning") ??
            opts.find((o: any) => !o.role && ["reasoningEffort", "effort", "thought_level"].includes(o.id));
          return {
            slug: m.slug,
            name: m.name,
            isDefault: m.isDefault,
            effort: d && {
              id: d.id,
              choices: d.options.map(({ id, label }: any) => ({ id, label })),
              default: d.currentValue ?? d.options.find((o: any) => o.isDefault)?.id,
            },
          };
        }),
    };
  });
}

let origin = "",
  token = "",
  nextId = 0,
  lastFrame = 0,
  retry = 0;
let ws: WebSocket | undefined,
  inlineMessageContext = false,
  ready = false,
  started = false,
  closing = false;
let renewal: ReturnType<typeof setTimeout>, reconnect: ReturnType<typeof setTimeout>;
// Only server-projected metadata can authorize a signed URL. Never trust a caller's file name or MIME.
type LocalPicture = { type: "local"; path: string };
const verified = new Map<string, Map<string, Attachment | LocalPicture>>();
function inThread(threadId: string, record: any) {
  return record && (record.threadId == null || record.threadId === threadId) &&
    (record.sourceThreadId == null || record.sourceThreadId === threadId);
}
function indexAttachments(threadId: string, record: any) {
  const images = verified.get(threadId);
  if (!images || !inThread(threadId, record)) return;
  if (Array.isArray(record.attachments))
    for (const a of record.attachments) if (a?.type === "image" && typeof a.id === "string") images.set(a.id, a);
  const page = renderedPage(threadId, record);
  if (page) {
    const name = page.title.replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ").trim().slice(0, 120) || "Diagram";
    images.set(page.attachmentId, { type: "file", id: page.attachmentId, name: name + ".html", mimeType: "text/html", sizeBytes: 0 });
  }
  if ((record.type === "assistant_message" || record.role === "assistant") && typeof record.text === "string") {
    for (const match of record.text.matchAll(/!\[[^\n\]]*\]\(\s*(?:<([^>\n]+)>|([^\s]+?\.(?:png|jpe?g|webp|svg)))\s*\)/gi)) {
      const path = imagePath(match[1] ?? match[2]);
      if (path) images.set(path, { type: "local", path });
    }
  }
}
function indexImages(threadId: string, page: any) {
  for (const m of page.messages ?? []) indexAttachments(threadId, m);
  for (const r of page.visibleTurnItems ?? page.items ?? [])
    if (r.sourceThreadId === threadId) indexAttachments(threadId, r.item);
}
function indexEvent(threadId: string, event: any) {
  const { type, payload } = event;
  if (!inThread(threadId, event) || !inThread(threadId, payload)) return;
  if (type === "thread.message-sent" || type === "message.created" || type === "message.updated")
    indexAttachments(threadId, payload.message?.attachments ? payload.message : payload);
  else if (/^(?:thread\.)?turn-item(?:[.-]|$)/.test(type))
    indexAttachments(threadId, payload.item ?? payload.turnItem ?? payload);
}
const calls = new Map<string, { socket: WebSocket; resolve(value: any): void; reject(e: Fault): void }>();
type Sub = { id: string; threadId: string; cursor: number; deltas: boolean; rpcId?: string };
const subs = new Map<string, Sub>();
const streams = new Map<string, Sub>();

async function http(path: string, publicRead = false, bearer = token) {
  const response = await fetch(origin + path, {
    method: path === "/api/auth/websocket-ticket/rpc" ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    headers: publicRead ? {} : { Authorization: "Bearer " + bearer, "x-t3-orchestration-protocol": "2" },
  });
  if (response.status === 404) throw fault("missing", "T3 resource missing");
  if (!response.ok) throw offline();
  return response.json();
}
function verifyEnvironment(env: any) {
  check(env.environmentId === binding.environmentId);
  validateEnvironment(env);
}
function verifySnapshot(threadId: string, snapshot: any) {
  const t = snapshot.projection.thread;
  if (t.id !== threadId || t.projectId !== binding.projectId || t.deletedAt) {
    verified.delete(threadId);
    throw fault("conflict", "Thread is outside this project or deleted");
  }
  if (!verified.has(threadId)) verified.set(threadId, new Map());
  indexImages(threadId, snapshot.projection);
  return snapshot;
}
const base = (threadId: string) => "/api/orchestration/threads/" + uuid(threadId);
async function snapshot(threadId: string, paged = false) {
  const path = base(threadId) + "/bounded" + (paged ? "?deferWork=1&deferTurns=1&pruneOffWindowMessages=1" : "");
  return verifySnapshot(threadId, await http(path));
}

function send(data: object, socket = ws) {
  if (socket?.readyState !== WebSocket.OPEN) throw offline();
  socket.send(JSON.stringify(data));
}
async function rpc(tag: string, payload: Args, socket = ws): Promise<any> {
  if (!socket) throw offline();
  const id = String(++nextId);
  return new Promise((resolve, reject) => {
    send({ _tag: "Request", id, tag, payload, headers: [] }, socket);
    const timer = setTimeout(() => {
      calls.delete(id);
      reject(offline());
    }, 20000);
    calls.set(id, {
      socket,
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
  });
}
function subscribe(s: Sub, socket = ws) {
  const id = String(++nextId);
  send(
    {
      _tag: "Request",
      id,
      tag: "orchestration.subscribeThread",
      headers: [],
      payload: {
        threadId: s.threadId,
        afterSequence: s.cursor,
        requestCompletionMarker: true,
        acceptBoundedSnapshot: true,
        acceptTextDeltas: s.deltas,
      },
    },
    socket,
  );
  s.rpcId = id;
  if (socket === ws) register(s);
}
function register(s: Sub) {
  streams.set(s.rpcId!, s);
  subs.set(s.id, s);
}
async function end(s: Sub, error?: Fault) {
  if (s.rpcId) streams.delete(s.rpcId);
  subs.delete(s.id);
  await write({ v: 1, event: "end", subscriptionId: s.id, error });
}

async function frame(socket: WebSocket, raw: string) {
  const f = JSON.parse(raw);
  if (f._tag === "Pong") return;
  if (f._tag === "Ping") return send({ _tag: "Pong" }, socket);
  const id = f.requestId,
    s = socket === ws ? streams.get(id) : undefined;
  const c = calls.get(id);
  if (c && c.socket !== socket) return;
  if (f._tag !== "Chunk" && f._tag !== "Exit") {
    if (s) return end(s, offline());
    calls.delete(id);
    c?.reject(offline());
    return;
  }
  if (f._tag === "Exit") {
    if (s) return end(s, f.exit._tag === "Success" ? undefined : offline());
    calls.delete(id);
    if (f.exit._tag === "Success") c?.resolve(f.exit.value);
    else c?.reject(f.exit.cause?.some((part: any) => part._tag === "Fail") ? fault("conflict", "T3 rejected the request") : offline());
    return;
  }
  check(f._tag === "Chunk" && Array.isArray(f.values) && f.values.length);
  if (!s) return; // already interrupted
  try {
    let cursor = s.cursor;
    for (const v of f.values) {
      if (v.kind === "snapshot") cursor = verifySnapshot(s.threadId, v).snapshotSequence;
      else if (v.kind === "event") {
        check(v.event.threadId === s.threadId && Number.isSafeInteger(v.sequence));
        indexEvent(s.threadId, v.event);
        cursor = Math.max(cursor, v.sequence);
      } else if (v.kind === "text-delta") {
        check(s.deltas && Number.isSafeInteger(v.sequence));
        cursor = Math.max(cursor, v.sequence);
      } else check(v.kind === "synchronized");
    }
    await write({ v: 1, event: "chunk", subscriptionId: s.id, values: f.values });
    if (socket === ws && streams.has(id)) {
      s.cursor = cursor;
      send({ _tag: "Ack", requestId: id });
    }
  } catch (e) {
    if (socket === ws) {
      send({ _tag: "Interrupt", requestId: id });
      await end(s, sanitize(e));
    }
  }
}

function disconnect() {
  ready = false;
  clearTimeout(renewal);
  clearTimeout(reconnect);
  const socket = ws;
  ws = undefined;
  socket?.close();
  for (const call of calls.values()) call.reject(offline());
  calls.clear();
  streams.clear();
  verified.clear();
  token = "";
}
function schedule() {
  if (closing) return;
  disconnect();
  const delay = Math.min(30000, 250 * 2 ** Math.min(retry++, 7) * (1 + Math.random()));
  void write({ v: 1, event: "link", state: "retrying", retryAt: Date.now() + delay });
  reconnect = setTimeout(() => {
    void connect().catch(schedule);
  }, delay);
}
function rotate(socket: WebSocket, delay = 2880000) {
  renewal = setTimeout(() => {
    void connect(socket).catch(() => {
      if (!closing && socket === ws) rotate(socket, 30000);
    });
  }, delay);
}

// Keep the current connection usable through ticket creation, config checks and subscription setup.
// IDs are process-wide. Late unary replies can finish on the retired socket, but its chunks are ignored.
async function connect(previous?: WebSocket) {
  const nextOrigin = readOrigin(binding.home);
  check(!previous || origin === nextOrigin);
  origin = nextOrigin;
  const advertised = await http("/.well-known/t3/environment", true);
  verifyEnvironment(advertised);
  if (closing || ws !== previous) throw offline();
  const pending = issue();
  issuing.add(pending);
  const session = await pending.finally(() => issuing.delete(pending));
  if (closing) throw offline(); // shutdown owns all leases, including late CLI results
  if (ws !== previous) {
    await revoke(session.sessionId);
    throw offline();
  }
  let candidate: WebSocket | undefined;
  try {
    const projects = await http("/api/projects", false, session.token);
    check(
      projects.projects.some(
        (p: any) => p.id === binding.projectId && p.workspaceRoot === binding.workspaceRoot && !p.archivedAt && !p.deletedAt,
      ),
    );
    const { ticket } = await http("/api/auth/websocket-ticket/rpc", false, session.token);
    if (closing || ws !== previous) throw offline();
    const socket = (candidate = new WebSocket(
      origin.replace(/^http:/, "ws:") + "/ws?orchestrationProtocol=2&wsTicket=" + encodeURIComponent(ticket),
    ));
    let frames = Promise.resolve();
    socket.onmessage = (e) => {
      if (socket === ws) lastFrame = Date.now();
      frames = frames.then(() => frame(socket, e.data)).catch(() => socket.close());
    };
    socket.onclose = () => {
      if (socket === ws && ready) schedule();
      else
        for (const [id, c] of calls)
          if (c.socket === socket) {
            calls.delete(id);
            c.reject(offline());
          }
    };
    await once(socket, "open", { signal: AbortSignal.timeout(10000) });
    const { environment } = await rpc("server.getConfig", {}, socket);
    verifyEnvironment(environment);
    if (!previous)
      for (const s of subs.values()) {
        try {
          verifySnapshot(s.threadId, await http(base(s.threadId) + "/bounded", false, session.token));
        } catch (e: any) {
          if (e.code !== "missing" && e.code !== "conflict") throw e;
          await end(s, e);
        }
      }
    if (closing || ws !== previous || socket.readyState !== WebSocket.OPEN) throw offline();
    // No await between capturing the applied cursors and cutover.
    const replacements = Array.from(subs.values(), (s) => ({ ...s }));
    for (const s of replacements) subscribe(s, socket);
    streams.clear();
    for (const s of replacements) register(s);
    ws = socket;
    token = session.token;
    const previousContext = inlineMessageContext;
    inlineMessageContext = (advertised.capabilities?.inlineMessageContext ?? advertised.inlineMessageContext) === true;
    lastFrame = Date.now();
    ready = true;
    retry = 0;
    rotate(socket);
    if (!previous || previousContext !== inlineMessageContext)
      await write({ v: 1, event: "link", state: "up", inlineMessageContext });
    const retired = [...leases.keys()].filter((id) => id !== session.sessionId);
    const retire = () => {
      if (previous && [...calls.values()].some((c) => c.socket === previous)) {
        setTimeout(retire, 100);
        return;
      }
      previous?.close();
      for (const id of retired) if (leases.has(id)) void revoke(id);
    };
    retire();
    return environment.serverVersion;
  } catch (e) {
    candidate?.close();
    if (!closing && leases.has(session.sessionId)) await revoke(session.sessionId);
    throw e;
  }
}
function heartbeat() {
  setInterval(() => {
    if (!ready) return;
    if (Date.now() - lastFrame > 15000 || ws?.readyState !== WebSocket.OPEN) schedule();
    else send({ _tag: "Ping" });
  }, 5000).unref();
}

const uploads = new Map<string, Attachment>();
const safeName = (x: unknown): x is string =>
  typeof x === "string" && x.length > 0 && x.length <= 255 && !/[/\\\0\r\n]/.test(x) && x !== "." && x !== "..";
async function discard(id: unknown) {
  check(typeof id === "string" && uploads.has(id));
  await rpc("attachments.delete", { attachmentId: id });
  uploads.delete(id);
  return {};
}
async function upload({ file, type, name, mimeType }: Args) {
  check(
    safeName(file) &&
      safeName(name) &&
      (type === "image" || type === "file") &&
      typeof mimeType === "string" &&
      /^[\w.+-]+\/[\w.+-]+$/.test(mimeType) &&
      mimeType.length <= 100,
  );
  if (type === "image") check(/^image\/(png|gif|jpeg|webp)$/.test(mimeType));
  const path = binding.pendingDir + "/" + file;
  check(realpathSync(path) === path);
  const stat = lstatSync(path);
  check(stat.isFile() && stat.size > 0 && stat.size <= (type === "image" ? 10 : 50) * 1024 * 1024);
  const bytes = readFileSync(path);
  check(bytes.length === stat.size);
  const data = { type, name, mimeType, sizeBytes: bytes.length } as const;
  const { attachmentId: id, relativeUrl } = await rpc("attachments.createUploadUrl", data);
  check(typeof id === "string" && /^[\w-]{1,128}$/.test(id));
  const attachment = { ...data, id };
  uploads.set(id, attachment);
  try {
    check(
      typeof relativeUrl === "string" && /^\/api\/attachments\/upload\/[\w.-]+$/.test(relativeUrl) && !/\/\.{1,2}$/.test(relativeUrl),
    );
    const url = new URL(relativeUrl, origin);
    check(url.origin === origin && url.pathname === relativeUrl);
    const result = await fetch(url.href, {
      method: "POST",
      body: bytes,
      headers: { "Content-Type": mimeType },
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    if (result.status !== 204) throw offline();
    return attachment;
  } catch (e) {
    await discard(id).catch(() => {});
    throw e;
  }
}
// Only recover pending IDs journaled by this profile. Never permit deletion of claimed thread files.
function recoverUploads(ids: Set<string>) {
  const path = binding.indexPath;
  check(realpathSync(path) === path);
  const index = JSON.parse(readFileSync(path, "utf8"));
  check(index.profile === binding.profile && index.projectId === binding.projectId && index.environmentId === binding.environmentId);
  for (const paper of Object.values(index.papers) as any[]) {
    const p = paper.pending?.payload;
    for (const a of p?.initialMessage?.attachments ?? p?.attachments ?? []) if (ids.has(a.id)) uploads.set(a.id, a);
  }
}
function validateContext(text: string, context: MessageContext) {
  check(inlineMessageContext && context?.version === 1 && Array.isArray(context.records) && context.records.length <= 50);
  const refs = new Set<string>();
  function collect(part: string) {
    for (const m of part.matchAll(/\[[^\[\]\r\n]+\]\(t3-context:\/\/v1\/zotero\/([\w-]+)\)/g)) refs.add(m[1]!);
  }
  let start = 0;
  for (const fence of codeFences(text)) {
    collect(text.slice(start, fence.start));
    start = fence.end;
  }
  collect(text.slice(start));
  for (const r of context.records) {
    check(r?.version === 1 && r.kind === "zotero" && typeof r.label === "string" && refs.delete(r.contextId));
    check(r.payload && typeof r.payload === "object" && !Array.isArray(r.payload));
    check(contextFits(r.payload));
  }
  return context;
}
function message(m: any) {
  check(
    typeof m?.text === "string" &&
      m.text.trim() &&
      m.text.length <= 120000 &&
      Array.isArray(m.attachments) &&
      m.attachments.length <= 100,
  );
  const missing = new Set<string>(m.attachments.map((a: Attachment) => a.id).filter((id: string) => !uploads.has(id)));
  if (missing.size) recoverUploads(missing);
  let total = 0;
  const attachments = m.attachments.map((a: Attachment) => {
    const owned = uploads.get(a.id);
    check(owned && owned.type === a.type && owned.name === a.name && owned.sizeBytes === a.sizeBytes && owned.mimeType === a.mimeType);
    if (a.type === "image") total += a.sizeBytes;
    check(total <= 80 * 1024 * 1024);
    return owned;
  });
  return {
    messageId: uuid(m.messageId), text: m.text, attachments,
    ...(m.context === undefined ? {} : { context: validateContext(m.text, m.context) }),
  };
}
async function selection(t: Target, runtimeMode = binding.runtimeMode) {
  const p = forMode(await config(), runtimeMode).find((p) => p.available && p.instanceId === t?.instanceId);
  const m = p?.models.find((m) => m.slug === t.model);
  check(p && m);
  if (t.options?.length) {
    const o = t.options[0]!;
    check(t.options.length === 1 && m.effort?.id === o.id && m.effort.choices.some((c) => c.id === o.value));
    return { instanceId: p.instanceId, model: m.slug, options: [{ id: o.id, value: o.value }] };
  }
  return { instanceId: p.instanceId, model: m.slug };
}
async function config() {
  const c = await rpc("server.getConfig", {});
  verifyEnvironment(c.environment);
  return providers(c);
}
const assetLimit = 15 * 1024 * 1024;
const imageType = /^image\/(png|jpeg|webp)$/;
function localPicture(path: string) {
  const roots = [binding.workspaceRoot];
  if (binding.profile === "main") {
    roots.push(binding.home + "/.codex-t3/generated_images", binding.home + "/.codex/generated_images");
  }
  // Accept loose pictures in macOS scratch space, without opening up its directory trees.
  const temp = binding.profile === "main" && /^\/(?:private\/)?tmp\/[^/]+$/.test(path);
  if (temp && path.startsWith("/tmp/") && realpathSync("/tmp") === "/private/tmp") path = "/private" + path;
  const root = temp ? path.slice(0, path.lastIndexOf("/")) : roots.find(dir => path.startsWith(dir + "/"));
  check(root && !path.slice(root.length + 1).split("/").some(s => s.startsWith(".")));
  check(realpathSync(path) === path && lstatSync(path).isFile());
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    const svg = /\.svg$/i.test(path);
    if (temp) check(!svg && stat.uid === process.getuid?.() && stat.nlink === 1);
    check(stat.isFile() && stat.size > 0 && stat.size <= (svg ? 300_000 : assetLimit));
    const bytes = Buffer.alloc(stat.size);
    check(readSync(fd, bytes) === stat.size);
    if (svg) return { mime: "image/svg+xml", data: bytes.toString("utf8") };
    const mime = bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ? "image/png"
      : bytes.subarray(0, 3).toString("hex") === "ffd8ff" ? "image/jpeg"
      : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP" ? "image/webp" : null;
    check(mime);
    return { mime, data: bytes.toString("base64") };
  } finally { closeSync(fd); }
}
async function visual(threadId: string, { attachmentId, path }: Args) {
  const key = path ?? attachmentId;
  check(typeof key === "string");
  if (!verified.get(threadId)?.has(key)) await snapshot(threadId);
  const file = verified.get(threadId)?.get(key);
  if (!file) throw fault("missing", "Visual unavailable");
  if (file.type === "local") {
    check(path === file.path);
    return localPicture(file.path);
  }
  check(attachmentId === file.id && safeName(file.name));
  if (file.type === "image") check(imageType.test(file.mimeType) && file.sizeBytes <= assetLimit);
  else check(file.mimeType === "text/html");
  return download(file);
}
async function asset(threadId: string, { attachmentId, fileName, mimeType }: Args) {
  check(typeof attachmentId === "string" && safeName(fileName) && typeof mimeType === "string" && imageType.test(mimeType));
  if (!verified.get(threadId)?.has(attachmentId)) await snapshot(threadId);
  const file = verified.get(threadId)?.get(attachmentId);
  if (!file) throw fault("missing", "T3 image unavailable");
  check(file.type === "image" && file.name === fileName && file.mimeType === mimeType && file.sizeBytes <= assetLimit);
  return download(file);
}
async function download({ id: attachmentId, name: fileName, mimeType }: Attachment) {
  const limit = mimeType === "text/html" ? 1024 * 1024 : assetLimit;
  for (let attempt = 0; attempt < 2; attempt++) {
    const { relativeUrl } = await rpc("assets.createUrl", {
      resource: { _tag: "attachment", attachmentId, fileName, mimeType, disposition: "inline" },
    });
    check(typeof relativeUrl === "string" && relativeUrl.startsWith("/api/assets/"));
    const url = new URL(relativeUrl, origin);
    check(url.origin === origin && url.pathname.startsWith("/api/assets/"));
    const res = await fetch(url.href, { redirect: "error", signal: AbortSignal.timeout(15000) });
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status !== 404) throw offline();
      continue;
    }
    const mime = res.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
    if (mime !== mimeType || Number(res.headers.get("Content-Length")) > limit) {
      await res.body?.cancel();
      throw fault("invalid", "Invalid T3 image");
    }
    check(res.body);
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw fault("too_large", "T3 visual exceeds size limit");
      }
      chunks.push(value);
    }
    check(size > 0);
    const body = Buffer.concat(chunks, size);
    return { mime, data: body.toString(mime === "text/html" ? "utf8" : "base64") };
  }
  throw fault("missing", "T3 image unavailable");
}
async function operate({ op, id, args: a }: Request) {
  if (op === "hello") {
    if (started) throw fault("conflict", "T3 bridge already configured");
    const candidate = validateBridgeConfig(a);
    if (T3_TRIAL_LOCKED) {
      check(TRIAL_BUILD_CONFIG && candidate.profile === "trial");
      check(Object.entries(validateBridgeConfig(TRIAL_BUILD_CONFIG)).every(([k, v]) => a[k] === v));
    } else check(candidate.profile === "main");
    binding = Object.freeze(candidate);
    heartbeat();
    started = true;
    return { serverVersion: await connect(), protocol: 2, inlineMessageContext };
  }
  if (op === "unsubscribe") {
    const s = subs.get(String(a.subscriptionId));
    if (s) {
      if (s.rpcId && streams.has(s.rpcId)) send({ _tag: "Interrupt", requestId: s.rpcId });
      await end(s);
    }
    return {};
  }
  if (!ready) {
    throw offline();
  }
  if (op === "config") return config();
  if (op === "upload") return upload(a);
  if (op === "discard") {
    check(typeof a.attachmentId === "string");
    if (!uploads.has(a.attachmentId)) recoverUploads(new Set([a.attachmentId]));
    return discard(a.attachmentId);
  }
  const threadId = uuid(a.threadId);
  if (op === "snapshot") return snapshot(threadId, a.paged === true);
  if (op === "launch") {
    check(a.projectId === binding.projectId && typeof a.title === "string");
    // A repeated launch may address an existing thread. Check its owner before presenting a receipt.
    const existing = await snapshot(threadId).catch((e) => {
      if (e.code !== "missing") throw e;
    });
    check(!existing?.projection.thread.archivedAt);
    let runtimeMode = binding.runtimeMode;
    if (a.runtimeMode !== undefined && a.runtimeMode !== runtimeMode) {
      check(binding.profile === "main" && chatMode(a.runtimeMode));
      runtimeMode = a.runtimeMode;
    }
    const modelSelection = await selection(a.modelSelection as Target, runtimeMode);
    const initialMessage = message(a.initialMessage);
    const result = await rpc("orchestration.launchThread", {
      commandId: uuid(a.commandId),
      threadId,
      projectId: binding.projectId,
      title: a.title,
      generateTitle: false,
      modelSelection,
      runtimeMode,
      interactionMode: "default",
      workspaceStrategy: { type: "root" },
      initialMessage,
    });
    check(result.threadId === threadId);
    verifySnapshot(threadId, result);
    for (const a of initialMessage.attachments) uploads.delete(a.id);
    return result;
  }
  if (op === "asset") return asset(threadId, a);
  if (op === "visual") return visual(threadId, a);
  if (!verified.has(threadId)) await snapshot(threadId);
  if (op === "history") {
    check(typeof a.cursor === "string" && a.cursor);
    const page = await http(base(threadId) + "/history?cursor=" + encodeURIComponent(a.cursor));
    indexImages(threadId, page);
    return page;
  }
  if (op === "detail") {
    check(typeof a.itemId === "string" && a.itemId);
    return rpc("orchestration.getTurnItem", { threadId, itemId: a.itemId });
  }
  if (op === "subscribe") {
    check(Number.isSafeInteger(a.afterSequence) && Number(a.afterSequence) >= 0 && !subs.has(id));
    subscribe({ id, threadId, cursor: Number(a.afterSequence), deltas: a.acceptTextDeltas !== false });
    return { subscriptionId: id };
  }
  check(op === "dispatch");
  const { type } = a,
    common = { type, threadId, commandId: uuid(a.commandId) };
  let command: Args;
  if (type === "message.dispatch") {
    const p = (await snapshot(threadId)).projection;
    check(!p.thread.archivedAt);
    const selected = p.thread.modelSelection;
    if (a.expected && !sameTarget(a.expected as Target, selected)) throw fault("conflict", "Selection changed in T3");
    check(
      forMode(await config(), p.thread.runtimeMode ?? binding.runtimeMode).some(
        (choice) =>
          choice.available && choice.instanceId === selected.instanceId && choice.models.some((m) => m.slug === selected.model),
      ),
    );
    command = { ...common, ...message(a), createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" } };
  } else if (type === "thread.model-selection.set" || type === "thread.runtime-mode.set") {
    const p = (await snapshot(threadId)).projection;
    if (
      p.thread.archivedAt ||
      p.runtimeRequests?.some((r: any) => r.status === "pending") ||
      p.runs.some((r: any) => ["queued", "preparing", "starting", "running", "waiting"].includes(r.status))
    )
      throw fault("conflict", "Thread changed in T3");
    if (type === "thread.runtime-mode.set") {
      check(binding.profile === "main" && chatMode(a.runtimeMode));
      if (!a.expected || a.expected !== p.thread.runtimeMode) throw fault("conflict", "Permissions changed in T3");
      check(forMode(await config(), a.runtimeMode).some(c => c.available && c.instanceId === p.thread.modelSelection.instanceId));
      command = { ...common, runtimeMode: a.runtimeMode };
    } else {
      if (a.expected && !sameTarget(a.expected as Target, p.thread.modelSelection)) throw fault("conflict", "Selection changed in T3");
      command = { ...common, modelSelection: await selection(a.modelSelection as Target, p.thread.runtimeMode) };
    }
  } else if (type === "runtime-request.respond" || type === "thread.user-input.dismiss") {
    const p = (await snapshot(threadId)).projection;
    const row = p.visibleTurnItems.find(
      (r: any) =>
        r.sourceThreadId === threadId &&
        r.item.requestId === a.requestId &&
        ["approval_request", "user_input_request"].includes(r.item.type),
    );
    if (!row || p.thread.archivedAt) throw fault("conflict", "Request changed in T3");
    const value = type === "thread.user-input.dismiss" ? { dismiss: true as const } : (a as unknown as Answer);
    command = { ...common, ...response(requestCard(p, row, ""), value) };
  } else if (type === "run.interrupt" || type === "queued-run.cancel") {
    // Run IDs are opaque (for example run:thread:<T>:ordinal:3). Keep Stop scoped to a live run of T.
    const run = (await snapshot(threadId)).projection.runs.find((r: any) => r.id === a.runId);
    check(
      run &&
        (type === "queued-run.cancel"
          ? run.status === "queued"
          : ["preparing", "starting", "running", "waiting"].includes(run.status)),
    );
    command =
      type === "run.interrupt"
        ? { ...common, runId: run.id, reason: "Reader stopped this run", holdQueue: true }
        : { ...common, runId: run.id };
  } else if (type === "checkpoint.rollback") {
    const p = (await snapshot(threadId)).projection;
    if (
      p.thread.archivedAt ||
      p.runs.some((r: any) => ["queued", "preparing", "starting", "running", "waiting"].includes(r.status)) ||
      p.runtimeRequests?.some((r: any) => r.status === "pending")
    )
      throw fault("conflict", "Thread changed in T3");
    const cp = p.checkpoints?.find((c: any) => c.id === a.checkpointId);
    const scope = cp && p.checkpointScopes?.find((s: any) => s.id === cp.scopeId);
    if (
      !cp ||
      !scope ||
      scope.id !== a.scopeId ||
      typeof scope.repositoryPath === "string" ||
      !["ready", "missing", "error"].includes(cp.status)
    )
      throw fault("conflict", "Checkpoint unavailable in T3");
    // Hardcode restoreFiles: false — Zotero Agent only rewinds conversation state, never workspace files.
    command = { ...common, scopeId: scope.id, checkpointId: cp.id, restoreFiles: false };
  } else throw fault("unsupported", "Unsupported T3 command");
  const result = await rpc("orchestration.dispatchCommand", command);
  if (type === "message.dispatch") for (const a of command.attachments as Attachment[]) uploads.delete(a.id);
  return result;
}

let discoveryWork: Promise<unknown> | undefined;
let shutdownWork: Promise<void> | undefined;
function shutdown() {
  return (shutdownWork ??= (async () => {
    closing = true;
    disconnect();
    await discoveryWork?.catch(() => {});
    await Promise.allSettled(issuing);
    await Promise.all(Array.from(leases.keys(), revoke));
  })());
}
async function handle(line: string) {
  let r: Request;
  try {
    r = request(line);
  } catch {
    await shutdown();
    process.exit(1);
  }
  try {
    if (r.op === "close") {
      await shutdown();
      await write({ v: 1, id: r.id, ok: true, result: {} });
      process.exit(leases.size ? 1 : 0);
    }
    const result = await operate(r);
    await write({ v: 1, id: r.id, ok: true, result });
  } catch (e) {
    await write({ v: 1, id: r.id, ok: false, error: sanitize(e) });
  }
}
async function stop() {
  await shutdown();
  process.exit(leases.size ? 1 : 0);
}
process.on("SIGTERM", stop).on("SIGINT", stop);
process.stdout.on("error", stop);
process.on("uncaughtException", stop).on("unhandledRejection", stop);
function readOrigin(home: string) {
  return runtimeOrigin(JSON.parse(readFileSync(home + "/.t3/userdata/server-runtime.json", "utf8")));
}

async function discover(line: string) {
  let request;
  try { request = JSON.parse(line); }
  catch { throw fault("invalid", "Invalid discovery request"); }
  check(!T3_TRIAL_LOCKED && request?.v === 1 && request.op === "discover");
  const bin = absolutePath(request.t3Bin);
  origin = readOrigin(absolutePath(request.home));
  const environment = validateEnvironment(await http("/.well-known/t3/environment", true));
  if (closing) throw offline();
  const session = JSON.parse(await cli(bin, "issue", "--scope", "orchestration:read", "--ttl", "5m",
    "--label", "zotero-agent-discovery", "--json"));
  check(typeof session?.sessionId === "string" && session.sessionId);
  try {
    check(typeof session.token === "string" && session.token);
    const { projects } = await http("/api/projects", false, session.token);
    check(Array.isArray(projects));
    return { ...environment, projects: projects.flatMap(p => {
      if (!p || p.archivedAt || p.deletedAt) return [];
      try { return [projectSummary(p)]; } catch { return []; }
    }) };
  } finally {
    await cli(bin, "revoke", session.sessionId);
  }
}

async function oneShot(line?: string) {
  let result;
  try {
    if (!line) throw fault("invalid", "Invalid discovery request");
    discoveryWork = discover(line);
    result = { v: 1, ok: true, result: await discoveryWork };
  } catch (e) {
    result = { v: 1, ok: false, error: sanitize(e) };
  }
  if (!process.stdout.write(JSON.stringify(result) + "\n")) await once(process.stdout, "drain");
  process.exit(0);
}

async function main() {
  const discovering = process.argv.includes("--discover");
  let parts: Buffer[] = [],
    length = 0;
  for await (const chunk of process.stdin) {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end < 0 ? undefined : end);
      length += part.length;
      if (discovering && length > 16384) return oneShot();
      if (length >= MAX_LINE) return stop();
      parts.push(part);
      if (end < 0) break;
      const line = Buffer.concat(parts).toString("utf8");
      if (discovering) return oneShot(line);
      void handle(line);
      parts = [];
      length = 0;
      start = end + 1;
    }
  }
  if (discovering) return oneShot();
  await stop();
}
void main();
