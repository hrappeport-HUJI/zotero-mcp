import { T3_TRIAL_LOCKED, type T3RuntimeConfig } from "../../src/t3/wire.ts";

const home = "/tmp/zotero-t3-demo";
const trialDir = home + "/Zotero Agent Trial";
export function demoConfig(trial: boolean): T3RuntimeConfig {
  const profileDir = trial ? trialDir + "/profile" : home + "/Zotero/Profiles/demo.default";
  const storageDir = profileDir + "/zotero-chat";
  return {
    profile: trial ? "trial" : "main", profileDir, storageDir,
    dataDir: trial ? trialDir + "/data" : home + "/ZoteroData",
    pendingDir: storageDir + "/t3-pending", indexPath: storageDir + "/t3-papers.json",
    port: trial ? 23217 : 23119,
    projectId: "00000000-0000-4000-8000-000000000001",
    environmentId: "00000000-0000-4000-8000-000000000002",
    workspaceRoot: home + "/Literature",
    home, nodePath: home + "/bin/node", t3Bin: home + "/.t3/bin/t3",
    zoteroCliBin: trial ? trialDir + "/.venv/bin/zotero-cli" : home + "/.local/bin/zotero-cli",
    cliWrapperPath: (trial ? trialDir : storageDir) + "/bin/zotero-cli",
    runtimeMode: "approval-required", notebook: null,
    sessionLabel: trial ? "zotero-agent-trial" : "zotero-agent",
  };
}
export const DEMO_CONFIG = demoConfig(T3_TRIAL_LOCKED);
export const PIN = { ...DEMO_CONFIG };
export const { storageDir: DATA, cliWrapperPath: CLI, profile: T3_PROFILE, runtimeMode: RUNTIME_MODE } = PIN;
