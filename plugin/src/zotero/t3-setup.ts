import type { PanelSettings, Spawner, T3SetupHost, T3Status } from "../types.ts";
import { findBinary } from "../agent/env.ts";
import { bridgeEnv, discoverT3 } from "../t3/client.ts";
import { absolutePath, fault, normalizedT3, runtimeOrigin, validateEnvironment } from "../t3/wire.ts";

export function native(path: string) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(path);
  return file;
}
export function rejectLinks(...paths: string[]) {
  for (const path of paths) {
    const file = native(path);
    // Ask about the link first. exists() follows dangling links, and some Gecko
    // versions throw for isSymlink() on a path which has never been created.
    let link;
    try { link = file.isSymlink(); }
    catch (e) { if (file.exists()) throw e; continue; }
    if (link) throw fault("conflict", "Unexpected T3 storage link");
  }
}
export async function read(path: string): Promise<string | null> {
  if (!(await IOUtils.exists(path))) return null;
  rejectLinks(path);
  return IOUtils.readUTF8(path);
}
export async function atomic(path: string, data: string | Uint8Array, permissions = 0o600) {
  const dir = PathUtils.parent(path), tmpPath = path + ".tmp";
  const verify = () => rejectLinks(PathUtils.parent(dir), dir, path, tmpPath);
  verify();
  await IOUtils.makeDirectory(dir, { createAncestors: true, ignoreExisting: true, permissions: 0o700 });
  verify();
  if (typeof data === "string") await IOUtils.writeUTF8(path, data, { tmpPath, flush: true });
  else await IOUtils.write(path, data, { tmpPath, flush: true });
  verify();
  await IOUtils.setPermissions(path, permissions);
}
function supported(spawner: Spawner) {
  return Services.appinfo.OS === "Darwin" || (!spawner.windows && native("/usr/sbin/lsof").exists());
}
export async function localTools(spawner: Spawner) {
  if (!supported(spawner)) throw fault("unsupported", "T3 Code requires macOS");
  const home = absolutePath(Services.dirsvc.get("Home", Ci.nsIFile).path);
  const t3Bin = home + "/.t3/bin/t3";
  if (!native(t3Bin).exists() || !native(t3Bin).isExecutable()) throw fault("missing", "Install T3 Code and its CLI");
  const env = bridgeEnv(home);
  const search = { ...env, PATH: (await spawner.baseEnv()).PATH || env.PATH };
  const nodePath = await findBinary(spawner, search, "node");
  const version = nodePath && await spawner.run(absolutePath(nodePath), ["-v"], { env, timeoutMs: 3000 }).catch(() => null);
  const text = version && version.code === 0 ? version.stdout.trim() : "";
  const major = /^v(\d+)\.\d+\.\d+$/.exec(text)?.[1];
  if (!nodePath || !major || Number(major) < 22)
    throw fault("unsupported", "Node 22+ required" + (major ? " (found " + text + ")" : ""));
  return { home, nodePath, t3Bin, search };
}
export async function validateNotebookRoot(path: string) {
  try {
    absolutePath(path);
    for (const dir of [path, path + "/Library", path + "/Library/Literature"]) {
      const file = native(dir);
      if (!file.exists() || !file.isDirectory() || file.isSymlink())
        return { ok: false, reason: "Choose a vault with a Library/Literature folder and no symbolic links." };
    }
    return { ok: true };
  } catch { return { ok: false, reason: "Choose a clean absolute path to an existing notebook folder." }; }
}

export function createT3Setup({ dataDir, spawner, getSettings, t3Locked }: {
  dataDir: string; spawner: Spawner; getSettings(): PanelSettings; t3Locked: boolean;
}): T3SetupHost {
  return {
    async status(): Promise<T3Status> {
      if (!supported(spawner)) return { supported: false, state: "not-installed" };
      let tools;
      try { tools = await localTools(spawner); }
      catch (e: any) {
        return { supported: true, state: e?.code === "missing" ? "not-installed" : "node-missing",
          detail: e?.retryable !== undefined ? e.message : "Check your Node.js installation" };
      }
      try {
        const origin = runtimeOrigin(JSON.parse(await IOUtils.readUTF8(tools.home + "/.t3/userdata/server-runtime.json")));
        const r = await spawner.run("/usr/bin/curl", ["-q", "-fs", "-m", "2", "--noproxy", "*", origin + "/.well-known/t3/environment"],
          { env: bridgeEnv(tools.home), timeoutMs: 3000 });
        if (r.code !== 0) return { supported: true, state: "not-running" };
        const { environmentId, serverVersion: version } = validateEnvironment(JSON.parse(r.stdout));
        const saved = normalizedT3(getSettings().t3);
        return { supported: true, version, environmentId, ...(saved?.environmentId === environmentId
          ? { state: "ready", projectName: saved.projectName ?? saved.workspaceRoot.split("/").pop() }
          : { state: "needs-project" }) };
      } catch (e: any) {
        return { supported: true, state: e?.code === "unsupported" ? "unsupported" : "not-running" };
      }
    },
    async discover() {
      if (t3Locked) throw fault("unsupported", "Trial project is fixed");
      const tools = await localTools(spawner);
      const result = await discoverT3(spawner, { read, atomic },
        { ...tools, baseDataDir: dataDir });
      let suggestedProjectId = result.projects.length === 1 ? result.projects[0]!.id : undefined;
      try {
        const index = JSON.parse(await read(dataDir + "/t3-papers.json") ?? "null");
        if (index?.profile === "main" && index.environmentId === result.environmentId && result.projects.some(p => p.id === index.projectId))
          suggestedProjectId = index.projectId;
      } catch { /* A legacy index is only a suggestion. */ }
      return { ...result, suggestedProjectId };
    },
    validateNotebookRoot,
    async openT3App() {
      await Zotero.launchURL("t3code://");
    },
  };
}
