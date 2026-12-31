# T3 Code Reading Workspace Setup

This fork extends [Zotero MCP / Zotero Agent](https://github.com/54yyyu/zotero-mcp) with a single universal `.xpi` that defaults to **Stock ACP** (`Claude Code`, `Codex`, `pi`, `OpenCode`, `Custom`) and offers **T3 Code** as a runtime option in the provider picker (macOS):

- **T3 Code bridge** (`plugin/src/t3/bridge.ts`): bundled generically into the lazy `panel.js` with zero personal paths, UUIDs, or build-time config. Connects over loopback (`127.0.0.1:3773`) with scoped session leases, multi-provider switching with portable handoffs, and approval cards.
- **Quiet Reading Margin UI** includes a slim header, hidden paper context (`t3-context://`), visible blockquotes, zoomable thumbnails, per-chat permissions and an **Attach selections** toggle for live PDF selections and figures.
- **Inline `za-marks` proposals**: proposed highlights, areas, and notes stay off the PDF until you press **Add**, support per-mark and batch **Undo**, and offer an **Agent marks only** filter on supported Zotero 10 readers.
- **On-PDF figure workflow**: automatic SDT/PDF.js figure detection, click-to-highlight, cross-iframe pointer drag into the chat composer, and an interactive **8-handle adjustable crop** mode (hold `C` to crop/resize).

---

## Prerequisites

- **Zotero 10** (macOS for T3 Code mode)
- **T3 Code** running locally on `127.0.0.1:3773` with `~/.t3/bin/t3` available
- **Node 22+**
- **[`uv`](https://docs.astral.sh/uv/)** (for installing `zotero-cli`)

---

## Setup

### 1. Install `zotero-cli` and enable Zotero Local API

From the repository root:

```sh
uv tool install .
```

Verify `zotero-cli` is executable (typically `~/.local/bin/zotero-cli`).

In Zotero, enable **Settings → Advanced → Allow other applications on this computer to communicate with Zotero** (`extensions.zotero.httpServer.localAPI.enabled = true`, default port `23119`).

### 2. Create a T3 Code reading workspace

1. Create a folder for your paper-reading workspace (for example, `~/Research/Literature`) and open it as a project in T3 Code.
2. Add an `AGENTS.md` (and optional symlink `CLAUDE.md -> AGENTS.md`) in that workspace folder with standing read-only and mark-proposal instructions:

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

### 3. Build and install the single universal `.xpi`

```sh
cd plugin
npm ci
npm run build
```

No `t3.local.json` or separate T3 build is required. This writes `plugin/dist/zotero-agent.xpi`. In Zotero, open **Tools → Plugins**, click the gear menu → **Install Plugin From File…**, and select `plugin/dist/zotero-agent.xpi`.

### 4. Select T3 Code in Welcome or Settings

1. Open the Zotero Agent panel (or **Zotero → Settings → Zotero Agent**).
2. Under **Agent**, select **T3 Code** (no UUID hunting required).
3. Click the refresh button (`↻`) if needed to load active projects from your local T3 Code server, and pick your reading workspace from the dropdown.
4. Choose the **New papers** mode. **Auto** (`auto`) is the default for a fresh setup. The other options are **Ask before acting** (`approval-required`) and **Auto-accept edits** (`auto-accept-edits`). Existing settings are preserved.
5. *(Optional)* Choose an **Obsidian vault** folder (off by default; expects `Library/Literature` and `Review`) to enable the quiet **In your notebook** echo bar and `⋯ → Draft vault note…` / **Send to Review** cards.
6. Click **Use T3 Code**.

You can switch back to Stock ACP anytime via **⋯ → Settings** inside the T3 reading header (or the Settings button on offline/error screens) without reinstalling the add-on. Translate continues running on your last selected ACP agent.

### Chat controls

Click the shield next to Send to choose permissions for the current paper. You can do this before the first message or between turns. Existing chats sync the change with T3 Code. The **New papers** default stays the same. Only T3 Code can grant Full access.

The chain button, **Attach selections**, automatically includes live PDF selections, highlights and figures in your message when enabled. It starts off. In narrow panels the chain icon appears on its own.

### Exporting a figure

Hover over a detected figure in the PDF and click the overlapping squares to copy the image, or the download arrow to save a PNG. To export part of a figure, select it, hold **C**, drag over the area and release **C**. The toolbar now acts on that crop. You can also use the crop icon. In the chat preview, **Copy image** and **Save PNG** work on the current crop even before you apply it. Neither action sends a message.

Keep the source PDF open. Zotero Agent redraws the selection in the PDF's original colors, independent of zoom and the chat thumbnail. It uses the largest size that fits within 33,554,432 pixels and 16,384 pixels per side to limit memory use. Vector lines and text scale up cleanly. Scans and photos retain the detail available in the original.

### Automatic wrapper & per-project storage

- **Read-only CLI wrapper:** When T3 opens, Zotero Agent automatically generates and verifies a hardened read-only wrapper at `<profileDir>/zotero-chat/bin/zotero-cli` (no manual shell script step). It runs with an isolated `HOME` (`<profileDir>/zotero-chat/cli-home`), `ZOTERO_NO_CLAUDE=true`, `ZOTERO_LOCAL=true`, `ZOTERO_LOCAL_PORT=23119`, `ZOTERO_LOCAL_WRITE=false`, API keys unset, strict symlink checks, and a read-only subcommand allowlist (allowing group library reads with validated `ZOTERO_LIBRARY_ID`/`ZOTERO_LIBRARY_TYPE`).
- **Per-project storage:** T3 paper indexes, drafts, pending uploads, anchors, and cached previews live under `<profileDir>/zotero-chat/t3-projects/<environmentId>_<projectId>/`. Existing legacy `<profileDir>/zotero-chat/t3-papers.json` indexes continue to be used in place for their matching project. Switching projects or switching to Stock ACP preserves every project's state intact.

### Pictures and diagrams in replies

Zotero displays completed T3 `html_render` attachments in isolated frames, including when reopening a paper. The panel can also display attached images and Markdown image embeds such as `![Plot](</absolute/path/plot 1.png>)`. Zotero can read local PNG, JPEG, WebP and SVG files inside the selected project or a Codex `generated_images` folder under `~/.codex-t3` or `~/.codex`. It can also show PNG, JPEG and WebP files owned by you directly in `/private/tmp` or `/tmp` while the files exist. The assistant must have embedded the image in that chat. Remote image URLs are never fetched. Click a picture to enlarge it. If a file is unavailable, use **Retry** or **Open in T3**.

---

## Developer / Trial build

For isolated automated or manual testing against a dedicated Zotero Trial profile on port `23217`, you can still build a compile-time locked Trial `.xpi`:

```sh
cd plugin
ZMC_T3_PROFILE=trial ZMC_T3_CONFIG=/path/to/trial.json npm run build
```

Trial builds lock the profile, data directory, project, environment, workspace, and port `23217`, force `approval-required` mode, disable Notebook Margin, and keep `ZOTERO_LOCAL_WRITE=false` on the Trial wrapper. (`ZMC_T3_PROFILE=trial node --test test/t3/*.test.ts` runs the Trial isolation suite.)

---

## Privacy & safety notes

- **No executable paths or tokens in prefs:** Zotero preferences store only your selected T3 environment UUID, project UUID, workspace root, default new-paper mode, and optional Obsidian vault root. `node`, `~/.t3/bin/t3`, and `zotero-cli` are discovered at runtime.
- **Discovery lease:** Refreshing the project list runs a one-shot `bridge --discover` call with a 5-minute `orchestration:read` bearer session and revokes it in `finally` before exiting (never run passively on Preferences open).
- **Read-only CLI wrapper** — `ZOTERO_LOCAL_WRITE=false` and the subcommand allowlist block writes through the wrapper, though provider shell tools are **not** OS-sandboxed. T3 handles approvals in **Auto** and may still ask you to review higher-risk actions.
- **Local paper text cache:** Extracted PDF text (with `[p.N]` / printed page labels) is cached under `<profileDir>/zotero-chat/papers/` (never inside `workspaceRoot`) with LRU pruning (200 MB / 60 days). Each thread deduplicates sent page windows per active provider session so follow-up questions on the same page send no duplicate prose.
- **Loopback update URL:** `plugin/addon.json` keeps a dead loopback `updateUrl` so upstream auto-updates will not overwrite your local fork build.
- **Provider data controls:** Before opening unpublished manuscripts, check model-training toggles for each provider you enable in T3 Code and remember that switching providers sends text history to the new provider.
- **Zotero Sync:** Check **Settings → Sync → Sync full-text content** — Zotero defaults this to on, which uploads extracted PDF text to zotero.org.

---

## Known issues

- **Stock ACP: resuming a Codex Desktop handoff back into Zotero (`thread_active_writer`)**
  - **Symptom:** Clicking **Continue in… ↗ → Open in Codex ↗** hands off cleanly, but clicking **Resume in Zotero** fails with *"This conversation is still open in the external app. Close it there, then click Retry."* (`ActiveWriterError` in `plugin/src/agent/jsonrpc.ts` / `plugin/src/ui/chat.ts`) even after switching away from the thread in Codex Desktop.
  - **Cause:** Codex enforces an exclusive OS file lock per loaded thread (`~/.codex/thread-writer-locks/<id>.lock`). Codex Desktop (`ChatGPT.app`) runs its own private stdio `codex app-server` and keeps up to 10 inactive threads subscribed/locked for 3 hours (`10,800,000 ms`), so Zotero's separate `codex-acp` `codex app-server` gets `already has an active writer` on `thread/resume`. (Claude Code does not hold an idle OS writer lock on its JSONL file, so Claude Desktop → Zotero resumes without closing the app.)
  - **Workarounds today:** Quit Codex Desktop (`⌘Q`) then click **Retry**; use **Continue in terminal** (`codex resume <id>`) and exit the CLI when returning; or use **T3 Code** mode (single shared server).
  - **Future ideas to investigate:** Verify whether `codex-acp`'s `session/fork` (`thread/fork`) can read a locked thread's rollout without acquiring the source writer lock, and if so offer a **Continue as branch** action alongside **Retry** (importing the external turns into a branched thread without quitting Codex Desktop); also clarify the Codex-specific banner wording to mention quitting Codex (`⌘Q`).
