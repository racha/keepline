<div align="center">

<img src="media/icon.png" alt="Keepline logo" width="112">

# Keepline

**Keep or undo every edit your coding agents make, right in the editor.**

For Claude Code and Codex, in VS Code and Cursor.

[![Latest release](https://img.shields.io/github/v/release/racha/keepline?style=flat-square&label=release&color=2b6f97)](https://github.com/racha/keepline/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/racha/keepline/total?style=flat-square&label=downloads&color=4a7c59)](https://github.com/racha/keepline/releases)
[![Tests](https://img.shields.io/github/actions/workflow/status/racha/keepline/test.yml?branch=main&style=flat-square&label=tests)](https://github.com/racha/keepline/actions/workflows/test.yml)
[![MIT licence](https://img.shields.io/github/license/racha/keepline?style=flat-square&label=licence&color=555)](LICENSE)

[**Download**](#download) · [Install](#install) · [Ask](#ask-for-a-change) · [Floating bar](#floating-bar) · [Timeline](#timeline) · [How it works](#how-it-works) · [Limits](#limits)

<br>

<img src="docs/review.gif" alt="Edits by Claude and Codex appear in a file. The pointer keeps one, undoes the next, keeps the rest from the floating bar and moves on to the next file." width="100%">

</div>

<br>

## What you get

| | |
|---|---|
| **Keep and Undo on every change** | Decide per change, per file, or for everything at once. No diff tab needed. |
| **Ask for something else** | Type what you want changed right under the code, and Claude, Codex or Antigravity does it there. |
| **Who changed what** | Each change carries the icon and colour of the agent that made it. |
| **A floating bar** | Step through changes and files. It stays on screen, and you can drag it anywhere. |
| **A Timeline** | Every agent change of the last 5 days. Revert one, make it again, or set a file back to that moment. |
| **Terminal commands too** | In a Git project, files an agent changes from the terminal are listed as well. |
| **Local** | Reviews stay in `~/.keepline` on your computer. Keepline itself only goes online to check for updates, which you can turn off. A request you type with Ask goes to the agent you pick. |

## Ask for a change

<img src="docs/ask.gif" alt="The pointer opens the Ask box on a change by Claude and types 'Round the total to 2 decimals'. Claude rewrites the line in place, and the pointer keeps it." width="100%">

Press **Ask** on a change and type what you want instead. <kbd>Enter</kbd> sends it, and the new version takes the place of the old one, ready to keep or undo.

You can also ask a question and read the answer in a bubble over the code. **Reply** continues from there, and the icon next to it takes the conversation to the agent's own chat.

<img src="docs/answer.gif" alt="The pointer picks Codex in the Ask box and asks what happens if the cart is empty. The answer shows in a bubble over the code, and a reply gets a second answer." width="100%">

Both recordings skip most of the wait for the agent, which was 4 to 10 seconds here.

- The icon in the box picks who does it: Claude, Codex or Antigravity, whichever you have installed. It starts with the agent that made the change.
- The agent continues from a copy of the session that made the change, so it knows the context and your open chat stays as it is. In a long session this uses more tokens.
- It can read and edit files, but it can't run terminal commands.
- **Stop** ends a request and leaves your text in the box. Edits it already made stay in the file for review.
- <kbd>Cmd</kbd> <kbd>Enter</kbd> (<kbd>Ctrl</kbd> <kbd>Enter</kbd>) adds the lines to the agent's own chat instead, and copies your text so you can paste it there.

## Floating bar

<img src="docs/bar.gif" alt="The floating bar opens its list of changed files, switches between three files, is dragged to another spot and jumps back to the bottom." width="100%">

The bar shows how many changes the open file has and how many files are waiting.

- **Switch files** with the arrows, or click the file count to pick one from the list.
- **Keep or undo** the whole file from the bar, or every file at once from the list.
- **Next** appears when the open file is done and takes you to the next one.
- **Drag it** anywhere in the window. Double-click it to put it back at the bottom.

## Timeline

<img src="docs/timeline.gif" alt="The Timeline shows what each agent changed. The pointer opens two changes, reverts one, and the removed line is back in the file." width="100%">

The Timeline lists what each agent changed in the open folder over the last 5 days, when, and whether you kept it. Changes made for the same request sit together under one time range, so you can see what belongs to which prompt. Click a row to see both versions side by side.

- **Revert This Change** takes one change back, even one you already kept. Lines that were edited since are left alone, and Keepline tells you.
- **Make This Change Again** puts back a change you undid.
- **Restore File to Before/After This Change**, in the right-click menu, sets the whole file back to that moment. The version it replaces is added to the Timeline, so you can revert the restore.

## Download

| | For | File |
|---|---|---|
| **Full version** | VS Code and Cursor, with buttons in the code and the floating bar | [**keepline.vsix**](https://github.com/racha/keepline/releases/latest/download/keepline.vsix) |
| **Store version** | The same without preview APIs, with links above each change | [keepline-store.vsix](https://github.com/racha/keepline/releases/latest/download/keepline-store.vsix) |

These links always give you the newest release. [All releases and their notes](https://github.com/racha/keepline/releases) · [Checksums](https://github.com/racha/keepline/releases/latest/download/checksums.txt)

## Install

You need [Node.js](https://nodejs.org) on your `PATH`.

1. Download [keepline.vsix](https://github.com/racha/keepline/releases/latest/download/keepline.vsix).
2. In the Extensions view, open the "..." menu, choose **Install from VSIX** and pick the file.
3. Keepline asks to show its buttons in your code. Choose **Turn On**, then quit the editor completely and open it again.
4. Choose **Connect Agents** and tick the ones you use.
5. If you use Codex, choose **Trust in Codex** when Keepline asks. Codex skips the hooks until you trust them.
6. Restart any agent session that is already running.

The Keepline sidebar shows the steps that are left, and its Agents section shows what is connected.

<details>
<summary><b>What "Turn On" changes</b></summary>

<br>

The buttons use two VS Code APIs that are still in preview (`editorInsets` and `contribEditorContentMenu`). VS Code blocks those until you allow them for an extension. "Turn On" adds this line to `argv.json` and keeps a backup in `~/.keepline/backup`:

```json
"enable-proposed-api": ["racha.keepline"]
```

If you choose "Keep Links", Keepline shows links above each change instead. "Keepline: Show Buttons in Code" in the command palette turns the buttons on later.

</details>

<details>
<summary><b>The version without preview APIs</b></summary>

<br>

Each release also has [keepline-store.vsix](https://github.com/racha/keepline/releases/latest/download/keepline-store.vsix). It works without step 3 and is meant for the VS Code Marketplace and Open VSX, where Keepline is not published yet.

| | Full version | Store version |
|---|---|---|
| Keep and Undo per change | Buttons inside the change | Links above the change |
| Removed lines | Shown in red in the code | First line above the change, the rest on hover |
| Changed files | Sidebar and floating bar | Sidebar |
| Updates | Offered in the editor | By hand, until it is in a store |

The links need the `editor.codeLens` setting, which is on by default.

<img src="docs/store.png" alt="The store version, with links above each change" width="100%">

</details>

<details>
<summary><b>Install from source on a Mac</b></summary>

<br>

Clone this repository and run `node install.js`. It installs Keepline in VS Code and Cursor, turns on the buttons and connects Claude Code and Codex. Codex still asks you to trust the hooks.

</details>

<details>
<summary><b id="check-a-download">Check a download</b></summary>

<br>

GitHub signs each file with the commit it was built from. With the [GitHub CLI](https://cli.github.com) signed in, run this in the folder with the file:

```bash
gh attestation verify keepline.vsix --repo racha/keepline
```

If it passes, the release workflow in this repository built that exact file.

</details>

## Shortcuts

| Action | Mac | Windows, Linux |
|---|---|---|
| Keep the change at the cursor | <kbd>Cmd</kbd> <kbd>Y</kbd> | <kbd>Ctrl</kbd> <kbd>Y</kbd> |
| Undo the change at the cursor | <kbd>Cmd</kbd> <kbd>N</kbd> | <kbd>Ctrl</kbd> <kbd>N</kbd> |
| Ask for something else at the cursor | <kbd>Option</kbd> <kbd>Cmd</kbd> <kbd>A</kbd> | <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>A</kbd> |

They replace the editor's own shortcuts only while the open file has changes to review. "Keepline: Restore Last Undo" brings back the last undo.

## Updates

The full version asks GitHub twice a day whether there is a newer release, and offers to install it. The download is compared with the checksum GitHub lists for it. Keepline asks before it reloads the window.

| `keepline.updates` | |
|---|---|
| `ask` (default) | Shows a notice with "Update", "What's New" and "Skip This Version" |
| `install` | Installs new versions without asking |
| `off` | Never checks on its own |

"Keepline: Check for Updates" in the command palette checks right away.

## How it works

1. An agent edits a file.
2. A hook saves the text before and after the edit in `~/.keepline`.
3. Keepline compares the two and shows each change in the editor.
4. Keep accepts the change. Undo puts the old lines back.

"Connect Agents" adds hooks to the settings file of each agent you tick: `~/.claude/settings.json`, `~/.codex/hooks.json`, `~/.gemini/settings.json` or `~/.gemini/config/hooks.json` for Antigravity. The old file is copied to `~/.keepline/backup` first.

For a terminal command the hooks can't know which files it will touch. In a Git project they ask Git which files changed, and take each original from the last commit or from a copy made just before the command. Images, other non-text files and files over 2 MB are kept or undone as a whole.

## Limits

- Edits by Cursor's own agent are not shown, whichever model it runs. Cursor has its own Keep and Undo for those.
- Keepline has been tested on macOS only.
- Antigravity has been tested with its command-line version only. In VS Code, Keepline accepts its edits inside Antigravity as soon as they are recorded, so that only Keep and Undo are left. It doesn't do that in a file where you have typed something since.
- Ask takes one request at a time in each file. An agent that didn't make the change only knows the change and the file, not the chat. The same goes for Antigravity, which can't copy a session.
- Gemini CLI can be connected, but it hasn't been tested with real edits. Codex's terminal commands haven't been tested with a real Codex session yet.
- `.env` files are never recorded. Files over 100 MB are skipped.

<details>
<summary><b>More limits</b></summary>

<br>

- Changes made by terminal commands are tracked only inside a Git project, and never in files Git ignores. A command that commits, checks out or pulls is not recorded.
- While an agent's terminal command runs, anything else that changes a file, such as you saving it, is counted as that agent's change.
- Before a command, Keepline copies up to 500 changed files or 20 MB. In a project with more uncommitted work than that, the rest is not tracked for that command.
- The Timeline shows images and other non-text files, but keeps no copies of them, so they can't be reverted or restored from it.
- A decision is matched to its change by the changed lines. When two changes in one file contain the same short line, the Timeline can mark the wrong one as kept or undone.
- The trust check needs the Codex extension or the `codex` command. Without them, trust the hooks with `/hooks` in Codex yourself.

</details>

## Uninstall

Run "Keepline: Connect Agents" and untick every agent before you uninstall the extension. Otherwise the hooks stay in the agents' settings. Then delete `~/.keepline`.

## Licence

[MIT](LICENSE). Keepline is not affiliated with Anthropic, OpenAI, Google, Microsoft or Anysphere. Agent names and logos belong to their owners and only show which agent made a change.
