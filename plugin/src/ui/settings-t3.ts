// T3 Code as a choice beside the ACP agents: its status in words, and the setup card (project, mode for new papers,
// optional vault) shown under its radio on the welcome and inside the Agent card of the settings. What the user picks
// here is a draft until "Use T3 Code" saves it whole, so a half-configured binding is never written. Labels are English
// literals on purpose: no catalog keys for a macOS-only provider.
import type { PanelSettings, SettingsHost, T3DiscoveryResult, T3RuntimeMode, T3Settings, T3Status } from "../types.ts";
import { errMessage, h, icon } from "./dom.ts";
import type { Kid } from "./dom.ts";
import { activeProvider, isValidT3, shortPath, t3BindingKey } from "./settings-model.ts";
import type { ProviderId } from "./settings-model.ts";
import { hint, select, selectField } from "./settings-parts.ts";
import { t } from "../i18n.ts";

export const T3_HISTORY_NOTE = "T3 threads live in T3 Code: clearing the history here doesn't delete them.";
export const t3TranslateNote = (agent: string): string => `Translate runs on ${agent}, not T3`;
const LOCKED_NOTE = "This Trial build is locked to its T3 Code trial project. The agent and the project can't be changed here.";

/** Full access is left out on purpose: it is only ever set in T3 Code itself, per thread. */
export const MODES: { id: T3RuntimeMode; label: string; short: string }[] = [
  { id: "approval-required", label: "Ask before acting", short: "Ask" },
  { id: "auto-accept-edits", label: "Auto-accept edits", short: "Auto-edit" },
  { id: "auto", label: "Auto", short: "Auto" },
];

export function t3StatusText(s: T3Status): string {
  switch (s.state) {
    case "not-installed": return "Not installed";
    case "node-missing": return s.detail || "Node 22+ required";
    case "not-running": return "Installed, not running";
    case "unsupported": return s.version ? `Version ${s.version} isn't supported` : "Version isn't supported";
    case "needs-project": return "Running, choose a project";
    case "ready": return s.projectName ? `Ready · ${s.projectName}` : "Ready";
  }
}

export interface T3Choice {
  /** Offered in the pickers: the host can set T3 up, and this platform is not known to be unsupported. */
  readonly visible: boolean;
  readonly locked: boolean;
  /** What the pickers show as chosen: T3 also while it is only being set up (nothing saved yet). */
  shown(): ProviderId;
  /** The user clicked T3 Code: show its card, and read the projects if T3 is running. */
  pick(): void;
  /** The user went to another agent, or the settings were reset: whatever was being set up here is dropped. */
  drop(): void;
  statusText(): string;
  readonly ready: boolean;
  card(): HTMLElement;
}

export function t3Choice(host: Pick<SettingsHost, "getSettings" | "setSettings" | "chooseFolder" | "t3Setup" | "t3Locked">, o: { rerender(): void; saved(): void }): T3Choice {
  const setup = host.t3Setup;
  const locked = !!host.t3Locked;
  let picking = false;
  let status: T3Status | null = null;
  let statusError = "";
  let statusRun: Promise<void> | null = null;
  /** The saved binding, and its project's name. */
  const savedKey = () => { const s = host.getSettings().t3; return `${t3BindingKey(s)} ${s?.projectName ?? ""}`; };
  /** What savedKey() was when the status was last looked at. */
  let statusKey = "";
  let found: T3DiscoveryResult | null = null;
  let discovering = false;
  let discoverError = "";
  // Only what the user changed; everything else follows the saved binding, also when another window rewrites it.
  let draft: { projectId?: string; mode?: T3RuntimeMode; vault?: string } = {};
  let vaultError = "";
  let vaultBusy = false;
  let saving = false;
  let saveError = "";

  const visible = () => !!setup && status?.supported !== false;
  const active = () => activeProvider(host.getSettings()) === "t3";
  /** Asked on every render, which is also how a binding saved here or elsewhere gets here: the status names its project. */
  const shown = (): ProviderId => {
    if (!locked && !statusRun && savedKey() !== statusKey) void checkStatus();
    return locked || (visible() && (picking || active())) ? "t3" : host.getSettings().backend;
  };
  const running = () => status?.state === "ready" || status?.state === "needs-project";

  /** Passive: it only looks. Once more when the binding was changed meanwhile: that answer may name the old project. */
  function checkStatus(): Promise<void> {
    if (!setup) return Promise.resolve();
    return (statusRun ??= (async () => {
      do {
        statusKey = savedKey();
        try { status = await setup.status(); statusError = ""; }
        catch (e) { status = null; statusError = errMessage(e); }
      } while (savedKey() !== statusKey);
    })().finally(() => { statusRun = null; o.rerender(); }));
  }

  /** Talks to T3 Code: only ever from a click (T3 Code itself, ↻ or Retry). */
  async function discover(): Promise<void> {
    if (!setup || discovering) return;
    discovering = true;
    discoverError = "";
    o.rerender();
    try { found = await setup.discover(); } catch (e) { discoverError = errMessage(e); }
    discovering = false;
    o.rerender();
  }

  // ───────────── the draft ─────────────

  const saved = (): T3Settings | undefined => { const s = host.getSettings().t3; return isValidT3(s) ? s : undefined; };
  function projectId(): string {
    const s = saved();
    if (!found) return draft.projectId ?? s?.projectId ?? "";
    const has = (id: string | undefined): id is string => !!id && !!found?.projects.some((p) => p.id === id);
    return [draft.projectId, s?.projectId, found.suggestedProjectId].find(has) ?? "";
  }
  function mode(): T3RuntimeMode {
    const m = draft.mode ?? saved()?.runtimeMode ?? "auto";
    return MODES.find((x) => x.id === m)?.id ?? "approval-required";
  }
  const vault = () => draft.vault ?? saved()?.notebookRoot ?? "";

  /** The complete binding the card describes, or null while no project is chosen. */
  function candidate(): T3Settings | null {
    const id = projectId();
    const s = saved();
    const p = found?.projects.find((x) => x.id === id);
    const base = p && found
      ? { environmentId: found.environmentId, projectId: p.id, workspaceRoot: p.workspaceRoot, projectName: p.name }
      : !found && s && s.projectId === id
        ? { environmentId: s.environmentId, projectId: s.projectId, workspaceRoot: s.workspaceRoot, ...(s.projectName ? { projectName: s.projectName } : {}) }
        : null;
    if (!base) return null;
    const next: T3Settings = { enabled: true, ...base, runtimeMode: mode(), ...(vault() ? { notebookRoot: vault() } : {}) };
    return isValidT3(next) ? next : null;
  }

  async function use(): Promise<void> {
    const next = candidate();
    if (!next || saving || vaultBusy) return;
    saving = true;
    saveError = "";
    o.rerender();
    try {
      await host.setSettings({ t3: next } satisfies Partial<PanelSettings>);
      draft = {};
      picking = false;
    } catch (e) { saveError = t("settings.saveFailed", { error: errMessage(e) }); }
    saving = false;
    if (saveError) o.rerender(); else o.saved();
  }

  async function chooseVault(): Promise<void> {
    if (vaultBusy) return;
    vaultError = "";
    vaultBusy = true;
    o.rerender();
    try {
      const path = await host.chooseFolder(vault() || undefined);
      if (path) {
        const v = setup?.validateNotebookRoot ? await setup.validateNotebookRoot(path) : { ok: true };
        if (v.ok) draft.vault = path; else vaultError = ("reason" in v && v.reason) || "This folder can't be used as a vault.";
      }
    } catch (e) { vaultError = errMessage(e); }
    vaultBusy = false;
    o.rerender();
  }

  // ───────────── the card ─────────────

  const btn = (label: string, onclick: () => void, x: { solid?: boolean; disabled?: boolean; fid?: string } = {}) =>
    h(`button.btn.btn--sm${x.solid ? ".btn--solid" : ""}`, { type: "button", disabled: x.disabled ? true : null, dataset: { fid: x.fid ?? `t3:${label}` }, onclick }, label);
  const alert = (title: string, detail: string, action?: Kid) => h("div.inlineerr", { role: "alert" }, icon("warn"),
    h("div.inlineerr__tx", null, h("div.inlineerr__t", null, title), detail ? h("div.inlineerr__d", null, detail) : null), action);

  function statusRow(): HTMLElement {
    const openApp = setup?.openT3App?.bind(setup);
    return h("div.t3set__st", { role: "status" },
      h(`span.t3set__led${status?.state === "ready" ? ".t3set__led--ok" : ""}`, { "aria-hidden": "true" }),
      h("span.t3set__stt", null, statusText()),
      status?.state === "not-running" && openApp
        ? btn("Open T3 Code", () => void openApp().then(() => checkStatus(), (e) => { statusError = errMessage(e); status = null; o.rerender(); }))
        : null);
  }

  function projectField(): HTMLElement {
    const s = saved();
    const id = projectId();
    const list = found
      ? found.projects.map((p) => ({ id: p.id, label: `${p.name} — ${shortPath(p.workspaceRoot)}` }))
      : s ? [{ id: s.projectId, label: `${s.projectName ? `${s.projectName} — ` : ""}${shortPath(s.workspaceRoot)}` }] : [];
    const none = discovering ? "Loading projects…" : found && !found.projects.length ? "No projects in T3 Code yet" : "Choose a project…";
    return h("div.field", null, h("span.field__l", null, "Project"),
      h("div.t3set__row", null,
        select("T3 project", id ? list : [{ id: "", label: none }, ...list], id, (v) => { draft.projectId = v; o.rerender(); }),
        h("button.iconbtn.iconbtn--sm.t3set__refresh", { type: "button", title: "Refresh projects", "aria-label": "Refresh projects", disabled: discovering ? true : null, dataset: { fid: "t3:refresh" },
          onclick: () => { void checkStatus(); void discover(); } }, icon("retry"))),
      discoverError ? alert("Couldn't read the projects from T3 Code", discoverError, btn("Retry", () => { void checkStatus(); void discover(); })) : null,
      found && s && !found.projects.some((p) => p.id === s.projectId) ? hint("The saved project is no longer in T3 Code. Choose another one.") : null);
  }

  function vaultField(): HTMLElement {
    const path = vault();
    return h("div.field", null, h("span.field__l", null, "Obsidian vault (optional)"),
      h("div.folder", { title: path || null }, icon("folder"), h("span.folder__p", null, path ? shortPath(path) : "Off")),
      h("div.t3set__acts", null,
        btn("Choose folder…", () => void chooseVault(), { disabled: vaultBusy }),
        path ? btn("Clear", () => { draft.vault = ""; vaultError = ""; o.rerender(); }, { disabled: vaultBusy }) : null),
      vaultError ? alert("This vault can't be used", vaultError) : null);
  }

  function card(): HTMLElement {
    if (locked) return h("div.t3set.t3set--locked", { role: "group", "aria-label": "T3 Code" }, hint(LOCKED_NOTE));
    const s = saved();
    const next = candidate();
    const on = active();
    const dirty = !on || !next || t3BindingKey(next) !== t3BindingKey(s);
    return h("div.t3set", { role: "group", "aria-label": "T3 Code setup" },
      statusRow(),
      status?.state === "not-installed" ? hint("Get T3 Code: install the app, open it once, then refresh.") : null,
      status?.state === "not-running" && s ? hint("Your saved project is kept. T3 Code has to be running to chat.") : null,
      projectField(),
      selectField("New papers", MODES, mode(), (v) => { draft.mode = v as T3RuntimeMode; o.rerender(); }),
      hint("Use the shield in a chat to change its permissions. Auto can still ask about higher-risk actions."),
      s?.runtimeMode === "full-access" && !draft.mode ? hint("Full access was saved before and isn't offered here. Saving changes it to Ask before acting.") : null,
      vaultField(),
      saveError ? alert(saveError, "") : null,
      dirty
        ? h("div.t3set__acts", null, btn("Use T3 Code", () => void use(), { solid: true, disabled: !next || saving || vaultBusy, fid: "t3:use" }))
        : hint("T3 Code is in use."));
  }

  function statusText(): string { return status ? t3StatusText(status) : statusError ? `Couldn't check T3 Code: ${statusError}` : t("common.checking"); }

  if (setup) void checkStatus();
  return {
    get visible() { return visible(); },
    locked,
    shown,
    pick() {
      picking = true;
      o.rerender();
      void (async () => {
        await statusRun;
        if (!running()) await checkStatus(); // it may have been started since the last look
        if (shown() === "t3" && !found && running()) await discover();
      })();
    },
    drop() { picking = false; draft = {}; vaultError = saveError = ""; },
    statusText,
    get ready() { return status?.state === "ready"; },
    card,
  };
}
