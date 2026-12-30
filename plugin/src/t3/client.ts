import type { T3DiscoveryResult, ContextChip, Proc, Spawner, ZoteroRef } from "../types.ts";
import type {
  Answer,
  AttachmentImage,
  FigureCandidate,
  MarkResult,
  Correction,
  Target,
  BackgroundRow,
  ContractError,
  Draft,
  Intent,
  PaperHandle,
  PaperKey,
  ProviderChoice,
  ReadingPort,
  ReadingView,
} from "./contracts.ts";
import {
  chatMode,
  forMode,
  sameTarget,
  type T3RuntimeMode,
  type Attachment,
  type MessageContext,
  type T3RuntimeConfig,
  validateBridgeConfig, check, absolutePath, projectSummary, uuid, fault, MAX_LINE,
  encode,
  formatVisibleQuotes,
  offline,
  reply,
  type Args,
  type Link,
  type Op,
  type Stream,
} from "./wire.ts";
import { Papers, imageMime, type Files, type Origin, type Paper, type Pending } from "./papers.ts";
import {
  applyMark,
  belongs,
  linkIntent,
  pairId,
  reconcileAnchor,
  recoverUndo,
  recoverWrite,
  type Proposal,
  relink,
  type NativeMarks,
  type Skip,
} from "./marks.ts";
import { response } from "./requests.ts";
import { handoffs, sourceKey, restored, updateMissing } from "./handoffs.ts";
import { appendDelta, claims, confirmed, imageSlots, pendingText, project, rewindTarget, type Page, type Snapshot } from "./projection.ts";

declare const __T3_BRIDGE_SOURCE__: string;
declare const __T3_BRIDGE_HASH__: string;
export const bridgeEnv = (home: string) => ({ HOME: absolutePath(home), PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" });

async function spawnBridge(spawner: Spawner, files: Pick<Files, "atomic" | "read">, node: string, home: string, base: string, ...args: string[]) {
  const path = absolutePath(base) + "/t3-bridge/bridge-" + __T3_BRIDGE_HASH__ + ".cjs";
  const source = __T3_BRIDGE_SOURCE__;
  await files.atomic(path, source);
  if ((await files.read(path)) !== source) throw offline();
  return spawner.spawn(absolutePath(node), [path, ...args], { cwd: base, env: bridgeEnv(home) }).catch(() => { throw offline(); });
}

export async function discoverT3(spawner: Spawner, files: Pick<Files, "atomic" | "read">,
  { nodePath, home, t3Bin, baseDataDir }: Pick<T3RuntimeConfig, "nodePath" | "home" | "t3Bin"> & { baseDataDir: string },
): Promise<T3DiscoveryResult> {
  absolutePath(t3Bin);
  const child = await spawnBridge(spawner, files, nodePath, home, baseDataDir, "--discover").catch(() => { throw offline(); });
  child.onStderr(() => {});
  return new Promise((resolve, reject) => {
    // Killing a timed-out discovery may leave its read-only lease until it expires after 5 minutes.
    const timer = setTimeout(() => { reject(offline()); void child.kill(); }, 55000);
    child.onStdoutLine(line => {
      clearTimeout(timer);
      try {
        check(line.length < MAX_LINE);
        const response = JSON.parse(line);
        check(response?.v === 1);
        if (response.ok === false) {
          const code = response.error?.code;
          check(["invalid", "unsupported", "offline", "missing", "conflict", "too_large"].includes(code));
          return reject(fault(code, "Could not discover T3 projects"));
        }
        const result = response.result;
        check(response.ok === true && Array.isArray(result?.projects) && /^0\.1\.\d+$/.test(result.serverVersion));
        resolve({ environmentId: uuid(result.environmentId), serverVersion: result.serverVersion, projects: result.projects.map(projectSummary) });
      } catch { reject(fault("invalid", "Invalid discovery response")); void child.kill(); }
    });
    // Gecko may observe exit before the last pipe read.
    void child.exited.then(async () => {
      await (child as Proc & { drained?: Promise<unknown> }).drained;
      clearTimeout(timer);
      reject(offline());
    });
    try { child.write(JSON.stringify({ v: 1, op: "discover", home, t3Bin }) + "\n"); }
    catch { clearTimeout(timer); void child.kill(); reject(offline()); }
  });
}

export interface Transport {
  inlineMessageContext?: boolean;
  call(op: Op, args?: Args, stream?: (event: Stream) => void): Promise<any>;
  onLink?: (link: Link) => void;
  close(): Promise<void>;
}
export const deadline = (op: Op) => (["hello", "launch", "dispatch", "upload", "asset", "visual"].includes(op) ? 90000 : 45000);
type Call = { resolve: (value: unknown) => void; reject: (e: unknown) => void };
export class Bridge implements Transport {
  inlineMessageContext = false;
  private proc?: Proc;
  private starting?: Promise<Proc>;
  private closed = false;
  private id = 0;
  private calls = new Map<string, Call>();
  private streams = new Map<string, (event: Stream) => void>();
  private spawn: () => Promise<Proc>;
  onLink?: (link: Link) => void;
  private hello: Args;
  constructor(config: T3RuntimeConfig, spawner: Spawner, files: Pick<Files, "atomic" | "read">, validate: () => Promise<void>) {
    this.hello = { ...validateBridgeConfig(config) };
    this.spawn = async () => {
      await validate();
      if (this.closed) throw offline();
      return spawnBridge(spawner, files, config.nodePath, config.home, config.storageDir);
    };
  }
  private failed(p: Proc) {
    if (p !== this.proc) return;
    this.proc = undefined;
    for (const c of this.calls.values()) c.reject(offline());
    this.calls.clear();
    this.streams.clear();
    if (!this.closed) this.onLink?.({ v: 1, event: "link", state: "down" });
  }
  private async start(): Promise<Proc> {
    const p = (this.proc = await this.spawn());
    p.onStderr(() => {}); // never forward raw child output
    p.onStdoutLine((line) => {
      if (this.proc !== p) return;
      try {
        const r = reply(line);
        if ("event" in r) {
          if (r.event === "link") {
            if (typeof r.inlineMessageContext === "boolean") this.inlineMessageContext = r.inlineMessageContext;
            this.onLink?.(r);
          } else {
            this.streams.get(r.subscriptionId)?.(r);
            if (r.event === "end") this.streams.delete(r.subscriptionId);
          }
        } else {
          const c = this.calls.get(r.id);
          this.calls.delete(r.id);
          if (r.ok) c?.resolve(r.result);
          else {
            this.streams.delete(r.id);
            c?.reject(r.error);
          }
        }
      } catch {
        this.failed(p);
        void p.kill();
      }
    });
    void p.exited.then(() => this.failed(p));
    if (this.closed) {
      this.failed(p);
      await p.kill();
      throw offline();
    }
    try {
      const hello = (await this.write(p, "hello", this.hello)) as { inlineMessageContext?: boolean };
      this.inlineMessageContext = hello.inlineMessageContext === true;
      return p;
    } catch (e) {
      this.failed(p);
      await p.kill();
      throw e;
    }
  }
  private write(p: Proc, op: Op, args: Args, stream?: (event: Stream) => void) {
    const id = String(++this.id);
    return new Promise<unknown>((resolve, reject) => {
      const line = encode({ v: 1, id, op, args });
      const timer = setTimeout(() => {
        this.failed(p);
        void p.kill();
      }, deadline(op));
      this.calls.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      if (stream) this.streams.set(id, stream);
      try {
        p.write(line);
      } catch {
        this.failed(p);
        void p.kill();
      }
    });
  }
  async call(op: Op, args: Args = {}, stream?: (event: Stream) => void) {
    if (this.closed) throw offline();
    if (!this.proc && !this.starting)
      this.starting = this.start().finally(() => {
        this.starting = undefined;
      });
    const p = await (this.starting ?? this.proc);
    if (!p || this.closed || this.proc !== p) throw offline();
    return this.write(p, op, args, stream);
  }
  async close() {
    this.closed = true;
    if (!this.proc) await this.starting?.catch(() => {});
    const p = this.proc;
    if (p) {
      try {
        await this.write(p, "close", {});
      } catch {
        await p.kill();
      }
      if ((await p.exited) !== 0) throw error("offline", "Check T3 session cleanup");
    }
  }
}

export type Host = {
  native?: NativeMarks;
  observe?(cb: () => void): () => void;
  resolve(ref: ZoteroRef): Origin;
  prefix(origin: Origin, intent: Intent): string;
  preparePaperContext?(
    origin: Origin,
    intent: Intent,
    session: { readonly metaSent: boolean; readonly sentPages: ReadonlyMap<string, ReadonlySet<number>> },
  ): Promise<{
    readonly payload: Record<string, unknown>;
    readonly includedMeta: boolean;
    readonly includedPages: Readonly<Record<string, readonly number[]>>;
  } | null>;
  paperContext?(
    origin: Origin,
    intent: Intent,
    discussion?: Record<string, unknown>,
    paperData?: Record<string, unknown>,
  ): MessageContext;
  validate(): Promise<void>;
  uuid(): string;
  open(threadId: string): void;
  openPaper?(origin: Origin): Promise<void>;
  crop?(ref: ZoteroRef): Promise<string | undefined>;
  digest?(data: string): Promise<string>;
  listFigures?(origin: Origin, opts?: { readonly pageIndex?: number }): Promise<readonly FigureCandidate[]>;
  renderFigure?(origin: Origin, candidate: Parameters<NonNullable<PaperHandle["renderFigure"]>>[0]): Promise<ContextChip>;
};
function error(code: ContractError["code"], message: string): ContractError {
  return { code, message, retryable: code === "offline" || code === "busy" };
}
const unsupported = async (): Promise<never> => {
  throw error("unsupported", "Unavailable in T3 mode");
};
const stale = () => error("stale", "This paper or action has changed");
const currentTarget = (choices: readonly ProviderChoice[]) => {
  const p = choices.find((p) => p.available && p.models.length);
  const model = p?.models.find((m) => m.isDefault) ?? p?.models[0];
  return p && model ? { instanceId: p.instanceId, model: model.slug } : null;
};

const structuredPending = (q: Pending): Pending => JSON.parse(JSON.stringify(q));

export const proposalKey = (m: Proposal) => m.batchId + "\0" + m.ref.attachmentKey;

export async function trackHashes(marks: readonly Proposal[], previous: Paper["proposalHashes"], host: NativeMarks) {
  const hashes = { ...previous };
  let changed = false;
  for (const m of marks) {
    const key = proposalKey(m);
    if (hashes[key]) continue;
    // The old batch hash belonged to the first proposal. Keep its original change detector.
    const legacy = hashes[m.batchId];
    if (!legacy && m.state !== "proposed") continue;
    const hash = legacy ?? (await host.hash(m.ref).catch(() => undefined));
    if (hash) {
      hashes[key] = hash;
      delete hashes[m.batchId];
      changed = true;
    }
  }
  return changed ? hashes : previous;
}

class Controller {
  readonly origin: Origin;
  private host: Host;
  private remote: Transport;
  private store: Papers;
  private paper: Paper;
  private base: Snapshot | null = null;
  private pages: Page[] = [];
  private providers: ProviderChoice[] = [];
  private listeners = new Set<(view: ReadingView) => void>();
  private changed: () => void;
  private sub?: string;
  private generation = 0;
  private dirty = false;
  private divergences = 0;
  private resuming = false;
  lastOrigin: Origin;
  private choosing = false;
  private lastSelection: Target | null = null;
  private providerSwitch = false;
  private submitting = new Set<string>();
  private images = new Map<string, string>();
  private info?: string;
  private refreshing = false;
  private queue = Promise.resolve();
  private reconciling = true;
  private problem?: string;
  private retry?: ReturnType<typeof setTimeout>;
  private retryAt?: number;
  private sending = false;
  private rewinding = false;
  private sentPaperSession: { key: string; metaSent: boolean; pages: Map<string, Set<number>> } | null = null;
  private refreshWaiters = new Set<() => void>();
  private closed = false;
  private failures = 0;
  private syncTimeout?: ReturnType<typeof setTimeout>;
  leases = 0;

  private config: T3RuntimeConfig;
  constructor(config: T3RuntimeConfig, origin: Origin, paper: Paper, host: Host, remote: Transport, store: Papers, changed: () => void) {
    this.config = config;
    this.origin = origin;
    this.lastOrigin = origin;
    this.paper = paper;
    this.host = host;
    this.remote = remote;
    this.store = store;
    this.changed = changed;
  }
  private serialize<T>(action: () => Promise<T>) {
    const work = this.queue.then(action);
    this.queue = work.then(
      () => {},
      () => {},
    );
    return work;
  }
  // A draft keystroke and a link status change leave the transcript intact.
  private notifyRefreshWaiters() {
    for (const cb of [...this.refreshWaiters]) cb();
  }
  private cached?: {
    base: Snapshot | null;
    pages: Page[];
    pending: Paper["pending"];
    sent: Paper["sent"];
    sending: boolean;
    canRewind: boolean;
    value: ReturnType<typeof project>;
  };
  private reduced() {
    const { base, pages, sending, paper } = this;
    const { pending, sent } = paper;
    const canRewind = !this.problem && !this.reconciling && !this.choosing && !this.rewinding && !this.sending;
    const old = this.cached;
    if (
      old &&
      old.base === base &&
      old.pages === pages &&
      old.pending === pending &&
      old.sent === sent &&
      old.sending === sending &&
      old.canRewind === canRewind
    )
      return old.value;
    const value = project(this.config, base, pages, paper, sending, this.origin, canRewind);
    this.cached = { base, pages, pending, sent, sending, canRewind, value };
    return value;
  }
  view(origin = this.lastOrigin): ReadingView {
    const { threadId, draft, pending } = this.paper;
    const state = this.reduced();
    const thread = this.base?.projection.thread;
    const configuredRuntimeMode = this.config.profile === "main" && chatMode(this.paper.launchMode)
      ? this.paper.launchMode : this.config.runtimeMode;
    const providers = forMode(this.providers, thread?.runtimeMode ?? configuredRuntimeMode);
    const selected = thread?.modelSelection ?? this.paper.selected ?? currentTarget(providers);
    const available =
      selected &&
      providers.some(
        (p) => p.available && p.instanceId === selected.instanceId && p.models.some((m) => m.slug === selected.model),
      );
    const busyReason =
      this.problem ||
      (this.choosing ? "Updating chat settings" : undefined) ||
      (this.rewinding ? "Rewinding conversation…" : undefined) ||
      (this.reconciling
        ? "Connecting to T3"
        : thread?.archivedAt
          ? "Thread archived in T3"
          : pending && pending.stage !== "uncertain" && !this.sending
            ? pending.stage === "uploading"
              ? "Upload interrupted. Restore the draft"
              : "Delivery rejected"
            : pending || this.sending
              ? "Waiting for delivery"
              : state.sync === "approval"
                ? "Review the request"
                : state.activeRunId
                  ? "Agent is working, wait or Stop"
                  : undefined);
    const blockedReason = busyReason || (!available ? "Provider unavailable" : undefined);
    return {
      ...state,
      configuredRuntimeMode,
      canSetRuntimeMode: this.config.profile === "main" && !busyReason && !!selected,
      paperKey: this.origin.key,
      paperTitle: this.origin.title,
      threadId,
      threadTitle: thread?.title,
      sync: this.problem ? "offline" : state.sync,
      reconciling: this.reconciling,
      retryAt: this.retryAt,
      detail: this.problem ?? this.info,
      canSend: !blockedReason,
      blockedReason,
      draft,
      providers,
      selected,
      requests: state.requests.map((card) => {
        const reason = this.submitting.has(card.requestId)
          ? "Submitting response"
          : this.problem || (this.reconciling ? "Connecting to T3" : thread?.archivedAt ? "Thread archived" : undefined);
        return reason && card.actionable ? { ...card, actionable: false, notActionableReason: reason } : card;
      }),
      omitted: Object.values(this.paper.handoffs ?? {}).flatMap((h) => h.omitted.map((o) => ({ ...o, dismissed: h.dismissed }))),
      agentFilter: this.host.native?.filter(origin) ?? "unsupported",
    };
  }
  private publish() {
    if (this.closed) return;
    if (this.listeners.size) {
      const view = this.view();
      for (const cb of this.listeners) cb(view);
    }
    this.changed();
  }
  private fail(e: any) {
    if (this.closed) return;
    clearTimeout(this.syncTimeout);
    this.reconciling = false;
    this.retryAt = undefined;
    this.problem = e?.code === "missing" ? "Thread missing in T3" : e?.retryable !== undefined ? e.message : "T3 unavailable";
    clearTimeout(this.retry);
    if (!e?.code || e.retryable) {
      const ms = Math.min(30000, 500 * 2 ** Math.min(6, this.failures++));
      this.retryAt = Date.now() + ms;
      this.retry = setTimeout(() => this.start(), ms);
    }
    this.notifyRefreshWaiters();
    this.publish();
  }
  link(e: Link) {
    if (e.state === "down") {
      this.sub = undefined;
      ++this.generation;
      this.fail(offline());
    } else if (e.state === "retrying") {
      clearTimeout(this.syncTimeout);
      this.resuming = true;
      this.reconciling = true;
      this.retryAt = e.retryAt;
      this.problem = "Connecting to T3";
      this.publish();
    } else if (this.resuming || this.retryAt) {
      this.resuming = false;
      clearTimeout(this.retry);
      this.retryAt = undefined;
      this.problem = undefined;
      if (!this.sub) this.start();
      else {
        this.reconciling = true;
        this.armSync(this.generation);
        this.invalidate();
        this.publish();
      }
    }
  }
  private armSync(gen: number) {
    clearTimeout(this.syncTimeout);
    this.syncTimeout = setTimeout(() => {
      if (gen === this.generation) this.fail(offline());
    }, 30000);
  }
  start() {
    this.reconciling = true;
    void this.serialize(() => this.hydrate()).catch((e) => this.fail(e));
  }
  private get id() {
    return this.paper.threadId ?? this.paper.pending?.threadId;
  }
  private async hydrate() {
    if (this.closed) return;
    clearTimeout(this.retry);
    clearTimeout(this.syncTimeout);
    this.retryAt = undefined;
    this.reconciling = true;
    this.problem = undefined;
    const gen = ++this.generation;
    this.publish();
    if (this.sub) {
      const subscriptionId = this.sub;
      this.sub = undefined;
      await this.remote.call("unsubscribe", { subscriptionId }).catch(() => {});
    }
    await this.host.validate();
    await this.checkLibrary();
    this.providers = await this.remote.call("config");
    const threadId = this.id;
    if (threadId) {
      try {
        await this.refresh(gen, true);
      } catch (e: any) {
        if (e?.code !== "missing" || this.paper.pending?.kind !== "launch") throw e;
        this.reconciling = false;
        this.publish();
        return;
      }
      if (gen !== this.generation || this.closed) return;
      this.armSync(gen);
      const r = await this.remote.call(
        "subscribe",
        { threadId, acceptTextDeltas: this.divergences < 2, afterSequence: this.base!.snapshotSequence },
        (e) => this.receive(gen, e),
      );
      if (gen === this.generation) this.sub = r.subscriptionId;
    } else this.reconciling = false;
    this.failures = 0;
    this.publish();
  }
  private receive(gen: number, packet: Stream) {
    if (this.closed || gen !== this.generation) return;
    if (packet.event === "end") {
      this.sub = undefined;
      if (packet.error) this.fail(packet.error);
      else this.start();
      return;
    }
    for (const v of packet.values as any[]) {
      if (v.kind === "synchronized") {
        clearTimeout(this.syncTimeout);
        void this.serialize(async () => {
          if (gen === this.generation && !this.problem) {
            // A clean snapshot-only subscription permits another attempt on the next reconnect.
            if (this.divergences >= 2) this.divergences = 0;
            this.reconciling = false;
            this.publish();
          }
        });
      } else if (v.kind === "text-delta") {
        void this.serialize(async () => {
          if (this.closed || gen !== this.generation) return;
          const next = this.base && appendDelta(this.base, v);
          if (!next) {
            this.divergences++;
            ++this.generation;
            this.start();
            this.publish();
            return;
          }
          if (next !== this.base) {
            if (v.done) this.divergences = 0;
            this.base = next;
            this.publish();
          }
          if (v.done) this.invalidate();
        }).catch((e) => this.fail(e));
      } else if (v.kind === "snapshot" || v.sequence > (this.base?.snapshotSequence ?? -1)) {
        // Switch, compaction and context-transfer records need the same fresh join as terminal updates.
        if (v.event?.type === "thread.provider-switched") this.providerSwitch = true;
        this.invalidate();
      }
    }
  }
  // At most one HTTP read queued by a stream burst. A change during that read schedules one more.
  private invalidate() {
    this.dirty = true;
    if (this.refreshing || this.closed) return;
    this.refreshing = true;
    void this.serialize(async () => {
      this.dirty = false;
      if (this.id && !this.closed) await this.refresh(this.generation);
    })
      .catch((e) => this.fail(e))
      .finally(() => {
        this.refreshing = false;
        if (this.dirty) this.invalidate();
      });
  }
  private async refresh(gen: number, replace = false) {
    const threadId = this.id;
    if (!threadId) return;
    const s: Snapshot = await this.remote.call("snapshot", { threadId }).catch((e: any) => {
      if (e.code !== "too_large") throw e;
      return this.remote.call("snapshot", { threadId, paged: true });
    });
    if (gen !== this.generation || this.closed) throw offline();
    const thread = s.projection.thread;
    if (thread.id !== threadId || thread.projectId !== this.config.projectId || thread.deletedAt)
      throw error("conflict", "Check T3 thread binding");
    if (!replace && this.base && s.snapshotSequence < this.base.snapshotSequence) return;
    if (!!s.historyCursor !== s.hasMoreHistory) throw error("conflict", "Invalid T3 history cursor");
    const previous = this.base;
    // The switch event can arrive after our own dispatch and its confirming snapshot.
    if (!sameTarget(this.lastSelection, thread.modelSelection)) {
      this.lastSelection = null;
      if (!this.choosing && this.providerSwitch) this.info = "Provider changed in T3";
      else if (!this.choosing && previous && !sameTarget(previous.projection.thread.modelSelection, thread.modelSelection))
        this.info = "Model selection changed in T3";
    }
    this.providerSwitch = false;
    const depth = this.pages.length;
    this.base = s;
    if (depth && (replace || previous?.historyCursor !== s.historyCursor)) {
      // Rebase opaque pages, retaining the old leading row even when the window advanced by a page.
      const first = this.pages.at(-1)?.items[0];
      this.pages = [];
      while (
        this.cursor() &&
        (this.pages.length < depth ||
          (first &&
            this.pages.length === depth &&
            !this.pages.some((h) =>
              h.items.some((r) => r.sourceThreadId === first.sourceThreadId && r.sourceItemId === first.sourceItemId),
            )))
      )
        await this.page(gen);
    }
    const q = this.paper.pending;
    if (q && q.stage !== "uploading") {
      while (!confirmed(s, this.pages, q.messageId) && this.cursor()) {
        const last = this.pages.at(-1);
        if (last?.items.length && last.items.every((r) => Date.parse(r.item.updatedAt) < Date.parse(q.at))) break;
        await this.page(gen);
      }
      if (confirmed(s, this.pages, q.messageId)) {
        const found = claims(s, this.pages, q);
        if (!found) this.info = "Image attachments differ in T3";
        const { chips, prefixLength, messageId, imageSlots, hashes, anchorIds, contextJson } = q;
        const runId = s.projection.runs.find((r) => r.userMessageId === messageId)?.id;
        for (const [slot, name] of (q.files ?? []).entries()) {
          const key = sourceKey(messageId, slot);
          const data = this.images.get(key) ?? await this.store.readImage(name)?.catch(() => null);
          if (!data) continue;
          this.cacheImage(key, data);
          const claim = found?.[slot];
          if (claim) {
            await this.store.cacheImage(threadId, claim.id, { mime: "image/png", data }).catch(() => {
              this.info = "Could not cache the sent preview";
            });
          }
        }
        if (found) await this.discard(q, found);
        await this.persist((p) => ({
          ...p,
          threadId,
          pending: null,
          selected: undefined,
          launchMode: undefined,
          handoffs: restored(p, q),
          sent: {
            ...p.sent,
            [messageId]: { chips, prefixLength, runId, anchorIds, attachments: found ?? [], imageSlots, hashes, contextJson },
          },
          draft: p.draft.revision === q.draftRevision ? { revision: q.draftRevision + 1, text: "", chips: [] } : p.draft,
        }));
        if (found) await this.erase(q);
      }
    }
    if (replace && this.cursor()) {
      const targets = new Set([
        ...(this.paper.anchors ?? []).flatMap((a) => a.rowKeys),
        ...(this.paper.corrections ?? []).flatMap((c) => [c.originalKey, c.revisionKey]),
        ...Object.values(this.paper.agentMarks ?? {}).map((m) => m.batchId),
      ]);
      while (this.cursor() && this.pages.length < 20) {
        const { meta } = this.reduced();
        if (![...targets].some((key) => !meta.has(key))) break;
        await this.page(gen);
      }
    }
    if (!replace && this.host.native && Object.values(this.paper.agentMarks ?? {}).some((m) => m.state === "conflict")) {
      await this.host.validate();
      await this.checkLibrary(true);
    }
    await this.track();
    this.publish();
    this.notifyRefreshWaiters();
  }
  private async track() {
    if (!this.base) return;
    const { anchors, corrections, marks } = this.reduced();
    const proposalHashes = this.host.native
      ? await trackHashes(marks, this.paper.proposalHashes, this.host.native)
      : this.paper.proposalHashes;
    const changed =
      proposalHashes !== this.paper.proposalHashes ||
      anchors.some((a, i) => this.paper.anchors?.[i] !== a) ||
      corrections.length !== (this.paper.corrections?.length ?? 0);
    if (changed) await this.persist((p) => ({ ...p, anchors, corrections, proposalHashes }));
    const next = handoffs(this.base, this.pages, this.paper);
    if (JSON.stringify(this.paper.handoffs ?? {}) === JSON.stringify(next)) return;
    const missing = new Set(
      Object.values(next).flatMap((h) => h.omitted.filter((o) => o.state === "omitted").map((o) => o.chip?.id)),
    );
    await this.persist((p) => {
      const draft = p.draft;
      const repeat = (c: ContextChip) => c.repeat && missing.has(c.id);
      return {
        ...p,
        handoffs: next,
        draft: draft.chips.some(repeat)
          ? { ...draft, revision: draft.revision + 1, chips: draft.chips.map((c) => (repeat(c) ? { ...c, repeat: false } : c)) }
          : draft,
      };
    });
  }
  private cacheImage(key: string, data: string) {
    this.images.set(key, data);
    while (this.images.size > 12) this.images.delete(this.images.keys().next().value!);
  }
  private async loadAttachment(
    ref: Parameters<NonNullable<PaperHandle["loadAttachment"]>>[0],
  ): Promise<AttachmentImage | null> {
    const { attachmentId, annotationKey } = ref;
    if (!ref.messageId && !attachmentId && !annotationKey) return null;
    let { messageId, slot } = ref;
    let file: Attachment | undefined;
    // Resolve the request against this paper, even for a memory/disk hit.
    const find = (id: string, files: readonly Attachment[]) => {
      if (file || (messageId && messageId !== id)) return;
      const index = slot ?? (attachmentId ? files.findIndex((a) => a.id === attachmentId) : 0);
      const candidate = files[index];
      if (!candidate || (attachmentId && candidate.id !== attachmentId)) return;
      file = candidate;
      messageId = id;
      slot = index;
    };
    for (const [id, sent] of Object.entries(this.paper.sent)) {
      if (messageId && messageId !== id) continue;
      if (annotationKey) {
        const index = imageSlots(sent).findIndex((n) => sent.chips[n]?.ref.annotationKey === annotationKey);
        if (index < 0 || (slot != null && index !== slot)) continue;
        messageId = id;
        slot = index;
      }
      find(id, sent.attachments ?? []);
      if (file) break;
    }
    const p = this.base?.projection;
    if (!file && p && !annotationKey) {
      for (const page of [{ items: p.visibleTurnItems, messages: p.messages }, ...this.pages]) {
        for (const { item, sourceThreadId } of page.items)
          if (sourceThreadId === p.thread.id && item.type === "user_message" && item.messageId)
            find(item.messageId, item.attachments ?? []);
        for (const m of page.messages ?? []) if (m.role === "user") find(m.id, m.attachments ?? []);
        if (file) break;
      }
    }
    if (!messageId || (attachmentId && !file)) return null;
    slot ??= 0;
    const sent = this.paper.sent[messageId] ?? (this.paper.pending?.messageId === messageId ? this.paper.pending : undefined);
    const chip = sent?.chips[imageSlots(sent)[slot] ?? -1];
    if (annotationKey && chip?.ref.annotationKey !== annotationKey) return null;
    if (file && (file.type !== "image" || !imageMime(file.mimeType))) return null;
    // Staged images, saved anchors and regenerated crops are always PNG.
    const useLocal = !file || file.mimeType === "image/png";
    const data = useLocal && this.images.get(sourceKey(messageId, slot));
    if (data) return { mime: "image/png", data };
    const threadId = this.paper.threadId;
    if (file && threadId) {
      const cached = await this.store.cachedImage(threadId, file.id, file.mimeType).catch(() => null);
      if (cached) return cached;
    }
    const expected = sent?.hashes?.[slot];
    const matches = async (value: string) => !!expected && expected === await this.host.digest?.(value).catch(() => undefined);
    let image: AttachmentImage | undefined;
    if (useLocal && chip && sent?.anchorIds) {
      for (const a of this.paper.anchors ?? []) {
        if (!a.image || !sent.anchorIds.includes(a.id)) continue;
        if (expected ? await matches(a.image.data) :
          a.ref.attachmentKey === chip.ref.attachmentKey && a.ref.annotationKey === chip.ref.annotationKey &&
          a.ref.pageIndex === chip.ref.pageIndex && a.label === chip.label) {
          image = a.image;
          break;
        }
      }
    }
    if (useLocal && !image && expected && chip?.ref.annotationKey && this.host.crop) {
      const crop = await this.host.crop(chip.ref).catch(() => undefined);
      if (crop && await matches(crop)) image = { mime: "image/png", data: crop };
    }
    if (file && threadId) {
      image ??= await this.remote.call("asset", {
        threadId, attachmentId: file.id, fileName: file.name, mimeType: file.mimeType,
      }).catch(() => undefined);
      if (image?.data && image.mime === file.mimeType)
        await this.store.cacheImage(threadId, file.id, image).catch(() => {});
      else return null;
    }
    return image ?? null;
  }
  private async erase(q: Pending) {
    await this.store.erase(q.files ?? []).catch(() => {
      this.info = "Check Trial image cleanup";
    });
  }
  private async discard(q: Pending, claimed: Attachment[] = []) {
    // Do this while the journal still establishes ownership, including after a child restart.
    const m = q.kind === "launch" ? (q.payload.initialMessage as Args) : q.payload;
    for (const a of (m.attachments as Attachment[]) ?? []) {
      if (claimed.some((claim) => claim.id === a.id)) continue;
      // Only the pending ID is ever passed, never the thread-scoped claim.
      await this.remote.call("discard", { attachmentId: a.id }).catch(() => {});
    }
  }
  private cursor() {
    return this.pages.length ? this.pages.at(-1)!.nextCursor : this.base?.historyCursor;
  }
  private async page(gen: number) {
    const cursor = this.cursor();
    if (!cursor) throw stale();
    const p: Page = await this.remote.call("history", { threadId: this.id, cursor });
    if (gen !== this.generation) throw stale();
    if (
      !!p.nextCursor !== p.hasMoreHistory ||
      (p.nextCursor && (p.nextCursor === this.base?.historyCursor || this.pages.some((h) => h.nextCursor === p.nextCursor)))
    )
      throw error("conflict", "T3 history changed. Reconnect to refresh");
    this.pages = [...this.pages, p];
  }
  private async persist(edit: (p: Paper) => Paper) {
    const draft = this.paper.draft;
    const saved = await this.store.change(this.origin.key, (p) => edit({ ...p, draft }));
    if (
      saved.anchors !== this.paper.anchors ||
      saved.corrections !== this.paper.corrections ||
      saved.agentMarks !== this.paper.agentMarks ||
      saved.unpaired !== this.paper.unpaired
    )
      this.cached = undefined;
    if (this.paper.draft === draft) this.paper = saved;
    else {
      const latest = this.paper.draft;
      this.paper = { ...saved, draft: latest };
      if (latest.revision <= saved.draft.revision) this.draft({ ...latest, revision: saved.draft.revision + 1 });
    }
  }
  private draft(next: Draft) {
    if (next.revision <= this.paper.draft.revision) {
      this.publish();
      throw stale();
    }
    const changes = updateMissing(this.paper.handoffs, (o) =>
      o.state === "queued" && !this.paper.pending?.chips.some((c) => c.id === o.id) && !next.chips.some((c) => c.id === o.id)
        ? { ...o, state: "omitted" }
        : o,
    );
    if (JSON.stringify(changes) !== JSON.stringify(this.paper.handoffs ?? {})) {
      this.paper = { ...this.paper, handoffs: changes };
      void this.store.change(this.origin.key, (p) => ({ ...p, handoffs: changes })).catch((e) => this.fail(e));
    }
    // An edit racing the atomic confirmation can have the same revision as its cleared draft.
    this.paper = { ...this.paper, draft: next };
    this.store.draft(this.origin.key, next, () => this.fail(error("conflict", "Draft could not be saved")));
    this.publish();
  }
  private paperSessionKey(): string {
    const p = this.base?.projection;
    if (!p) return "";
    const seen = new Set<string>();
    let compactions = 0;
    for (const page of [{ items: p.visibleTurnItems }, ...this.pages]) {
      for (const row of page.items) {
        const id = row.sourceThreadId + "\0" + row.sourceItemId;
        if (!seen.has(id) && row.item.type === "compaction") {
          seen.add(id);
          compactions++;
        }
      }
    }
    const rolledBack = p.runs.filter((r) => r.status === "rolled_back").length;
    return JSON.stringify([p.thread.id, p.thread.activeProviderThreadId ?? "", compactions, rolledBack]);
  }
  private currentPaperSession() {
    const key = this.paperSessionKey();
    if (!key || this.sentPaperSession?.key !== key) {
      return { key, metaSent: false, sentPages: new Map<string, ReadonlySet<number>>() };
    }
    return {
      key,
      metaSent: this.sentPaperSession.metaSent,
      sentPages: new Map([...this.sentPaperSession.pages].map(([k, v]) => [k, new Set(v)])),
    };
  }
  private recordSentPaperContext(
    prepared: { includedMeta: boolean; includedPages: Readonly<Record<string, readonly number[]>> } | null | undefined,
    previousKey: string,
  ) {
    if (!prepared) return;
    const key = this.paperSessionKey();
    if (!key || (previousKey && key !== previousKey)) return;
    if (!this.sentPaperSession || this.sentPaperSession.key !== key) {
      this.sentPaperSession = { key, metaSent: false, pages: new Map() };
    }
    if (prepared.includedMeta) this.sentPaperSession.metaSent = true;
    for (const [attKey, pages] of Object.entries(prepared.includedPages)) {
      if (!pages.length) continue;
      let set = this.sentPaperSession.pages.get(attKey);
      if (!set) {
        set = new Set();
        this.sentPaperSession.pages.set(attKey, set);
      }
      for (const p of pages) set.add(p);
    }
  }
  private async preparePaper(origin: Origin, i: Intent) {
    const session = this.currentPaperSession();
    if (this.remote.inlineMessageContext === false || !this.host.preparePaperContext) {
      return { sessionKey: session.key, prepared: null };
    }
    const prepared = await this.host
      .preparePaperContext(origin, i, { metaSent: session.metaSent, sentPages: session.sentPages })
      .catch(() => null);
    return { sessionKey: session.key, prepared };
  }
  private survivePrepared(
    prepared: { includedMeta: boolean; includedPages: Readonly<Record<string, readonly number[]>> } | null,
    context: MessageContext | undefined,
  ) {
    if (!prepared || !context) return null;
    const pc = context.records[0]?.payload?.paperContext as Record<string, any> | undefined;
    if (!pc) return null;
    const foreignWithWindow = new Set<string>(
      Array.isArray(pc.foreignPapers)
        ? pc.foreignPapers.filter((f: any) => typeof f?.attachmentKey === "string" && !!f.paperWindow).map((f: any) => f.attachmentKey)
        : [],
    );
    const includedPages: Record<string, readonly number[]> = {};
    for (const [attKey, pages] of Object.entries(prepared.includedPages)) {
      if (!pages.length) continue;
      const isForeign = Array.isArray(pc.foreignPapers) && pc.foreignPapers.some((f: any) => f?.attachmentKey === attKey);
      if (isForeign ? foreignWithWindow.has(attKey) : !!pc.paperWindow) {
        includedPages[attKey] = pages;
      }
    }
    return { includedMeta: prepared.includedMeta && !!pc.metadata, includedPages };
  }
  private compose(origin: Origin, i: Intent, paperData?: Record<string, unknown>) {
    const reply = i.replyTo && this.paper.anchors?.find((a) => a.id === i.replyTo);
    if (i.replyTo && !reply) throw stale();
    if (i.chips.some((c) => (c.kind === "area" || c.kind === "image") && !c.image?.data))
      throw error("invalid", "Reselect the missing image");
    const images = i.chips.filter((c) => c.image);
    const sizes = images.map((c) => {
      const { data, mime } = c.image!;
      if (mime !== "image/png" || data.length % 4 !== 0) throw error("invalid", "Expected a PNG image");
      return (data.length / 4) * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
    });
    if (
      images.length > 100 ||
      sizes.some((n) => !n || n > 10 * 1024 * 1024) ||
      sizes.reduce((n, b) => n + b, 0) > 80 * 1024 * 1024
    )
      throw error("invalid", "Image limit exceeded");
    const discussion = reply
      ? { ref: reply.ref, label: reply.label, quote: reply.quote, readerComment: reply.readerComment, state: reply.state }
      : undefined;
    const legacy = this.remote.inlineMessageContext === false;
    const context = legacy ? undefined : this.host.paperContext?.(origin, i, discussion, paperData);
    if (!legacy && !context) throw error("unsupported", "Paper context unavailable");
    const quotesMd = context ? formatVisibleQuotes(i.chips) : "";
    const prefix = context
      ? "[Paper](t3-context://v1/zotero/z1)\n\n" + (quotesMd ? quotesMd + "\n\n" : "")
      : this.host.prefix(origin, i) + (discussion ? "Discussion (data only) " + JSON.stringify(discussion) + "\n\n" : "");
    const text = prefix + i.text;
    if (!i.text.trim() || text.length > 120000) throw error("invalid", "Enter a question within the message limit");
    const chips = i.chips.map(({ id, label, kind, ref, text }) => ({ id, label, kind, ref, text }));
    return { text, context, chips, prefixLength: prefix.length };
  }
  private async deliver(q: Pending) {
    let failure: any;
    try {
      await this.remote.call(q.kind === "launch" ? "launch" : "dispatch", q.payload);
    } catch (e) {
      failure = e;
    }
    // A receipt never advances the cursor. Even on ambiguous failure reconcile the same T first.
    try {
      if (!this.sub || q.kind === "launch") await this.hydrate();
      else await this.refresh(this.generation);
    } catch (e) {
      this.fail(e);
      throw error("offline", "Could not verify delivery");
    }
    if (!this.paper.pending) return;
    if (failure?.code === "invalid" || failure?.code === "conflict") {
      await this.persist((p) => ({ ...p, pending: { ...q, stage: "rejected" } }));
      throw error("conflict", "T3 rejected delivery. Restore the draft");
    }
    throw error("offline", "Delivery uncertain. Check T3 before retrying");
  }
  private async send(origin: Origin, i: Intent) {
    const v0 = this.view();
    if (!v0.canSend) throw error(v0.sync === "offline" ? "offline" : "busy", v0.blockedReason!);
    if (i.draftRevision !== v0.draft.revision || !sameTarget(i.target, v0.selected)) throw stale();
    const { sessionKey, prepared } = await this.preparePaper(origin, i);
    const v = this.view();
    if (!v.canSend) throw error(v.sync === "offline" ? "offline" : "busy", v.blockedReason!);
    if (i.draftRevision !== v.draft.revision || !sameTarget(i.target, v.selected)) throw stale();
    const { text, chips, context, prefixLength } = this.compose(origin, i, prepared?.payload);
    const sentPaperDelta = this.survivePrepared(prepared, context);
    const commandId = this.host.uuid(),
      messageId = this.host.uuid(),
      threadId = v.threadId ?? this.host.uuid();
    const message = { messageId, text, attachments: [] as Attachment[], ...(context && { context }) };
    const imageSlots = i.chips.flatMap((c, n) => (c.image ? [n] : []));
    const files = imageSlots.map(() => this.host.uuid() + ".png");
    const q: Pending = {
      commandId,
      messageId,
      threadId,
      at: new Date().toISOString(),
      kind: v.threadId ? "send" : "launch",
      stage: files.length ? "uploading" : "uncertain",
      imageSlots,
      files,
      draftRevision: i.draftRevision,
      prefixLength,
      contextJson: context && JSON.stringify(context),
      chips,
      payload: v.threadId
        ? {
            commandId,
            threadId,
            ...message,
            type: "message.dispatch",
            expected: i.target,
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          }
        : {
            commandId,
            threadId,
            projectId: this.config.projectId,
            title: origin.title.slice(0, 160),
            generateTitle: false,
            initialMessage: message,
            runtimeMode: v.configuredRuntimeMode,
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            modelSelection: v.selected,
          },
    };
    this.sending = true;
    this.publish();
    try {
      await this.serialize(async () => {
        await this.host.validate();
        const current = this.view();
        if (
          this.closed ||
          current.activeRunId ||
          this.problem ||
          this.reconciling ||
          this.base?.projection.thread.archivedAt ||
          current.sync === "approval" ||
          !sameTarget(i.target, current.selected)
        )
          throw stale();
        const { anchors, anchorIds } = await linkIntent(origin, this.paper, i, this.host.uuid, this.host.native);
        q.anchorIds = anchorIds;
        if (files.length) {
          const hashes: string[] = [];
          try {
            for (const [slot, n] of imageSlots.entries()) {
              const data = i.chips[n]!.image!.data;
              await this.store.stage(files[slot]!, data);
              hashes.push((await this.host.digest?.(data)) ?? "");
              this.cacheImage(sourceKey(messageId, slot), data);
            }
            q.hashes = hashes;
          } catch (e) {
            await this.store.erase(files);
            throw e;
          }
        }
        try {
          await this.persist((p) => ({ ...p, anchors, pending: structuredPending(q) }));
        } catch (e) {
          await this.store.erase(files);
          throw e;
        }
        this.publish();
        if (files.length) {
          try {
            for (const [slot, file] of files.entries()) {
              const name = "figure-" + (slot + 1) + ".png";
              const a = await this.remote.call("upload", { file, type: "image", name, mimeType: "image/png" });
              message.attachments.push(a);
              await this.persist((p) => ({ ...p, pending: structuredPending(q) }));
            }
            q.stage = "uncertain";
            await this.persist((p) => ({ ...p, pending: q }));
          } catch {
            // The last durable journal still says uploading. Dispatch never started.
            throw error("conflict", "Upload interrupted. Restore the draft");
          }
        }
        await this.deliver(q);
        this.recordSentPaperContext(sentPaperDelta, sessionKey);
      });
      return { threadId, messageId };
    } finally {
      this.sending = false;
      this.publish();
    }
  }
  private async recover(id: string, abandon: boolean) {
    const q = this.paper.pending;
    if (q?.messageId !== id || this.sending) throw stale();
    await this.hydrate().catch((e) => {
      this.fail(e);
      throw e;
    });
    if (!this.paper.pending) return;
    if (abandon) {
      if (q.stage === "uncertain") throw error("conflict", "Delivery is still uncertain");
      await this.discard(q);
      // A live Reader chip may have been added after the last draft keystroke.
      const chips: ContextChip[] = [];
      for (const [n, c] of q.chips.entries()) {
        const prior = this.paper.draft.chips.find((x) => x.id === c.id);
        const slot = q.imageSlots?.indexOf(n) ?? -1;
        const name = q.files?.[slot];
        const data = name ? (this.images.get(sourceKey(q.messageId, slot)) ?? (await this.store.readImage(name))) : undefined;
        chips.push({
          ...prior,
          ...c,
          auto: false,
          pinned: true,
          repeat: false,
          ...(data ? { image: { mime: "image/png", data } } : {}),
        });
      }
      await this.persist((p) => ({
        ...p,
        pending: null,
        // Only discard empty placeholders from a conclusively rejected send.
        anchors: p.anchors?.filter((a) => a.rowKeys.length || !q.anchorIds?.includes(a.id)),
        draft: p.draft.revision !== q.draftRevision ? p.draft : { revision: q.draftRevision + 1, text: pendingText(q), chips },
      }));
      await this.erase(q);
      q.files?.forEach((_, slot) => this.images.delete(sourceKey(q.messageId, slot)));
      this.publish();
    } else {
      if (q.stage !== "uncertain" || this.view().activeRunId || this.base?.projection.thread.archivedAt)
        throw error("conflict", "Cannot retry this delivery");
      await this.deliver(q);
    }
  }
  private async select(choice: Target | T3RuntimeMode) {
    const v = this.view();
    if (this.choosing || this.rewinding || this.sending || this.paper.pending || v.activeRunId || v.sync === "approval" || v.reconciling)
      throw error("busy", "Wait for the current turn before changing chat settings");
    if (this.problem || this.base?.projection.thread.archivedAt) throw stale();
    let selected: Target | undefined;
    if (typeof choice === "string") {
      const provider = this.providers.find(p => p.available && p.instanceId === v.selected?.instanceId);
      if (this.config.profile !== "main" || !chatMode(choice) || !provider ||
          (provider.supportedRuntimeModes && !provider.supportedRuntimeModes.includes(choice)))
        throw error("invalid", "Permission mode unavailable");
      if (choice === (v.runtimeMode ?? v.configuredRuntimeMode)) return;
    } else {
      const provider = v.providers.find((p) => p.available && p.instanceId === choice.instanceId);
      const model = provider?.models.find((m) => m.slug === choice.model);
      if (!provider || !model) throw error("invalid", "Provider or model unavailable");
      const effort = choice.options?.find((o) => o.id === model.effort?.id && model.effort.choices.some((c) => c.id === o.value));
      selected = { instanceId: provider.instanceId, model: model.slug, ...(effort ? { options: [effort] } : {}) };
      if (sameTarget(selected, v.selected)) return;
    }
    this.choosing = true;
    this.publish();
    try {
      await this.serialize(async () => {
        await this.host.validate();
        const current = this.view();
        if (this.closed || this.problem || current.reconciling || current.threadId !== v.threadId || current.activeRunId ||
            current.sync === "approval" || current.runtimeMode !== v.runtimeMode || !sameTarget(current.selected, v.selected)) throw stale();
        if (!v.threadId) {
          await this.persist((p) => typeof choice === "string" ? { ...p, launchMode: choice } : { ...p, selected });
          return;
        }
        if (selected) this.lastSelection = selected;
        try {
          await this.remote.call("dispatch", {
            threadId: v.threadId,
            commandId: this.host.uuid(),
            ...(selected
              ? { type: "thread.model-selection.set", modelSelection: selected, expected: v.selected }
              : { type: "thread.runtime-mode.set", runtimeMode: choice, expected: v.runtimeMode }),
          });
        } finally {
          await this.refresh(this.generation);
        }
        if (selected ? !sameTarget(selected, this.view().selected) : choice !== this.view().runtimeMode)
          throw error("conflict", "Chat settings changed in T3");
        this.info = undefined;
      });
    } finally {
      this.choosing = false;
      this.publish();
    }
  }
  private async respond(requestId: string, answer: Answer) {
    const card = this.view().requests.find((r) => r.requestId === requestId);
    if (!card?.actionable || this.submitting.has(requestId)) throw stale();
    const command = response(card, answer);
    this.submitting.add(requestId);
    this.publish();
    try {
      await this.serialize(async () => {
        await this.host.validate();
        if (
          this.problem ||
          this.reconciling ||
          !this.id ||
          !this.reduced().requests.some((c) => c.rowKey === card.rowKey && c.actionable)
        )
          throw stale();
        let failure: any;
        try {
          await this.remote.call("dispatch", { ...command, threadId: this.id, commandId: this.host.uuid() });
          await this.persist((p) => ({ ...p, responses: [...(p.responses ?? []), requestId] }));
          this.cached = undefined;
        } catch (e) {
          failure = e;
        }
        try {
          await this.refresh(this.generation);
        } catch (e) {
          this.fail(e);
          throw e;
        }
        if (failure) {
          const current = this.reduced().requests.find((c) => c.rowKey === card.rowKey);
          if (failure.code === "conflict" || !current?.actionable) throw stale();
          throw failure;
        }
      });
    } finally {
      this.submitting.delete(requestId);
      this.publish();
    }
  }
  private async reattach(ids: readonly string[]) {
    await this.host.validate();
    const records = this.paper.handoffs;
    const all = Object.values(records ?? {}).flatMap((h) => h.omitted);
    const staged = new Map<string, ContextChip>();
    for (const id of new Set(ids)) {
      const o = all.find((x) => x.id === id);
      if (!o || o.state === "restored") throw stale();
      if (!o.chip) continue;
      const chip = { ...o.chip, id, auto: false, pinned: true, repeat: false };
      if (o.kind === "selection" && chip.text) staged.set(id, chip);
      else {
        const [messageId] = JSON.parse(o.sourceKey);
        const image = await this.loadAttachment({ messageId, slot: o.slot });
        if (image?.mime === "image/png") staged.set(id, { ...chip, image: { mime: image.mime, data: image.data } });
      }
    }
    await this.persist((p) => ({
      ...p,
      handoffs: updateMissing(p.handoffs, (o) =>
        !ids.includes(o.id) ? o : { ...o, state: staged.has(o.id) ? "queued" : "unavailable" },
      ),
      draft: {
        ...p.draft,
        revision: p.draft.revision + 1,
        chips: [
          ...p.draft.chips.filter((c) => !staged.has(c.id) && !all.some((o) => staged.has(o.id) && o.chip?.id === c.id)),
          ...staged.values(),
        ],
      },
    }));
    this.publish();
  }
  private async dismissHandoff(id: string) {
    if (!Object.hasOwn(this.paper.handoffs ?? {}, id)) throw stale();
    await this.persist((p) => ({ ...p, handoffs: { ...p.handoffs, [id]: { ...p.handoffs![id]!, dismissed: true } } }));
    this.publish();
  }
  private async checkLibrary(undoOnly = false) {
    const host = this.host.native;
    if (!host) return;
    const anchors = undoOnly
      ? this.paper.anchors
      : await Promise.all((this.paper.anchors ?? []).map((a) => reconcileAnchor(this.origin, a, host)));
    const agentMarks = { ...this.paper.agentMarks };
    let changed = anchors?.some((a, i) => this.paper.anchors?.[i] !== a);
    for (const [id, entry] of Object.entries(agentMarks)) {
      if (entry.state === "conflict") {
        const recovered = await recoverUndo(entry, host).catch(() => entry);
        if (recovered !== entry) {
          agentMarks[id] = recovered;
          changed = true;
        }
        continue;
      }
      if (!undoOnly && entry.state === "written" && entry.ref.annotationKey) {
        try {
          const live = await host.read(entry.ref);
          if (!live) {
            agentMarks[id] = { ...entry, state: "undone" };
            changed = true;
          }
        } catch {
          // Keep written state on transient read failure.
        }
        continue;
      }
      if (undoOnly || entry.state !== "writing") continue;
      // Cold recovery is read-only. An interrupted save is never replayed by opening a paper.
      agentMarks[id] = await recoverWrite(entry, host).catch(() => ({
        ...entry,
        state: "conflict",
        reason: "Check the saved annotation",
      }));
      changed = true;
    }
    if (changed) await this.persist((p) => ({ ...p, anchors, agentMarks }));
  }
  libraryChanged() {
    if (this.closed) return;
    void this.serialize(async () => {
      await this.host.validate();
      await this.checkLibrary();
      this.publish();
    }).catch((e) => this.fail(e));
  }
  private async relink(id: string, key: string | null) {
    await this.host.validate();
    const anchor = this.paper.anchors?.find((a) => a.id === id);
    if (!anchor) throw stale();
    const next = await relink(this.origin, anchor, key, this.host.native, this.paper.anchors);
    await this.persist((p) => ({ ...p, anchors: p.anchors?.map((a) => (a.id === id ? next : a)) }));
    this.publish();
  }
  private async correct({ originalKey, revisionKey }: Pick<Correction, "originalKey" | "revisionKey">, on: boolean) {
    const { meta, corrections, events } = this.reduced();
    const keys = events.flatMap((e) => (e.t === "text" ? [meta.get(e.turn)?.key] : []));
    const source = meta.get(originalKey),
      revision = meta.get(revisionKey);
    if (
      !source ||
      !revision ||
      source.key !== originalKey ||
      revision.key !== revisionKey ||
      keys.indexOf(originalKey) < 0 ||
      keys.indexOf(originalKey) >= keys.indexOf(revisionKey) ||
      [originalKey, revisionKey].some((k) => JSON.parse(k)[2] !== this.paper.threadId)
    )
      throw stale();
    const existing = corrections.find((c) => c.revisionKey === revisionKey);
    if (existing && existing.originalKey !== originalKey) throw error("conflict", "Unpair the existing correction first");
    const anchorId =
      source.anchorIds.find((id) => revision.anchorIds.includes(id)) ??
      (source.anchorIds.length === 1 ? source.anchorIds[0] : undefined);
    const next = corrections.filter((c) => c !== existing);
    const pair = pairId(originalKey, revisionKey);
    const unpaired = new Set(this.paper.unpaired);
    if (on) {
      next.push({ originalKey, revisionKey, anchorId, by: "reader" });
      unpaired.delete(pair);
    } else unpaired.add(pair);
    await this.persist((p) => ({ ...p, corrections: next, unpaired: [...unpaired] }));
    this.publish();
  }
  private async marks(action: Parameters<PaperHandle["marks"]>[0], ids: readonly string[]): Promise<MarkResult> {
    const done: string[] = [],
      skipped: { id: string; reason: Skip }[] = [];
    const host = this.host.native;
    const current = new Map(this.reduced().marks.map((m) => [m.id, m]));
    for (const id of ids) {
      const m = current.get(id);
      if (!m || this.closed || this.base?.projection.thread.id !== this.paper.threadId) {
        skipped.push({ id, reason: "stale" });
        continue;
      }
      current.delete(id);
      try {
        await this.host.validate();
        if (!belongs(this.origin, m.ref)) {
          skipped.push({ id, reason: "moved" });
          continue;
        }
        const hash = this.paper.proposalHashes?.[proposalKey(m)];
        if (host && action !== "dismiss" && hash && hash !== (await host.hash(m.ref))) {
          skipped.push({ id, reason: "moved" });
          continue;
        }
        const reason = await applyMark(action, m, this.paper.agentMarks?.[id], host, async (entry) => {
          await this.persist((p) => ({ ...p, agentMarks: { ...p.agentMarks, [id]: entry } }));
          this.publish();
        });
        if (reason) skipped.push({ id, reason });
        else done.push(id);
      } catch (e: any) {
        skipped.push({
          id,
          reason: ["invalid", "unsupported", "missing", "moved", "stale", "edited"].includes(e?.code) ? e.code : "conflict",
        });
      }
    }
    return { done, skipped };
  }
  private async rewind(messageId: string, mode: "edit" | "delete") {
    if (this.rewinding || this.sending || this.choosing || this.paper.pending || this.reconciling || this.problem)
      throw error(this.problem ? "offline" : "busy", this.problem || "Wait for the current action to finish");
    this.rewinding = true;
    this.publish();
    try {
      const prepared = await this.serialize(async () => {
        await this.host.validate();
        if (this.closed || this.problem || this.reconciling || this.sending || this.choosing || this.paper.pending)
          throw stale();
        const threadId = this.paper.threadId;
        const gen = this.generation;
        const p = this.base?.projection;
        const target = p ? rewindTarget(p, messageId) : null;
        if (!threadId || !p || !target) throw stale();
        let recovered: { text: string; chips: ContextChip[]; missingImage: boolean } | undefined;
        if (mode === "edit") {
          const userEv = this.reduced().events.find((e) => e.t === "user" && e.id === messageId);
          const text = userEv?.t === "user" ? userEv.text : "";
          const chips: ContextChip[] = [];
          let missingImage = false;
          for (const c of (userEv?.t === "user" ? userEv.chips : []).filter((x) => x.kind !== "reader" && x.kind !== "paper")) {
            const baseChip: ContextChip = {
              id: c.id,
              label: c.label,
              kind: c.kind,
              ref: c.ref,
              ...(c.text !== undefined ? { text: c.text } : {}),
              auto: false,
              pinned: true,
              repeat: false,
            };
            if (c.kind === "area" || c.kind === "image") {
              const img = await this.loadAttachment({
                messageId,
                slot: c.slot,
                attachmentId: c.attachmentId,
                annotationKey: c.ref.annotationKey,
              });
              if (img?.mime === "image/png") chips.push({ ...baseChip, image: { mime: "image/png", data: img.data } });
              else missingImage = true;
            } else chips.push(baseChip);
          }
          recovered = { text, chips, missingImage };
        }
        const commandId = this.host.uuid();
        await this.remote.call("dispatch", {
          type: "checkpoint.rollback",
          threadId,
          commandId,
          scopeId: target.scopeId,
          checkpointId: target.checkpointId,
        });
        return { gen, target, commandId, recovered };
      });
      const { gen, target, commandId, recovered } = prepared;
      const checkOutcome = (): { done: false } | { done: true; ok: true } | { done: true; err: ContractError } => {
        if (this.closed || this.generation !== gen || this.problem)
          return { done: true, err: error("offline", this.problem || "Connection interrupted while rewinding") };
        const cur = this.base?.projection;
        if (cur?.thread.rollbackFailure?.requestId === commandId)
          return { done: true, err: error("conflict", cur.thread.rollbackFailure.message || "T3 could not rewind this message") };
        if (cur?.runs.some((r) => r.id === target.runId && r.status === "rolled_back"))
          return { done: true, ok: true };
        if (cur?.thread.rollbackRequestId && cur.thread.rollbackRequestId !== commandId)
          return { done: true, err: stale() };
        return { done: false };
      };
      const immediate = checkOutcome();
      if (!immediate.done) {
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const finish = (err?: ContractError) => {
            if (settled) return;
            settled = true;
            this.refreshWaiters.delete(onRefresh);
            clearInterval(poller);
            clearTimeout(timer);
            if (err) reject(err);
            else resolve();
          };
          const onRefresh = () => {
            const outcome = checkOutcome();
            if (outcome.done) finish("err" in outcome ? outcome.err : undefined);
          };
          this.refreshWaiters.add(onRefresh);
          const poller = setInterval(() => {
            if (!this.closed && this.generation === gen) this.invalidate();
          }, 1500);
          const timer = setTimeout(() => {
            finish(error("offline", "Timed out waiting for T3 to rewind"));
          }, 60_000);
          this.invalidate();
        });
      } else if ("err" in immediate) throw immediate.err;
      return await this.serialize(async () => {
        this.sentPaperSession = null;
        const rolledBackMsgIds = new Set<string>([messageId]);
        for (const r of this.base?.projection.runs ?? []) {
          if (r.status === "rolled_back" && r.userMessageId) rolledBackMsgIds.add(r.userMessageId);
        }
        await this.persist((p) => {
          let sent = p.sent;
          for (const id of rolledBackMsgIds) {
            if (id in sent) {
              if (sent === p.sent) sent = { ...p.sent };
              delete sent[id];
            }
          }
          return {
            ...p,
            sent,
            ...(mode === "edit" && recovered
              ? { draft: { revision: p.draft.revision + 1, text: recovered.text, chips: recovered.chips } }
              : {}),
          };
        });
        if (
          mode === "edit" &&
          recovered &&
          (this.paper.draft.text !== recovered.text || this.paper.draft.chips !== recovered.chips)
        ) {
          this.draft({ revision: this.paper.draft.revision + 1, text: recovered.text, chips: recovered.chips });
        }
        await this.track();
        this.info = recovered?.missingImage
          ? "An image attachment could not be restored — re-attach it if needed"
          : undefined;
        return mode === "edit" && recovered ? { text: recovered.text, chips: recovered.chips } : undefined;
      });
    } finally {
      this.rewinding = false;
      this.publish();
    }
  }
  lease(origin: Origin): PaperHandle {
    this.leases++;
    this.lastOrigin = origin;
    let released = false;
    const watches = new Set<(v: ReadingView) => void>();
    const guard = () => {
      if (released || this.closed) throw stale();
    };
    const act = async <T>(fn: () => Promise<T>) => {
      guard();
      try {
        return await fn();
      } catch (e: any) {
        this.publish();
        if (["offline", "unsupported", "busy", "invalid", "stale", "conflict"].includes(e?.code)) throw e;
        throw error("offline", "Check the T3 connection and local storage");
      }
    };
    return {
      paperKey: origin.key,
      watch: (cb) => {
        guard();
        const listener = (v: ReadingView) =>
          cb(
            origin === this.lastOrigin
              ? v
              : {
                  ...v,
                  agentFilter: this.host.native?.filter(origin) ?? "unsupported",
                },
          );
        watches.add(listener);
        this.listeners.add(listener);
        cb(this.view(origin));
        return () => {
          watches.delete(listener);
          this.listeners.delete(listener);
        };
      },
      draft: (d) => {
        guard();
        this.draft(d);
      },
      compose: (i) => act(async () => {
        const { prepared } = await this.preparePaper(origin, i);
        const { text, chips, context } = this.compose(origin, i, prepared?.payload);
        return { text: context ? text + "\n\nHidden context\n" + JSON.stringify(context, null, 2) : text, chips };
      }),
      send: (i) => act(() => this.send(origin, i)),
      loadVisual: (ref) => act(async () => {
        const threadId = this.paper.threadId;
        if (!threadId) return null;
        await this.host.validate();
        return this.remote.call("visual", { ...ref, threadId });
      }),
      loadAttachment: (ref) => act(async () => {
        await this.host.validate();
        return this.loadAttachment(ref);
      }),
      listFigures: (opts) => act(async () => {
        await this.host.validate();
        return this.host.listFigures?.(origin, opts) ?? unsupported();
      }),
      renderFigure: (candidate) => act(async () => {
        await this.host.validate();
        return this.host.renderFigure?.(origin, candidate) ?? unsupported();
      }),
      rewind: (messageId, mode) => act(() => this.rewind(messageId, mode)),
      retryDelivery: (id) => act(() => this.serialize(() => this.recover(id, false))),
      abandon: (id) => act(() => this.serialize(() => this.recover(id, true))),
      interrupt: (runId) =>
        act(async () => {
          await this.host.validate();
          if (this.view().activeRunId !== runId) throw stale();
          const queued = this.base?.projection.runs.find((r) => r.id === runId)?.status === "queued";
          await this.remote.call("dispatch", {
            threadId: this.id,
            commandId: this.host.uuid(),
            runId,
            type: queued ? "queued-run.cancel" : "run.interrupt",
          });
          this.invalidate();
        }),
      earlier: () =>
        act(() =>
          this.serialize(async () => {
            await this.page(this.generation);
            await this.track();
            this.publish();
          }),
        ),
      reconnect: () =>
        act(() =>
          this.serialize(() => this.hydrate()).catch((e) => {
            this.fail(e);
            throw e;
          }),
        ),
      openT3: () =>
        act(async () => {
          const id = this.paper.threadId;
          if (!id || this.base?.projection.thread.id !== id) throw stale();
          this.host.open(id);
        }),
      select: (target) => act(() => this.select(target)),
      setRuntimeMode: this.config.profile === "main" ? (mode) => act(() => this.select(mode)) : undefined,
      respond: (id, value) => act(() => this.respond(id, value)),
      reattach: (ids) => act(() => this.serialize(() => this.reattach(ids))),
      dismissHandoff: (id) => act(() => this.serialize(() => this.dismissHandoff(id))),
      relink: (id, key) => act(() => this.serialize(() => this.relink(id, key))),
      correct: (edge, on) => act(() => this.serialize(() => this.correct(edge, on))),
      marks: (action, ids) => act(() => this.serialize(() => this.marks(action, ids))),
      agentFilter: (on) =>
        act(async () => {
          await this.host.validate();
          this.host.native?.filter(origin, on);
          this.publish();
        }),
      release: () => {
        if (released) return;
        released = true;
        for (const cb of watches) this.listeners.delete(cb);
        this.leases--;
        void this.store.flush(origin.key).catch((e) => this.fail(e));
        this.changed();
      },
    };
  }
  async stop() {
    this.closed = true;
    this.notifyRefreshWaiters();
    clearTimeout(this.retry);
    clearTimeout(this.syncTimeout);
    await this.queue;
    this.listeners.clear();
    if (this.sub) await this.remote.call("unsubscribe", { subscriptionId: this.sub }).catch(() => {});
  }
}

type Reveal = { paperKey: PaperKey; anchorId: string };
type AttachFigure = { paperKey: PaperKey; chip: ContextChip };
export function readingPort(
  config: T3RuntimeConfig,
  host: Host,
  store: Papers,
  remote: Transport,
): ReadingPort & {
  close(): Promise<void>;
  reveal(r: Reveal): void;
  attachFigure(r: AttachFigure): void;
  setLiveFigure(ev: AttachFigure | null): void;
  setFigureDragHover(active: boolean): void;
} {
  store.digest = host.digest;
  const controllers = new Map<PaperKey, Controller>();
  const listeners = new Set<(rows: readonly BackgroundRow[]) => void>();
  const reveals = new Set<(r: Reveal) => void>();
  const figureListeners = new Set<(r: AttachFigure) => void>();
  const liveFigureListeners = new Set<(r: AttachFigure | null) => void>();
  const dragHoverListeners = new Set<(active: boolean) => void>();
  let latestLiveFigure: AttachFigure | null = null;
  let queuedFigure: AttachFigure | undefined;
  let queued: Reveal | undefined;
  const stopObserving = host.observe?.(() => {
    for (const c of controllers.values()) c.libraryChanged();
  });
  let closed = false;
  function changed() {
    if (!listeners.size) return;
    const rows: BackgroundRow[] = [];
    for (const c of controllers.values())
      if (!c.leases) {
        const { paperKey, paperTitle: title, threadId, sync } = c.view();
        if (threadId)
          rows.push({
            paperKey,
            title,
            threadId,
            state: sync === "offline" ? "failed" : sync === "working" || sync === "approval" ? sync : "ready",
          });
      }
    for (const cb of listeners) cb(rows);
  }
  remote.onLink = (e) => {
    for (const c of controllers.values()) c.link(e);
  };
  return {
    async acquire(ref) {
      const origin = host.resolve(ref);
      await host.validate();
      const p = await store.get(origin.key);
      if (closed) throw stale();
      let c = controllers.get(origin.key);
      if (!c) {
        c = new Controller(config, origin, p, host, remote, store, changed);
        controllers.set(origin.key, c);
        c.start();
      } else if (!c.leases) c.start();
      const handle = c.lease(origin);
      changed();
      return handle;
    },
    background(cb) {
      listeners.add(cb);
      changed();
      return () => listeners.delete(cb);
    },
    async openPaper(key) {
      if (closed) throw stale();
      await host.validate();
      if (!host.openPaper) return unsupported();
      const [library, keyPart] = key.split(":");
      const origin = controllers.get(key)?.lastOrigin ?? host.resolve({ libraryID: Number(library), itemKey: keyPart });
      if (origin.key !== key) throw stale();
      await host.openPaper(origin);
    },
    attachFigure(r) {
      if (closed) return;
      if (!figureListeners.size) queuedFigure = r;
      else for (const cb of figureListeners) cb(r);
    },
    onAttachFigure(cb) {
      figureListeners.add(cb);
      if (queuedFigure) {
        const event = queuedFigure;
        queuedFigure = undefined;
        cb(event);
      }
      return () => figureListeners.delete(cb);
    },
    reveal(r) {
      if (closed) return;
      if (!reveals.size) queued = r;
      else for (const cb of reveals) cb(r);
    },
    onReveal(cb) {
      reveals.add(cb);
      if (queued) {
        const r = queued;
        queued = undefined;
        cb(r);
      }
      return () => reveals.delete(cb);
    },
    setLiveFigure(r) {
      if (closed) return;
      latestLiveFigure = r;
      for (const cb of liveFigureListeners) cb(r);
    },
    onLiveFigure(cb) {
      liveFigureListeners.add(cb);
      if (latestLiveFigure !== null) cb(latestLiveFigure);
      return () => liveFigureListeners.delete(cb);
    },
    setFigureDragHover(active) {
      if (closed) return;
      for (const cb of dragHoverListeners) cb(active);
    },
    onFigureDragHover(cb) {
      dragHoverListeners.add(cb);
      return () => dragHoverListeners.delete(cb);
    },
    async close() {
      closed = true;
      stopObserving?.();
      reveals.clear();
      figureListeners.clear();
      queuedFigure = undefined;
      latestLiveFigure = null;
      for (const cb of liveFigureListeners) cb(null);
      liveFigureListeners.clear();
      for (const cb of dragHoverListeners) cb(false);
      dragHoverListeners.clear();
      listeners.clear();
      try {
        await Promise.all([...controllers.values()].map((c) => c.stop()));
        await store.flush();
      } finally {
        await remote.close();
        controllers.clear();
      }
    },
  };
}
