# Changelog

## 1.1.0

- Each change has an "Ask" button (Option+Cmd+A, or Ctrl+Shift+A). Type what you want instead, and Claude, Codex or Antigravity changes it there. The icon in the box picks the agent. An answer to a question shows in a bubble over the code, where you can reply or continue in the agent's chat. Cmd+Enter or Ctrl+Enter adds the lines to the agent's chat.
- Edits by Google Antigravity are tracked. Keepline offers to connect it, and Keep and Undo then replace Antigravity's own Accept and Reject.
- The status bar shows Keepline's own icon.
- The text on the buttons can't be selected any more.
- A click beside the buttons puts the cursor at the end of the code line above them.

## 1.0.2

- The floating bar says "Next" instead of "Review" when the open file has nothing left to review.
- The floating bar slides and resizes smoothly when its buttons or numbers change.

## 1.0.1

- The Timeline groups changes by the request they were made for, with a time range on each group. Changes logged by 1.0.0 are grouped by agent and pauses of more than 5 minutes.
- Each change in the Timeline shows its time with seconds.
- The Timeline keeps 5 days of changes instead of 30. Older ones are deleted when the editor starts.

## 1.0.0

First public release.

- Keep or undo each change, a whole file, or every file.
- Every change listed per file in the sidebar, with Keep and Undo on each row. In the full version a floating bar stays on screen as well.
- "Connect Agents" adds and removes the hooks for Claude Code, Codex and Gemini CLI.
- Agents section in the sidebar that shows which agents are connected and whether Codex trusts the hooks, with a menu for the rest.
- Guided setup that prompts you to connect your agents, to trust the hooks in Codex and, in the full version, to turn on the buttons.
- A Timeline in the sidebar lists every change of the last 30 days with its agent, time and state. A change can be reverted or made again, and a file can be set back to any of those moments.
- Changes an agent makes with terminal commands are tracked in Git projects.
- Images and other non-text files, and files over 2 MB, are kept or undone as a whole.
- Edits by Cursor's own agent are left to Cursor's own Keep and Undo.
- "Restore Last Undo" brings back the last undo.
- The full version checks GitHub for a newer release and can install it.
- Two agents can edit the same file at the same moment without either change going missing from the review.
