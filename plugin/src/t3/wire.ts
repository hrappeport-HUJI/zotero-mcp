import type { ProviderChoice, Target } from "./contracts.ts";
import type { T3RuntimeMode, T3Settings, T3ProjectSummary } from "../types.ts";
export type { T3RuntimeMode } from "../types.ts";

export interface T3BridgeConfig {
  profile: "main" | "trial";
  profileDir: string;
  dataDir: string;
  storageDir: string;
  pendingDir: string;
  indexPath: string;
  port: number;
  projectId: string;
  projectName?: string;
  environmentId: string;
  workspaceRoot: string;
  home: string;
  t3Bin: string;
  runtimeMode: T3RuntimeMode;
  sessionLabel: string;
}
export interface T3RuntimeConfig extends T3BridgeConfig {
  nodePath: string;
  zoteroCliBin: string;
  cliWrapperPath: string;
  notebook: T3NotebookConfig | null;
}
export interface T3NotebookConfig {
  root: string;
  vault: string;
  dirs: string[];
  reviewDir?: string;
}
declare const __T3_PROFILE__: "main" | "trial" | undefined;
declare const __T3_TRIAL_CONFIG__: T3RuntimeConfig | null | undefined;
export const T3_TRIAL_LOCKED: boolean = typeof __T3_PROFILE__ !== "undefined"
  ? __T3_PROFILE__ === "trial" : typeof process !== "undefined" && process.env?.ZMC_T3_PROFILE === "trial";
export const TRIAL_BUILD_CONFIG = T3_TRIAL_LOCKED && typeof __T3_TRIAL_CONFIG__ !== "undefined" ? __T3_TRIAL_CONFIG__ : null;

const unsafe = /[\x00-\x1f\x7f-\x9f\\]/;
export function absolutePath(path: unknown): string {
  check(typeof path === "string" && path.startsWith("/") && !unsafe.test(path) &&
    path.slice(1).split("/").every(part => part && part !== "." && part !== ".."));
  return path;
}
export function validateNotebookConfig(raw: unknown): T3NotebookConfig | null {
  if (raw === null) return null;
  const nb = raw as T3NotebookConfig;
  check(object(nb) && typeof nb.vault === "string" && nb.vault.trim() && !unsafe.test(nb.vault) && !nb.vault.includes("/"));
  absolutePath(nb.root);
  check(Array.isArray(nb.dirs));
  for (const dir of [...nb.dirs, nb.reviewDir === undefined ? "Review" : nb.reviewDir]) {
    check(typeof dir === "string" && dir.split("/").every(part => part && !part.startsWith(".")) && !unsafe.test(dir));
  }
  return nb;
}
export const chatMode = (value: unknown): value is Exclude<T3RuntimeMode, "full-access"> =>
  value === "approval-required" || value === "auto-accept-edits" || value === "auto";
function mode(value: unknown): asserts value is T3RuntimeMode {
  check(chatMode(value) || value === "full-access");
}
export function forMode(providers: readonly ProviderChoice[], mode: string) {
  return providers.map(p => p.available && p.supportedRuntimeModes && !p.supportedRuntimeModes.includes(mode)
    ? { ...p, available: false, unavailableReason: "Permission mode unavailable" } : p);
}
function validProjectName(name: unknown): name is string {
  return typeof name === "string" && !!name.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(name);
}
export function normalizedT3(s?: T3Settings): T3Settings | undefined {
  try {
    if (!s || typeof s.enabled !== "boolean") return;
    uuid(s.projectId);
    uuid(s.environmentId);
    absolutePath(s.workspaceRoot);
    mode(s.runtimeMode);
    if (s.notebookRoot !== undefined && s.notebookRoot !== "") absolutePath(s.notebookRoot);
    const { enabled, environmentId, projectId, workspaceRoot, runtimeMode, notebookRoot, projectName } = s;
    return { enabled, environmentId, projectId, workspaceRoot, runtimeMode,
      ...(validProjectName(projectName) && { projectName }), ...(notebookRoot && { notebookRoot }) };
  } catch { return; }
}
function validPort(port: number) {
  check(Number.isInteger(port) && port > 0 && port <= 65535);
}
export function runtimeOrigin(runtime: any): string {
  validPort(runtime?.port);
  check(runtime.host === "127.0.0.1" && runtime.origin === "http://127.0.0.1:" + runtime.port);
  return runtime.origin;
}
export function validateEnvironment(env: any) {
  if (env?.orchestrationProtocolVersion !== 2 || typeof env.serverVersion !== "string" || !/^0\.1\.\d+$/.test(env.serverVersion))
    throw fault("unsupported", "T3 version not validated for Zotero Agent");
  return { environmentId: uuid(env.environmentId), serverVersion: env.serverVersion as string };
}
export function projectSummary(p: any): T3ProjectSummary {
  const name = p?.title ?? p?.name;
  check(validProjectName(name));
  return { id: uuid(p.id), name, workspaceRoot: absolutePath(p.workspaceRoot) };
}
// Construct an explicit allowlist so the CLI path and notebook never cross IPC.
export function validateBridgeConfig(raw: unknown): T3BridgeConfig {
  check(object(raw));
  const c = raw as T3RuntimeConfig;
  const { profile, port, runtimeMode, sessionLabel } = c;
  check(profile === "main" || profile === "trial");
  validPort(port);
  mode(runtimeMode);
  check(typeof sessionLabel === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(sessionLabel));
  if (profile === "trial") check(port === 23217 && runtimeMode === "approval-required" && (c.notebook === undefined || c.notebook === null));
  const storageDir = absolutePath(c.storageDir);
  check(c.indexPath === storageDir + "/t3-papers.json" && c.pendingDir === storageDir + "/t3-pending");
  return {
    profile, port, runtimeMode, sessionLabel, storageDir, indexPath: c.indexPath, pendingDir: c.pendingDir,
    profileDir: absolutePath(c.profileDir), dataDir: absolutePath(c.dataDir), home: absolutePath(c.home),
    t3Bin: absolutePath(c.t3Bin), workspaceRoot: absolutePath(c.workspaceRoot),
    projectId: uuid(c.projectId), environmentId: uuid(c.environmentId),
    ...(validProjectName(c.projectName) && { projectName: c.projectName }),
  };
}
export const MAX_LINE = 32 * 1024 * 1024;
export const CONTEXT_RECORD_LIMIT = 60_000;
export function contextFits(payload: object, encoder = new TextEncoder()) {
  return encoder.encode(JSON.stringify(payload)).byteLength <= CONTEXT_RECORD_LIMIT;
}
export interface ContextRecord {
  version: 1;
  contextId: string;
  kind: "zotero";
  label: string;
  payload: Record<string, unknown>;
}
export interface MessageContext {
  version: 1;
  records: ContextRecord[];
}

/** Only the reader's words belong in the visible message. The full context travels separately. */
export function formatVisibleQuotes(
  chips: readonly { kind: string; text?: string; ref?: { pageLabel?: string; pageIndex?: number } }[],
): string {
  const quotes: string[] = [];
  for (const { kind, text, ref } of chips) {
    if ((kind !== "selection" && kind !== "annotation") || !text?.trim()) continue;
    let body = text.trim().replace(/\r\n?/g, "\n");
    if (body.length > 1500) body = body.slice(0, 1500).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "…";
    const page = ref?.pageLabel?.trim().replace(/\s+/g, " ") || (ref?.pageIndex != null ? String(ref.pageIndex + 1) : "");
    const lines = body.split("\n");
    const suffix = !page ? "" : lines.length === 1 ? " *(p. " + page + ")*" : "\n>\n> — *p. " + page + "*";
    quotes.push("> " + lines.join("\n> ") + suffix);
  }
  return quotes.join("\n\n");
}

export const ops = [
  "hello",
  "config",
  "snapshot",
  "history",
  "detail",
  "subscribe",
  "unsubscribe",
  "launch",
  "dispatch",
  "upload",
  "discard",
  "asset",
  "visual",
  "close",
] as const;
export type Op = (typeof ops)[number];
export type Args = Record<string, unknown>;
export type Request = { v: 1; id: string; op: Op; args: Args };
export type Fault = {
  code: "offline" | "invalid" | "unsupported" | "too_large" | "missing" | "conflict";
  message: string;
  retryable: boolean;
};
export type Link = { v: 1; event: "link"; state: "up" | "down" | "retrying"; retryAt?: number; inlineMessageContext?: boolean };
export type Stream =
  | { v: 1; event: "chunk"; subscriptionId: string; values: unknown[] }
  | { v: 1; event: "end"; subscriptionId: string; error?: Fault };
export type Reply = Link | Stream | { v: 1; id: string; ok: true; result: unknown } | { v: 1; id: string; ok: false; error: Fault };

export function fault(code: Fault["code"], message: string): Fault {
  return { code, message, retryable: code === "offline" };
}
export const offline = () => fault("offline", "T3 disconnected");
export function check(ok: unknown): asserts ok {
  if (!ok) throw fault("invalid", "Invalid T3 record");
}
export function uuid(value: unknown): string {
  check(typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value));
  return value;
}
function size(line: string) {
  if (line.length >= MAX_LINE || (line.length * 3 >= MAX_LINE && new TextEncoder().encode(line).byteLength >= MAX_LINE))
    throw fault("too_large", "T3 record exceeds 32 MiB");
}
export function encode(record: Request | Reply): string {
  const line = JSON.stringify(record);
  size(line);
  return line + "\n";
}
const object = (x: unknown) => !!x && typeof x === "object" && !Array.isArray(x);
const id = (x: unknown) => typeof x === "string" && /^[0-9]{1,16}$/.test(x);
function parse(line: string) {
  if (line.endsWith("\n")) line = line.slice(0, -1);
  size(line);
  try {
    const x = JSON.parse(line);
    check(x?.v === 1 && !/[\r\n]/.test(line) && !("b" in x));
    return x;
  } catch {
    throw fault("invalid", "Malformed IPC record");
  }
}
export function request(line: string): Request {
  const x = parse(line);
  check(id(x.id) && ops.includes(x.op) && object(x.args) && !("event" in x));
  return x;
}
export function reply(line: string): Reply {
  const x = parse(line);
  if ("error" in x)
    check(typeof x.error?.code === "string" && typeof x.error.message === "string" && typeof x.error.retryable === "boolean");
  if (!("event" in x)) check(id(x.id) && (x.ok === true ? "result" in x : x.ok === false && !!x.error));
  else if (x.event === "link")
    check(["up", "down", "retrying"].includes(x.state) && (x.retryAt === undefined || Number.isFinite(x.retryAt)));
  else check(id(x.subscriptionId) && (x.event === "end" || (x.event === "chunk" && Array.isArray(x.values) && x.values.length)));
  return x;
}

export interface Attachment {
  type: "image" | "file";
  name: string;
  id: string;
  sizeBytes: number;
  mimeType: string;
}
export function pngFile(file: unknown) {
  check(typeof file === "string" && file.endsWith(".png"));
  return uuid(file.slice(0, -4)) + ".png";
}

export function sameTarget(a: Target | null, b: Target | null) {
  return (
    !!a &&
    !!b &&
    a.instanceId === b.instanceId &&
    a.model === b.model &&
    (a.options?.length ?? 0) === (b.options?.length ?? 0) &&
    (a.options ?? []).every((o) => b.options?.some((x) => x.id === o.id && x.value === o.value))
  );
}

// Treat an example inside a longer Markdown fence as inert, including while it streams.
export function* codeFences(text: string) {
  let open: { start: number; body: number; marker: string; info: string } | undefined;
  // Models sometimes place the fence directly against a disclosure tag.
  for (const line of text.matchAll(/(?:^|(?<=<\/summary>|<details>)) {0,3}(`{3,}|~{3,})([^\n]*)/gim)) {
    const marker = line[1]!, info = line[2]!.trim();
    if (!open) {
      if (marker[0] === "`" && info.includes("`")) continue;
      open = { start: line.index, body: line.index + line[0].length, marker, info };
    } else if (marker.startsWith(open.marker)) {
      const adjacent = (open.info === "za-marks" || open.info === "za-note") && /^<\/details\s*>/i.test(info);
      if (info && !adjacent) continue;
      const end = line.index + (adjacent ? line[0].indexOf("<") : line[0].length);
      yield { ...open, end, close: line.index };
      open = undefined;
    }
  }
  if (open) yield { ...open, end: text.length, close: undefined };
}
