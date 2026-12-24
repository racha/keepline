# Keepline

Keepline shows the edits Claude Code and Codex make to your files as blocks in the normal editor tab, with Keep and Undo on each one. It works in VS Code and Cursor.

Edits by Cursor's own agent, whichever model it runs, are not shown: Cursor has its own Keep and Undo for those.

![Three changes in a file with Keep and Undo buttons, and the floating bar below](docs/full.png)

- Keep or undo one change, one file, or every file.
- See which agent made each change, by icon and colour.
- Step through changes and files that still need review.
- Bring back the last undo with "Restore Last Undo".
- Look back at every change of the last 30 days in the Timeline, and revert it, make it again, or set the file back to that moment.

Reviews are stored in `~/.keepline` on your computer. The only network request is the full version asking GitHub for a newer release, and you can turn that off.

## Two versions

| | Store version | Full version |
|---|---|---|
| Where | [GitHub releases](https://github.com/racha/keepline/releases) for now, as `keepline-store-<version>.vsix` | [GitHub releases](https://github.com/racha/keepline/releases) |
| Keep and Undo per change | Links above the change | Buttons inside the change |
| Removed lines | First line above the change, the rest on hover | Shown in red in the code |
| Changed files | Sidebar | Sidebar and a floating bar |
| Setup | Install | Install, then turn on two preview APIs |
| Updates | Not automatic when installed from a file | Offered in the editor |

The full version uses two VS Code APIs that are still in preview (`editorInsets` and `contribEditorContentMenu`). Extensions in the Marketplace can't use those.

![The store version, with links above each change](docs/store.png)

## Install the store version

Keepline is not in the VS Code Marketplace or Open VSX yet.

1. Download `keepline-store-<version>.vsix` from the [releases page](https://github.com/racha/keepline/releases). In the Extensions view, open the "..." menu, choose "Install from VSIX" and pick the file.
2. Keepline asks to connect your agents. Choose "Connect Agents" and tick the ones you use.
3. If you use Codex, Keepline then asks you to trust its hooks. "Trust in Codex" opens the hook settings of the Codex extension, or Codex in a terminal, where you run `/hooks`. Codex skips the hooks until you allow them.
4. Restart any agent session that is already running.

The Keepline sidebar lists the steps that are left. Its Agents section shows which agents are connected and whether Codex trusts the hooks. Click a row to change it, or the gear for everything else. You can also run "Keepline: Connect Agents" and "Keepline: Trust Hooks in Codex" from the command palette.

The links need the `editor.codeLens` setting, which is on by default.

## Install the full version

1. Download `keepline-<version>.vsix` from the [releases page](https://github.com/racha/keepline/releases).
2. In the Extensions view, open the "..." menu, choose "Install from VSIX" and pick the file.
3. Keepline asks to show its buttons in your code. Choose "Turn On", then quit the editor completely and open it again.
4. Connect your agents as in steps 2 to 4 above.

The buttons use VS Code features that are still in preview, and VS Code blocks those until you allow them for an extension. "Turn On" adds this line to `argv.json` and keeps a backup in `~/.keepline/backup`:

```json
"enable-proposed-api": ["racha.keepline"]
```

If you choose "Keep Links", Keepline works like the store version. "Keepline: Show Buttons in Code" in the command palette turns the buttons on later.

On a Mac you can also clone this repository and run `node install.js`, which does all of this for VS Code and Cursor. Codex still asks you to trust the hooks.

## Updates

The full version asks GitHub twice a day whether there is a newer release. If there is, a notice offers "Update", "What's New" and "Skip This Version". "Update" downloads the new version, compares it with the checksum GitHub lists for it, and installs it. It starts working once you reload the window, and Keepline asks before it does that.

The `keepline.updates` setting changes this: `ask` is the default, `install` installs new versions without asking, and `off` never checks. "Keepline: Check for Updates" in the command palette checks right away.

## Shortcuts

| Action | Mac | Windows, Linux |
|---|---|---|
| Keep the change at the cursor | `Cmd+Y` | `Ctrl+Y` |
| Undo the change at the cursor | `Cmd+N` | `Ctrl+N` |

They replace the editor's own shortcuts only while the open file has changes to review.

## How it works

"Connect Agents" adds hooks to the settings file of each agent you tick: `~/.claude/settings.json`, `~/.codex/hooks.json` or `~/.gemini/settings.json`. The old file is copied to `~/.keepline/backup` first. The hooks save a file's text before and after an edit, and the extension compares the two.

For a terminal command the hooks can't know which files it will touch. In a Git project they ask Git which files changed, and take each original from the last commit or from a copy made just before the command. Images, other non-text files and files over 2 MB are listed too, and are kept or undone as a whole.

The hooks need [Node.js](https://nodejs.org) on your `PATH`.

## Timeline

The Timeline section of the Keepline sidebar lists every change an agent made in the open folder, newest first, under the day it was made. Each row shows the time, the agent, the file and whether you kept or undid the change. Click a row to see both versions side by side.

- **Revert This Change** takes one change back, even one you kept days ago. Lines that were edited since are left alone, and Keepline tells you.
- **Make This Change Again** puts back a change you undid.
- **Restore File to Before/After This Change**, in the right-click menu, sets the whole file back to that moment. The version it replaces is added to the Timeline, so you can revert the restore.

The filter button hides agents you don't want to see. History is kept for 30 days in `~/.keepline/history`.

## Limits

- The Timeline shows images and other non-text files, but keeps no copies of them, so they can't be reverted or restored from it.
- A decision is matched to its change by the changed lines. When two changes in one file contain the same short line, the Timeline can mark the wrong one as kept or undone.

- Changes made by terminal commands are tracked only inside a Git project, and never in files Git ignores. A command that commits, checks out or pulls is not recorded.
- While an agent's terminal command runs, anything else that changes a file, such as you saving it, is counted as that agent's change.
- Before a command, Keepline copies up to 500 changed files or 20 MB. In a project with more uncommitted work than that, the rest is not tracked for that command.
- `.env` files are never recorded. Files over 100 MB are skipped.
- Codex's terminal commands haven't been tested with a real Codex session yet.
- Gemini CLI can be connected, but it hasn't been tested with real edits.
- Keepline has been tested on macOS only.
- The trust check needs the Codex extension or the `codex` command. Without them, trust the hooks with `/hooks` in Codex yourself.

## Uninstall

Run "Keepline: Connect Agents" and untick every agent before you uninstall the extension. Otherwise the hooks stay in the agents' settings. Then delete `~/.keepline`.

## Licence

[MIT](LICENSE). Keepline is not affiliated with Anthropic, OpenAI, Google, Microsoft or Anysphere. Agent names and logos belong to their owners and only show which agent made a change.
