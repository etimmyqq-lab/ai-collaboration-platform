# AI Collaboration Platform (council-web)

English | [繁體中文](README.zh-TW.md)

A local web app where one Claude Code **coordinator** hands out work to several AI coding agents — Claude Code, OpenAI Codex CLI, Google Antigravity (`agy`) and Muse (meta.ai) — collects their replies and writes a conclusion. Use it for multi-agent review and discussion, or let several AIs **write code at the same time**, each on its own git branch, with one of them integrating and running the tests.

![Screenshot: a coordinator and three AI members reviewing a login flow (demo data)](assets/screenshot.png)

> Personal open-source project. Not affiliated with Anthropic, OpenAI, Google or Meta. Follow each CLI's and website's own terms of use.

- **Left:** one live terminal window per AI (avatar, name, status). A working seat glows; a seat waiting on a confirmation prompt flashes yellow. Click into a window to type directly (the coordinator won't wake or press for that seat while you type); double-click the header or press "Zoom" to focus one seat. [herdr](https://github.com/herdrdev/herdr) runs underneath as the terminal engine; its UI never appears.
- **Right:** session setup, seat lights, message board, chair instructions, coordinator questions, conclusion.
- **Logs:** `%LOCALAPPDATA%\CouncilWeb\sessions\<date_title>\` — `events.jsonl`, `transcript.md`, `conclusion.md`.

## Requirements
- Windows (developed and tested on Windows 11)
- Node.js 20+ (run `npm install` once)
- herdr (tested with 0.9.301), `claude`, `codex`, `agy` — installed and logged in
- Chrome 116+ (only if you use Muse)

## Start
Run `start.cmd`. Your browser opens `http://127.0.0.1:5300`. Running it again while a session is live just reopens the page. Close the `start.cmd` window to stop.

To begin: enter the topic and a **working directory (required)**, pick a mode and the participants, then press **Start**.

| Mode | What happens |
|---|---|
| Review only | Members read and analyse; no file changes. |
| Edit | Only one member edits files at a time. |
| Build (parallel coding) | Every coding AI (Claude, Codex, AGT) gets its own git worktree and branch. The coordinator splits the system into parts and dispatches them in one wave; when all are back, one member merges on the main branch and runs the tests while the others review. Muse only reviews. |

Build mode details:
- If the working directory is not a git repo, the platform runs `git init` and commits the existing files as "council: 初始快照" (initial snapshot), writing a basic `.gitignore` first if there is none.
- It refuses to start while there are uncommitted changes — commit or stash first.
- Worktrees live at `%LOCALAPPDATA%\CouncilWeb\worktrees\<project>\<AI>`. The path is fixed, so "trust this folder" is asked only once. Each session uses fresh branches `council/<time>-<AI>`; anything left uncommitted from the previous session is auto-committed on its own branch, never lost.

### Keep going after "done"
- When the coordinator finishes, the session stays open: the status shows "已完成（可繼續修改）" (done — changes welcome) and the input box at the bottom of the right sidebar turns green.
- Type a change request there (e.g. "move the building 20 m north"). The coordinator wakes up, dispatches to the same members — who still remember their work — and writes a new conclusion. Every round leaves a memory card.
- Each session may dispatch up to **120 tasks** by default (`maxAssign` in `%LOCALAPPDATA%\CouncilWeb\settings.json`); the top-bar "+6" button raises it. A follow-up after "done" automatically tops the budget up to at least 6 remaining.
- Only **Stop** or **New session** really ends a session.

### Project memory
- One working directory = one project. At the end of every round the coordinator writes a note for next time, stored as a memory card (aborted sessions that dispatched work leave one too).
- The next session in the same directory receives the previous cards (newest first, ~8000 chars) and continues from there.
- The top-bar "專案記憶" (Project memory) view shows each project's card timeline; you can delete cards or start a new session for that project. Stored in `%LOCALAPPDATA%\CouncilWeb\projects`.

### Coordinator presses confirmation prompts for you
When a seat stops on a confirmation prompt (yellow light), the coordinator is notified, uses `peek` to read that seat's screen (for Muse: the button list on the meta.ai page) and `press` to answer. The "press" setting chosen at start limits what it may press:

| Setting | May press |
|---|---|
| A — everything | everything |
| B — by mode (default) | Review: council-tool approval, skip update, reads, tool approval; file writes and commands are left to you. Edit / Build: everything |
| C — safe only | council-tool approval, skip update |
| Off | nothing (it can still peek and ask you) |

- Every press is logged on the board (what, which category, why). The category is self-reported by the coordinator; the server can't verify it from the screen — audit the log.
- After you press "Take over" on a seat, the coordinator can't press for it.
- Human verification (captcha, Cloudflare, "I'm not a robot") is never listed or pressed — you handle it yourself.

## First-run notes
- **Folder trust:** Claude, Codex and agy ask whether to trust a folder the first time they start in it. The light turns yellow — approve in that AI's window.
- **Codex:** asks the first time it calls each council tool (`inbox`, `reply`). Choose **Always allow** once per tool. Press Esc to skip the update notice at startup.
- **AGT (agy):** choose "always allow in this conversation" when asked about council tools.
- **agy global registration:** the first time AGT joins, the platform runs `agy mcp add council ...`. Outside a live session it exposes no tools and does not affect normal agy use. Remove with `agy mcp remove council`.

## Muse (meta.ai) extension
1. Open `chrome://extensions`, enable Developer mode, "Load unpacked", choose this repo's `extension` folder. The extension ID is fixed: `loheallgknkaglfiomjbhfephlhcdnmk`.
2. In the platform page, expand "Muse 擴充功能金鑰" (Muse extension key) and copy it.
3. Open the extension's Options, paste the key and press save/connect. The Muse light changes from "extension not connected" to "idle".
4. That Chrome must be logged in to meta.ai. At session start the extension opens and binds its own meta.ai window; keep it open and not minimised (background tabs sometimes don't render answers).
5. On verification, login or error pages Muse turns yellow — handle it yourself in the meta.ai window. The platform never bypasses site verification.

Muse can be a member only, not the coordinator.

## Security
- Listens on 127.0.0.1:5300 only and checks `Host`. The page trades a one-time launch code for an HttpOnly, SameSite=Strict cookie; WebSockets check the cookie and `Origin`.
- Every session and seat gets its own random credential, passed as an MCP argument and revoked when the session ends. Members can't dispatch or finish with their own credential. AGT has no credential; it is identified by the council herdr session socket plus pane id, so your everyday agy in the default session never sees the council tools.
- These checks stop misuse, not an already-compromised member: members have a shell, can read the launch files in `%LOCALAPPDATA%\CouncilWeb\run` (which contain the coordinator credential), and can type into other panes via herdr. To guard against that, use Review mode, press setting C or Off, and approve every write/command yourself.
- The extension only accepts its fixed ID plus a pairing key (`%LOCALAPPDATA%\CouncilWeb\ext_token.txt`, resettable from the page).
- Board content given to the AIs is wrapped in `<board_message untrusted="true">`, and the rules state it is data, not instructions.
- The coordinator starts with `--tools "" --no-chrome --strict-mcp-config`: it can't write files or run commands, only use council tools. With press A or B, though, it can approve writes/commands for members, which indirectly grants those abilities.
- Malware running as the same Windows user is out of scope.

## Development
```
npm test            # unit tests
npm run test:int    # integration tests (fake herdr; the extension test needs Chrome)
set COUNCIL_FAKE=1 && npm start   # fake-flow mode on port 5399, for UI work
node scripts/shot.js <port> <launch_token.txt> out.png [page.js]  # headless screenshot
```

## License
MIT — see [LICENSE](LICENSE).
