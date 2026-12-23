// PanelHost: what ui/ gets. This is the only place that knows both the UI's needs and Zotero's APIs.
import type { AgentRuntime, BackendId, Catalog, ContextChip, PanelHost, Spawner } from "../types.ts";
import { BACKENDS, CALLOUT_GUIDE, DRAWING_GUIDE, FORMAT_GUIDE, TOOL_SHEET, buildBrief, catalogOf, createRuntime, dirnameOf, handoffTarget, isNative, prepareWorkspace, resumeCommand } from "../agent/index.ts";
import { ContextTracker, stripBidi } from "./context.ts";
import { describeContext } from "./describe.ts";
import { dropChips } from "./drop.ts";
import { createDoctor, findCli } from "./doctor.ts";
import * as keychain from "./keychain.ts";
import { saveNote } from "./note.ts";
import { pageChip, pageHit } from "./page.ts";
import { createPapers } from "./paper.ts";
import { openTarget } from "./open.ts";
import { chipForHit, search } from "./search.ts";
import { createGeckoSpawner } from "./spawn-gecko.ts";
import { createSettingsHost } from "./settings-host.ts";
import { consumeDraggedFigure, createSentImages, livePDF, onAttachFigure, onFigureDragHover, onLiveFigure, openExternalUrl, resolveOrigin } from "./reading.ts";
import { detectFigures, renderFigureCrop } from "./t3-figures.ts";
import { T3_TRIAL_LOCKED, TRIAL_BUILD_CONFIG } from "../t3/wire.ts";
import { createT3Host, openT3Host, sanitizeTrialHint } from "./t3-host.ts";
import { t } from "../i18n.ts";

export interface HostBundle {
  host: PanelHost;
  spawner: Spawner;
  context: ContextTracker;
  /** chooseImage without the picker: the in-Zotero test imports a file through it. */
  importImage(path: string): Promise<{ name: string; dataUrl: string }>;
  /** The user is about to write (the composer has focus): start preparing the focused PDF's text. */
  prefetchPaper(): void;
  /** A catalog this panel has read, for Zotero's Settings pane, which must not start an agent to show one. */
  knownCatalog(b: BackendId): Catalog | undefined;
  dispose(): void;
}

export function createHost(opts: { id: string; version: string; win: any; dataDir: string }): HostBundle {
  const { dataDir } = opts;
  const spawner = createGeckoSpawner();
  const sh = createSettingsHost(opts, spawner);
  let trial;
  if (T3_TRIAL_LOCKED && TRIAL_BUILD_CONFIG) {
    try { trial = createT3Host(TRIAL_BUILD_CONFIG, dataDir, spawner); }
    catch { Zotero.logError(new Error("Check the isolated Trial profile and Local API")); }
  }
  try {
    return assembleHost(opts, sh, spawner, trial);
  } catch (e) {
    trial?.dispose();
    sh.dispose();
    throw e;
  }
}

function assembleHost(opts: Parameters<typeof createHost>[0], sh: ReturnType<typeof createSettingsHost>, spawner: Spawner, trial?: ReturnType<typeof createT3Host>): HostBundle {
  const { win, dataDir } = opts;
  const { settings, store, images, skills, chatFolder, defaultFolder } = sh;
  const context = new ContextTracker(opts.id);
  context.start(win);
  const base = createRuntime({ spawner, bridgeDir: PathUtils.join(dataDir, "bridges"), customAgent: () => settings().customAgent });
  const known = new Map<BackendId, Catalog>();
  // What each backend offers (models, modes, efforts), as its sessions said, kept across runs: the pickers show it when
  // the panel opens without an agent being started to ask. A bridge of another version is asked again (by the first chat).
  const catalogFile = PathUtils.join(dataDir, "catalogs.json");
  const bridgeOf = (b: BackendId): string => (b === "custom" || isNative(BACKENDS[b]) ? "" : BACKENDS[b].version);
  type Kept = Record<string, { bridge: string; catalog: Catalog } | undefined>;
  let kept: Promise<Kept> | null = null;
  const readKept = () => (kept ??= IOUtils.readUTF8(catalogFile).then((text: string) => (JSON.parse(text) ?? {}) as Kept).catch(() => ({} as Kept)));
  async function remember(b: BackendId, catalog: Catalog): Promise<void> {
    known.set(b, catalog);
    if (b === "custom") return; // its command may change with every save: never kept
    const all = await readKept();
    const next = { bridge: bridgeOf(b), catalog };
    if (JSON.stringify(all[b]) === JSON.stringify(next)) return;
    all[b] = next;
    await IOUtils.makeDirectory(dataDir, { createAncestors: true, ignoreExisting: true });
    await IOUtils.writeUTF8(catalogFile, JSON.stringify(all), { tmpPath: `${catalogFile}.tmp` });
  }
  // Wherever zotero-cli is, the agent's shell must find it: its folder goes on the agent's PATH.
  const runtime: AgentRuntime = {
    ...base,
    catalog: (b) => base.catalog(b).then((c) => { void remember(b, c).catch((e) => Zotero.logError(e)); return c; }),
    async cached(b) {
      if (b === "custom") return undefined;
      const hit = known.get(b);
      if (hit) return hit;
      const k = (await readKept())[b];
      if (!k || k.bridge !== bridgeOf(b) || !Array.isArray(k.catalog?.models)) return undefined;
      known.set(b, k.catalog);
      return k.catalog;
    },
    async start(o) {
      const cli = await findCli(spawner, await spawner.baseEnv());
      const session = await base.start(cli ? { ...o, path: [dirnameOf(cli), ...(o.path ?? [])] } : o);
      // A chat's session has just said what the backend offers.
      if (!o.locked && !o.ephemeral) void remember(o.backend, catalogOf(session, o, known.get(o.backend))).catch((e) => Zotero.logError(e));
      return session;
    },
  };
  let lease = trial;
  let disposed = false;
  let operations = Promise.resolve();
  function serialize<T>(fn: () => Promise<T>) {
    const work = operations.then(fn);
    operations = work.then(() => {}, () => {});
    return work;
  }
  const check = createDoctor({ win, spawner, runtime, settings, get trial() { return lease; } });
  // Agent folders whose zotero-cli skill this run has already brought up to date (`folder`, then where zotero-cli is).
  const prepared = new Set<string>();
  const doctor = () => { prepared.clear(); return check(); };
  const papers = createPapers({ dataDir, defaultFolder, chatFolder });
  // The context settings decide what the tracker hands over, wherever they were changed.
  const offSettings = sh.host.onSettingsChange(() => context.refresh());

  const sent = createSentImages(dataDir);
  function activeOrigin() {
    const att = context.activeReader(win)?._item;
    return livePDF(att) ? resolveOrigin({ libraryID: att.libraryID, attachmentKey: att.key }) : null;
  }

  const host: PanelHost = {
    ...sh.host,
    t3: trial?.port,
    openT3: () => serialize(async () => {
      if (disposed) throw new Error("Panel closed");
      lease ??= await openT3Host(dataDir, spawner, settings);
      if (disposed) {
        await lease.dispose();
        lease = undefined;
        throw new Error("Panel closed");
      }
      return lease.port;
    }),
    closeT3: () => serialize(async () => {
      const old = lease;
      lease = undefined;
      await old?.dispose();
    }),
    reading: {
      async listFigures(options) {
        const origin = activeOrigin();
        return origin ? detectFigures(origin, options) : [];
      },
      async renderFigure(candidate) {
        const { ref, paperKey } = candidate;
        const origin = ref === undefined ? activeOrigin() : resolveOrigin(ref);
        if (!origin) throw new Error("Open the PDF in Zotero");
        if (paperKey !== undefined && origin.key !== paperKey)
          throw new Error("This figure belongs to a different paper");
        if (ref) {
          const { libraryID, itemKey, attachmentKey } = ref;
          if (itemKey !== undefined && origin.key !== `${libraryID}:${itemKey}`)
            throw new Error("The figure attachment no longer belongs to this paper");
          // A standalone attachment is its own paper, even when it is not a PDF.
          if (!origin.attachments?.some((key) =>
            (attachmentKey === undefined || key === attachmentKey) && livePDF(Zotero.Items.getByLibraryAndKey(libraryID, key))))
            throw new Error("The original PDF is unavailable");
        }
        return renderFigureCrop(origin, candidate);
      },
      onAttachFigure, onLiveFigure, onFigureDragHover, consumeDraggedFigure, openExternalUrl,
      saveSentImage: sent.saveSentImage, loadSentImage: sent.loadSentImage,
    },
    handoffTarget: (s) => handoffTarget(s.backend, s.cwd, s.agentSessionId),
    runtime,
    currentContext() {
      const s = settings();
      if (!lease && !T3_TRIAL_LOCKED && !s.followFocus) return [];
      return context.current(win)
        .filter((c) => s.attachSelection || c.kind !== "selection")
        .map((c) => {
          if (c.kind === "area" && !s.attachAreas) return { ...c, image: undefined };
          if ((lease || T3_TRIAL_LOCKED) && c.kind === "reader" && c.text) return { ...c, text: sanitizeTrialHint(c.text, lease?.config.cliWrapperPath) };
          return c;
        });
    },
    onContextChange: (cb) => context.on(cb),
    async search(q) {
      const reader = context.activeReader(win);
      const page = reader ? pageHit(reader, q) : null;
      const hits = await search(win, q, reader?._item ?? null);
      return page ? [page, ...hits] : hits;
    },
    async chipFor(hit) {
      if (hit.kind === "page") return pageChip(win, context.activeReader(win), hit);
      let text: string | undefined;
      if (hit.kind === "annotation" && hit.ref.annotationKey) {
        const a = Zotero.Items.getByLibraryAndKey(hit.ref.libraryID, hit.ref.annotationKey);
        text = a?.annotationText || a?.annotationComment || undefined;
      }
      return chipForHit(hit, text);
    },
    open: (target) => openTarget(win, target),
    dropChips: (data) => dropChips(context, data),
    paperContext: (chips, ready) => papers.context(chips, ready),
    describeContext: (chips: ContextChip[]) => describeContext(chips),

    async setSettings(patch) {
      const auto = patch.autoAttach ?? patch.t3AutoAttach;
      await sh.host.setSettings(auto === undefined ? patch : { ...patch, autoAttach: auto, t3AutoAttach: auto });
      context.refresh();
    },
    async resetSettings() { await sh.host.resetSettings(); context.refresh(); },

    sessions: () => store.sessions(),
    loadEvents: (id) => store.loadEvents(id),
    appendEvent: (s, ev) => store.appendEvent(s, ev),
    async deleteSession(id) {
      await store.deleteSession(id);
      await sent.deleteSessionImages(id).catch((e) => Zotero.logError(e));
    },
    async clearHistory() {
      await sh.host.clearHistory();
      await sent.clearAllSentImages().catch((e) => Zotero.logError(e));
    },
    renameSession: (id, title) => store.renameSession(id, title),
    paperTitle(chips: ContextChip[]): string | null {
      // The same resolution describe.ts gives the <zotero-context> block: the open reader's paper, else the first item chip.
      const ref = chips.find((c) => c.kind === "reader" && c.ref.itemKey)?.ref ?? chips.find((c) => c.kind === "item" && c.ref.itemKey)?.ref;
      if (!ref?.itemKey) return null;
      const item = Zotero.Items.getByLibraryAndKey(ref.libraryID, ref.itemKey);
      const title = item ? stripBidi(String(item.getDisplayTitle() ?? "")) : "";
      return title || null;
    },
    async saveFile(name, data, mime) {
      const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
      const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase() ?? "";
      fp.init(win.browsingContext, t("common.save"), Ci.nsIFilePicker.modeSave);
      fp.defaultString = name;
      if (ext) { fp.appendFilter(`${ext.toUpperCase()} (${mime})`, `*.${ext}`); fp.defaultExtension = ext; }
      const result: number = await new Promise((r) => fp.open(r));
      if (result !== Ci.nsIFilePicker.returnOK && result !== Ci.nsIFilePicker.returnReplace) return null;
      let path: string = fp.file.path;
      if (ext && !path.toLowerCase().endsWith(`.${ext}`)) path += `.${ext}`;
      if (typeof data === "string") await IOUtils.writeUTF8(path, data);
      else await IOUtils.write(path, data);
      return path;
    },
    saveNote: (note) => saveNote(win, context, note),
    resumeCommand: (s) => resumeCommand(s.backend, s.cwd, s.agentSessionId),

    doctor,
    async prepareSession(resumeIn, backend) {
      const env = await spawner.baseEnv();
      const zoteroCli = await findCli(spawner, env);
      // A chat being resumed runs in the folder it started in; agents look a session up by its folder.
      const dir = resumeIn || chatFolder();
      // The installer is a Python start per call, and every new chat is a session: it runs once per folder and Zotero
      // run (a newer zotero-cli's skill arrives with the next start, or with Recheck), unless the skill is not there.
      const done = `${dir}\n${zoteroCli ?? ""}`;
      let cwd = dir;
      if (!prepared.has(done) || !(await IOUtils.exists(PathUtils.join(dir, ".claude", "skills", "zotero-cli", "SKILL.md")).catch(() => false))) {
        cwd = await prepareWorkspace(spawner, dir, { ...(zoteroCli ? { zoteroCli } : {}), refresh: dir === defaultFolder() });
        prepared.add(done);
      }
      const s = settings();
      const b = backend ?? s.backend;
      // The skills that are on go into the agent's folder (Claude and Codex also find them there by themselves).
      await skills.sync(cwd, (await skills.host.list()).filter((k) => !s.skills?.[k.name]?.off).map((k) => k.name)).catch((e) => Zotero.logError(e));
      const key = s.auth[b] === "api-key" ? await keychain.getApiKey(b) : null;
      const varName = keychain.API_KEY_ENV[b];
      return { cwd, brief: `${buildBrief()}\n\n${TOOL_SHEET}\n\n${DRAWING_GUIDE}\n\n${CALLOUT_GUIDE}\n\n${FORMAT_GUIDE}`, env: key && varName ? { [varName]: key } : {} };
    },
  };
  return {
    host, spawner, context,
    prefetchPaper: () => { if (!lease && !T3_TRIAL_LOCKED) papers.prefetch(host.currentContext()); },
    importImage: images.importImage,
    knownCatalog: (b) => b === "custom" ? undefined : known.get(b),
    dispose() {
      disposed = true;
      void lease?.dispose();
      lease = undefined;
      offSettings();
      sh.dispose();
      context.stop();
    },
  };
}
