# T3 Code Reading Workspace Setup

This fork extends [Zotero MCP / Zotero Agent](https://github.com/54yyyu/zotero-mcp) with a **T3 Code** backend and a quieter reading-margin UI:

- **T3 Code bridge** (`plugin/src/t3/bridge.ts`): connects Zotero Agent over loopback (`127.0.0.1:3773`) to your T3 Code server with scoped 1-hour session leases, multi-provider switching with portable handoffs, and approval cards.
- **Quiet Reading Margin UI**: slim header, native hidden paper context (`t3-context://`) with clean visible blockquotes, lazy-loaded sent-message thumbnails with lightbox/zoom, and an **Auto** toggle (off by default) for live PDF selection/figure context.
- **Inline `za-marks` proposals**: proposed highlights, areas, and notes stay off the PDF until you press **Add**, support per-mark and batch **Undo**, and offer an **Agent marks only** filter on supported Zotero 10 readers.
- **On-PDF figure workflow**: automatic SDT/PDF.js figure detection, click-to-highlight, cross-iframe pointer drag into the chat composer, and an interactive **8-handle adjustable crop** mode.

---

## Prerequisites

- **Zotero 10** (tested on 10.0.11, macOS)
- **T3 Code** running locally on `127.0.0.1:3773` with `~/.t3/bin/t3` available
- **Node 24+**
- **[`uv`](https://docs.astral.sh/uv/)** (for installing `zotero-cli`)

---

## Setup

### 1. Install `zotero-cli`

From the repository root:

```sh
uv tool install .
```

Verify `zotero-cli` is executable (typically `~/.local/bin/zotero-cli`).

### 2. Create a T3 Code reading workspace

1. Create a folder for your paper-reading workspace (for example, `~/Research/Literature`) and open it as a project in T3 Code.
2. Note your T3 **`projectId`** and **`environmentId`** (UUIDs from T3 Code's project/environment details).
3. Add an `AGENTS.md` (and optional symlink `CLAUDE.md -> AGENTS.md`) in that workspace folder with standing read-only and mark-proposal instructions:

`````markdown
# Literature Reading Workspace

This folder is used for reading and discussing academic papers alongside Zotero.

- **Read-only by default.** Do not edit, move, rename, or delete papers, PDFs, notes, or Zotero library data unless the user explicitly asks and authorizes the change. Follow any per-message Zotero profile or wrapper instructions sent in context.
- **Cite clearly.** Cite specific page numbers, sections, tables, or figure numbers when answering from a paper.
- **Proposed PDF marks (only when asked to mark/annotate the PDF).**
  - Never call `zotero-cli annotation create`, `update`, `delete`, or `batch` directly.
  - Instead, return **one** fenced `za-marks` JSON block with `v: 1`, the paper's `attachmentKey`, and `marks` entries using 1-based `page`, optional `comment`, and one of:
    - `kind: "highlight"` with exact `quote`
    - `kind: "area"` with `rect: [x, y, w, h]`
    - `kind: "note"` with `at: [x, y]`
  - Coordinates are normalized `[0..1]` from the top-left of the page. Respond to existing reader marks with separate notes.
  - Wrap the single `za-marks` block inside a collapsed HTML `<details>` block:

````html
<details><summary>Suggested N PDF marks</summary>

```za-marks
{"v":1,"attachmentKey":"...","marks":[...]}
```

</details>
````
`````

### 3. Configure `plugin/t3.local.json`

Copy the template and fill in your machine-specific values (`plugin/t3.local.json` is gitignored):

```sh
cp plugin/t3.example.json plugin/t3.local.json
```

Fields:

| Field | Required | Description |
|---|---|---|
| `profileDir` | Yes | Absolute path to your Zotero profile directory (from *Help → Troubleshooting Information → Profile Folder*) |
| `workspaceRoot` | Yes | Absolute path to your T3 reading workspace folder |
| `projectId` | Yes | UUID of your T3 Code reading project |
| `environmentId` | Yes | UUID of your T3 Code environment |
| `home` | No | Defaults to `os.homedir()` |
| `dataDir` | No | Defaults to `<home>/Zotero` |
| `port` | No | Zotero Local API port (defaults to `23119`) |
| `nodePath` | No | Path to Node 24+ binary (defaults to the Node running `build.mjs`) |
| `t3Bin` | No | Path to `t3` CLI (defaults to `<home>/.t3/bin/t3`) |
| `zoteroCliBin` | No | Path to `zotero-cli` binary (defaults to `<home>/.local/bin/zotero-cli`) |
| `runtimeMode` | No | Default T3 runtime mode for new paper threads: `approval-required` (default), `auto-accept-edits`, `auto`, or `full-access`. Trial builds always stay in `approval-required`. |
| `notebook` | No | Optional local Obsidian vault config (`{ "root": "/Users/yourname/ObsidianVault", "vault": "YourVault", "dirs": ["Library/Literature", "Library/Ideas", "Library/LabNotebook", "Library/Projects"], "reviewDir": "Review" }`). Enables the quiet **In your notebook** echo bar and `⋯ → Draft vault note…` / `Send to Review` cards (always disabled when omitted or in Trial). |

*(To run tests or CI builds without a local config, set `ZMC_T3_ALLOW_DEMO=1`. To target an isolated Trial profile on port `23217`, build with `ZMC_T3_PROFILE=trial`.)*

### 4. Create the read-only CLI wrapper & enable Zotero Local API

The plugin validates an exact read-only wrapper at `<profileDir>/zotero-chat/bin/zotero-cli` (no symlinks anywhere in the path):

```sh
mkdir -p -m 700 "<profileDir>/zotero-chat/bin"
cat > "<profileDir>/zotero-chat/bin/zotero-cli" <<'EOF'
#!/bin/sh
export ZOTERO_LOCAL=true ZOTERO_LOCAL_PORT=23119 ZOTERO_LOCAL_WRITE=false ZOTERO_DB_PATH="<dataDir>/zotero.sqlite"
unset ZOTERO_LOCAL_API_KEY ZOTERO_API_KEY ZOTERO_LOCAL_SERVER_ID
exec "<zoteroCliBin>" "$@"
EOF
chmod 700 "<profileDir>/zotero-chat/bin/zotero-cli"
```

Replace `<profileDir>`, `<dataDir>`, and `<zoteroCliBin>` with the exact values from `plugin/t3.local.json`.

In Zotero, enable **Settings → Advanced → Allow other applications on this computer to communicate with Zotero** (`extensions.zotero.httpServer.localAPI.enabled = true`).

### 5. Build and install the plugin

```sh
cd plugin
npm ci
npm run build
```

This writes `plugin/dist/zotero-agent.xpi`. In Zotero, open **Tools → Plugins**, click the gear menu → **Install Plugin From File…**, and select `plugin/dist/zotero-agent.xpi`.

---

## Privacy & safety notes

- **Read-only CLI wrapper:** `ZOTERO_LOCAL_WRITE=false` blocks writes via `zotero-cli`, though provider shell tools are **not** OS-sandboxed. By default new threads launch in **`approval-required`** mode so you can review command approval cards; if you opt into `auto` or another mode in `plugin/t3.local.json`, existing threads stay in their original mode until a new thread is created.
- **Local paper text cache:** To answer ordinary reading questions without shell tool calls, extracted PDF text (with `[p.N]` / printed page labels) is cached under `<profileDir>/zotero-chat/papers/` (never inside `workspaceRoot`) with LRU pruning (200 MB / 60 days). Each thread deduplicates sent page windows per active provider session so follow-up questions on the same page send no duplicate prose.
- **Loopback update URL:** `plugin/addon.json` keeps a dead loopback `updateUrl` so upstream auto-updates will not overwrite your local fork build.
- **Provider data controls:** Before opening unpublished manuscripts, check model-training toggles for each provider you enable in T3 Code and remember that switching providers sends text history to the new provider.
- **Zotero Sync:** Check **Settings → Sync → Sync full-text content** — Zotero defaults this to on, which uploads extracted PDF text to zotero.org.
