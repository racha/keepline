const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { randomBytes } = require('node:crypto');
const { getAgent } = require('./agents');
const history = require('./history');
const { ASKERS, ask } = require('./ask');
const { createStatus, createSidebar, createTimeline } = require('./sidebar');
const { createBar, giveRoom, widenInsets } = require('./bar');
const { createUpdater } = require('./update');
const { ID, AGENTS, read, save, editArgv, setHooks, copyHook, readTrust, isCurrent, isConnected, isInstalled } = require('./connect');
const { logo, answerHtml, controlsHtml, removedHtml } = require('./views');
const { isInside, loadEntry, saveEntry, listPending } = require('./store');
const { undoAll, getBlocks, isMixed, keepBlock, undoBlock, splitLines } = require('./review');
const { makeDir, readRaw, readText, realPath, keepText, logChange, BASELINES, entryFile } = require('./hook');

const NAME = 'Keepline';
const BAR_PX = 36;
const LOOKAHEAD = 40;
const POLL_TIME = 3000;
const REDRAW_DELAY = 150;
const MAX_RESTORES = 20;
const MAX_TITLE = 80;
const TRUST_WAIT = 2000;
const TRUST_TRIES = 150;
const DECLINED = 'keepline.declined';
const ANTIGRAVITY = 'google.google-antigravity';
const NO_ANTIGRAVITY = 'keepline.noAntigravity';
const NO_BUTTONS = 'keepline.noButtons';
const PAST = 'keepline-history';
const MAX_REPLY = 400;
// Each agent's own add-on has a command that puts the selected lines in its open chat.
const CHATS = { claude: 'claude-vscode.insertAtMention', codex: 'chatgpt.addToThread', antigravity: 'antigravity.insertSnippet' };

const { window, workspace, commands } = vscode;

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
// VS Code turns `$(name)` in a link into an icon, so code that contains it is broken up with an invisible character.
const toTitle = (line) => line.trim().slice(0, MAX_TITLE).replaceAll('$(', '$\u200b(') || '(empty line)';
const isReviewable = ({ document, viewColumn }) => document.uri.scheme === 'file' && viewColumn !== undefined;

// Same rule as VS Code: 0 is automatic, below 8 is a multiplier, anything else is pixels.
const getLineRatio = (lineHeight, fontSize) => {
	if (!lineHeight) return process.platform === 'darwin' ? 1.5 : 1.35;

	return lineHeight < 8 ? lineHeight : lineHeight / fontSize;
};

// The full version needs preview APIs that the user has to allow. The call has no editor, so it always throws, and the message tells which check it failed.
const isBlocked = ({ packageJSON }) => {
	if (!packageJSON.enabledApiProposals) return false;

	try {
		window.createWebviewTextEditorInset();
	} catch ({ message }) {
		return /proposal/i.test(message);
	}
	return false;
};

const getLayout = ({ document, options }) => {
	const config = workspace.getConfiguration('editor', document);
	const fontSize = config.get('fontSize');
	const ratio = getLineRatio(config.get('lineHeight'), fontSize);
	const ligatures = config.get('fontLigatures');
	const features = typeof ligatures === 'string' && ligatures ? ligatures : `'liga' ${Number(!!ligatures)}, 'calt' ${Number(!!ligatures)}`;
	const isMinimapRight = config.get('minimap.enabled') && config.get('minimap.side') === 'right';
	const minimap = isMinimapRight && { scale: Number(config.get('minimap.scale')), maxColumn: Number(config.get('minimap.maxColumn')) };
	const scrollbar = Number(config.get('scrollbar.verticalScrollbarSize'));

	return { ratio, minimap, scrollbar, features, tabSize: options.tabSize, height: BAR_PX / Math.round(fontSize * ratio) };
};

const scrollEditor = (editor, lines) => {
	const to = lines > 0 ? 'down' : 'up';
	const value = Math.abs(lines);
	if (editor === window.activeTextEditor) return commands.executeCommand('editorScroll', { to, value, by: 'wrappedLine', revealCursor: false });

	// `editorScroll` only reaches the active pane. Any other pane can only be moved by whole lines.
	const top = Math.max(0, editor.visibleRanges[0].start.line + Math.sign(lines) * Math.ceil(value));
	editor.revealRange(new vscode.Range(top, 0, top, 0), vscode.TextEditorRevealType.AtTop);
};

// The editor moves an inset when lines above it come or go. This follows it by the same rule, so a moved inset is recognised.
const shiftLine = (line, { range, text }) => {
	const { start, end } = range;
	const oldCount = end.line - start.line;
	const newCount = text.split(/\r\n|\n|\r/).length - 1;
	const first = start.line + Math.min(oldCount, newCount) + 1;
	if (first > line) return line;
	if (newCount >= oldCount) return line + newCount - oldCount;

	return line <= end.line ? first - 1 : line - (oldCount - newCount);
};

exports.activate = (context) => {
	makeDir(BASELINES);

	const log = window.createOutputChannel(NAME, { log: true });
	const status = window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
	status.command = 'keepline.list';
	const added = window.createTextEditorDecorationType({
		isWholeLine: true,
		backgroundColor: new vscode.ThemeColor('diffEditor.insertedLineBackground'),
	});
	const hint = window.createTextEditorDecorationType({});
	const lensChange = new vscode.EventEmitter();
	const reviews = new WeakMap();
	const views = new Map();
	const undone = [];
	// The request being typed or worked on, or its answer, one for each file.
	const asks = new Map();
	let askers = [];
	let hidden = new Set();
	const saved = new WeakMap();
	let queue = Promise.resolve();
	let pending = [];
	// The store version ships without the preview APIs, so it goes straight to the links.
	const needsButtons = isBlocked(context.extension);
	let hasInsets = !!context.extension.packageJSON.enabledApiProposals && !needsButtons;
	let isTrusted = null;
	let isWaiting = false;
	let isDisposed = false;
	let timer;
	let bar;
	let sidebar;
	let agentStatus;

	// The same object comes back until the file or its entry changes, so identity tells whether a drawn review is still true.
	const getReview = (document) => {
		const { uri, version } = document;
		if (uri.scheme !== 'file') return null;

		const file = realPath(uri.fsPath);
		const loaded = loadEntry(file);
		if (!loaded || loaded.entry.whole) return null;

		if (!document.isDirty) saved.set(document, document.getText());
		const { raw, entry } = loaded;
		const known = reviews.get(document);
		if (known?.raw === raw && known.version === version) return known;

		const review = { raw, file, entry, version, blocks: getBlocks(entry, document.getText()) };
		reviews.set(document, review);
		return review;
	};

	const findBlock = (blocks, line) => blocks.find(({ bStart, bEnd }) => line < Math.max(bEnd, bStart + 1)) || blocks[0];

	const findAsker = ({ agents }) => agents.findLast((agent) => ASKERS[agent]) || askers[0];

	const getAsk = ({ file, blocks }, block) => {
		const item = asks.get(file);
		if (!item || findBlock(blocks, item.line) !== block) return undefined;

		// An answer goes away with its change, and must not show up at the next one.
		const { line, isOpen, isWorking, removed } = item;
		if (!isOpen && !isWorking && (line < block.bStart || line >= Math.max(block.bEnd, block.bStart + 1) || removed !== block.removed.join('\n'))) return undefined;
		return item;
	};

	const getSpecs = (editor, { file, blocks }) => {
		if (!blocks.length) return [];

		const layout = getLayout(editor);
		const { height } = layout;
		const shape = JSON.stringify(layout);
		const active = findBlock(blocks, editor.selection.active.line);
		const known = askers.map((id) => ({ id, ...getAgent(id) }));

		return blocks.flatMap((block, index) => {
			const { bStart, bEnd, agents, removed } = block;
			const isDeletion = bStart === bEnd;
			const lines = isDeletion ? removed : [];
			const label = `${index + 1} of ${blocks.length}`;
			const isActive = block === active;
			const item = getAsk({ file, blocks }, block);
			const controls = { block, label, isActive, lines, askers: known, ask: item, askState: item && `${getMode(item)} ${item.opened}`, agents, height: height + lines.length, line: bEnd - 1, key: `bar ${agents} ${askers} ${shape} ${lines.join('\n')}`, render: controlsHtml };
			if (isDeletion || !removed.length) return [controls];

			return [{ agents, lines: removed, line: bStart - 1, height: removed.length, key: `removed ${shape} ${removed.join('\n')}`, render: removedHtml }, controls];
		}).map((spec) => ({ ...layout, ...spec }));
	};

	const getMode = ({ isOpen, isWorking }) => (isWorking ? 'working' : isOpen ? 'open' : 'answer');

	const post = ({ inset, label, isActive, ask: item }) => {
		if (!label) return;

		if (!item) return void inset.webview.postMessage({ label, isActive });

		const { text, agent, isTyping, talk } = item;
		const { question, answer, from } = talk.at(-1) || {};
		inset.webview.postMessage({ label, isActive, ask: { text, from, agent, question, isTyping, mode: getMode(item), answer: answer && answerHtml(answer) } });
	};

	const createInset = (editor, spec) => {
		const { line, height, render, agents = [] } = spec;
		const inset = window.createWebviewTextEditorInset(editor, line, height, { enableScripts: true });
		const record = { ...spec, inset, created: line };
		inset.onDidDispose(() => {
			record.isGone = true;
			record.room?.dispose();
		});
		inset.webview.onDidReceiveMessage(({ ready, action, scroll, isCaret, draft, isTyping, text, agent, room }) => {
			if (ready) return post(record);
			if (scroll) return scrollEditor(editor, scroll);
			if (isCaret) return putCaret(editor, record.line);
			if (agent) return void (record.ask && ASKERS[agent] && (record.ask.agent = agent));
			if (room) {
				if (record.isGone) return;

				const old = record.room;
				record.room = giveRoom(room);
				return old?.dispose();
			}
			if (draft !== undefined) return void (record.ask && (record.ask.text = draft));
			// Kept so that the box gets the keyboard back when an edit higher up makes the editor draw it again.
			if (isTyping !== undefined) return void (record.ask && !record.isGone && (record.ask.isTyping = isTyping));
			if (askActions[action]) return handleAsk(action, editor, record.block, text);
			if (action) return run(action, editor, record.block);
		});
		inset.webview.html = render({ ...spec, rows: height, agents: agents.map(getAgent), nonce: randomBytes(16).toString('hex') });

		return record;
	};

	const draw = (editor) => {
		const { document, visibleRanges } = editor;
		const review = getReview(document);
		const blocks = review?.blocks || [];
		const known = (views.get(editor)?.insets || []).filter(({ isGone }) => !isGone);
		if (!blocks.length && !views.has(editor)) return;

		editor.setDecorations(added, blocks.filter(({ bStart, bEnd }) => bStart < bEnd).map(({ bStart, bEnd }) => new vscode.Range(bStart, 0, bEnd - 1, 0)));
		editor.setDecorations(hint, hasInsets ? [] : blocks.filter(({ removed }) => removed.length).map(({ bStart, bEnd, removed }) => {
			const line = Math.min(bStart, document.lineCount - 1);
			const range = document.validateRange(new vscode.Range(line, 0, Math.max(line, bEnd - 1), Number.MAX_SAFE_INTEGER));
			return { range, hoverMessage: new vscode.MarkdownString('Removed:').appendCodeblock(removed.join('\n'), document.languageId) };
		}));
		const active = blocks.length ? findBlock(blocks, editor.selection.active.line) : undefined;
		if (!hasInsets) return views.set(editor, { review, active, insets: [] });

		const first = (visibleRanges[0]?.start.line || 0) - 1;
		const last = (visibleRanges.at(-1)?.end.line || 0) + LOOKAHEAD;
		const specs = review ? getSpecs(editor, review) : [];
		// An inset can't be moved for good: the editor puts it back on its first line after a zoom or fold. A shifted one is replaced.
		const reused = new Map(specs.map((spec) => [spec, known.find(({ key, line, created }) => key === spec.key && line === spec.line && created === line)]));
		const kept = new Set(reused.values());
		for (const record of known) if (!kept.has(record)) record.inset.dispose();

		// ponytail: insets are added as they come near the screen and stay until decided, since removing one above it makes the code jump.
		const insets = [];
		try {
			for (const [spec, record] of reused) {
				if (record) {
					const { block, label, isActive, ask: item, askState } = spec;
					const isStale = record.label !== label || record.isActive !== isActive || record.askState !== askState;
					Object.assign(record, { block, label, isActive, ask: item, askState });
					if (isStale) post(record);
					insets.push(record);
				} else if (spec.line >= first && spec.line <= last) insets.push(createInset(editor, spec));
			}
		} catch (error) {
			log.warn(`Insets are not available, so changes show as links above the code. ${error.message}`);
			hasInsets = false;
			for (const { inset } of insets) inset.dispose();
			lensChange.fire();
			return draw(editor);
		}
		views.set(editor, { review, active, insets });
	};

	const clear = (editor) => {
		for (const { inset } of views.get(editor)?.insets || []) inset.dispose();
		views.delete(editor);
	};

	const updateContext = () => {
		const document = window.activeTextEditor?.document;
		const changed = window.visibleTextEditors.filter((editor) => isReviewable(editor) && getReview(editor.document)?.blocks.length);
		const values = {
			hasSeveral: pending.length > 1,
			isFallback: !hasInsets,
			canFloat: hasInsets,
			hasBar: bar.isShown(),
			hasPending: pending.length > 0 || changed.length > 0,
			hasBlocks: changed.some((editor) => editor.document === document),
			// Cursor's floating toolbar only has room for two buttons, so the third goes in the title bar there.
			isNarrow: vscode.env.appName.includes('Cursor'),
			// Split panes show different files, so the floating buttons compare each pane's own path with this list.
			changedPaths: [...pending.map(({ file }) => file), ...changed.map((editor) => editor.document.uri.fsPath)],
		};
		for (const [key, value] of Object.entries(values)) commands.executeCommand('setContext', `keepline.${key}`, value);
	};

	const updateBar = () => {
		const document = window.activeTextEditor?.document;
		const current = document?.uri.scheme === 'file' ? realPath(document.uri.fsPath) : '';
		const logosOf = (agents) => agents.map((agent) => logo(getAgent(agent))).join('');
		const blocks = (document && getReview(document)?.blocks) || [];
		const agents = [...new Set((blocks.length ? blocks : pending).flatMap((item) => item.agents))];
		const files = pending.map(({ file, added: plus, removed, deleted, agents: names }) => {
			const base = path.basename(file);
			const isCommon = base.startsWith('index.') || pending.some((item) => item.file !== file && path.basename(item.file) === base);
			const name = isCommon ? path.join(path.basename(path.dirname(file)), base) : base;
			const folder = path.dirname(workspace.asRelativePath(file));
			const dir = isCommon ? path.dirname(folder) : folder;
			return { file, name, removed, dir: dir === '.' ? '' : dir, deleted, added: plus, logo: logosOf(names), isCurrent: file === current, title: workspace.asRelativePath(file, true), kind: path.extname(base).slice(1, 5) };
		});
		const agentCount = new Set(pending.flatMap((item) => item.agents)).size;
		const steps = getSetup();
		for (const action of ['allow', 'quit', 'connect', 'trust']) commands.executeCommand('setContext', `keepline.needs.${action}`, steps.some((item) => item.action === action));
		sidebar.update({ pending, steps, current });
		agentStatus.update();
		const isWhole = pending.some(({ file, whole }) => whole && file === current);
		bar.update({ files, agentCount, count: blocks.length || Number(isWhole), logos: logosOf(agents) });
	};

	// Antigravity keeps both versions of a change in the editor as unsaved text until its own Accept is used, which leaves nothing to compare.
	// Its edit is recorded by then, so Accept only clears that view. With anything typed in between, it is left alone.
	const settled = new WeakMap();
	const settleAntigravity = () => {
		if (!vscode.extensions.getExtension(ANTIGRAVITY)?.isActive) return;

		for (const document of workspace.textDocuments.filter(({ isDirty, uri }) => isDirty && uri.scheme === 'file')) {
			const { uri, version } = document;
			const file = realPath(uri.fsPath);
			if (settled.get(document) === version || !pending.some((item) => item.file === file && item.agents.includes('antigravity'))) continue;

			const olds = history.load().filter(({ path: name, agent, isOpen, from }) => name === file && agent === 'antigravity' && isOpen && from).map(({ from }) => history.getText(from));
			const disk = readText(file);
			if (!disk?.existed || !isMixed(document.getText(), disk.content, olds)) continue;

			settled.set(document, version);
			commands.executeCommand('antigravity.inlineDiff.acceptAll', uri).then(schedule, (error) => log.warn(`Antigravity's own view could not be cleared. ${error.message}`));
		}
	};

	const refresh = () => {
		clearTimeout(timer);
		try {
			const folders = (workspace.workspaceFolders || []).filter(({ uri }) => uri.scheme === 'file').map(({ uri }) => realPath(uri.fsPath));
			pending = listPending(folders);
			askers = Object.keys(ASKERS).filter(isInstalled);
			settleAntigravity();
			updateTimeline(folders);
			const editors = window.visibleTextEditors.filter(isReviewable);
			for (const editor of views.keys()) if (!editors.includes(editor)) clear(editor);
			for (const editor of editors) {
				try {
					draw(editor);
				} catch (error) {
					log.error(error);
				}
			}
			updateContext();
			updateBar();
			const [editor] = editors;
			if (hasInsets && (editor || pending.length)) bar.mount(editor);
			if (!hasInsets) lensChange.fire();
		} catch (error) {
			log.error(error);
		}

		status.text = `$(keepline-logo) ${plural(pending.length, 'file')} to review`;
		if (pending.length) status.show();
		else status.hide();
	};

	const schedule = () => {
		clearTimeout(timer);
		timer = setTimeout(refresh, REDRAW_DELAY);
	};

	// Moving an editor to another group blanks its insets, so they are all drawn again.
	const redraw = () => {
		[...views.keys()].forEach(clear);
		schedule();
	};

	// A click on the empty part of a bar's row lands at the end of the code line above it.
	const putCaret = async ({ document, viewColumn }, line) => {
		const { end } = document.lineAt(Math.min(Math.max(line, 0), document.lineCount - 1)).range;
		await window.showTextDocument(document, { viewColumn, selection: new vscode.Range(end, end) });
	};

	const reveal = (editor, { bStart }) => {
		const { document } = editor;
		const position = new vscode.Position(Math.min(bStart, document.lineCount - 1), 0);
		editor.selection = new vscode.Selection(position, position);
		editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
	};

	const revealFrom = (editor, line) => {
		const blocks = getReview(editor.document)?.blocks || [];
		const next = blocks.find(({ bStart }) => bStart >= line) || blocks[0];
		if (next) reveal(editor, next);
	};

	// Files undone together share a batch, so one restore brings all of them back.
	let batch;
	// The timeline is a record on the side. Failing to write it must not undo a decision that was just made.
	const note = (file, state, block) => {
		try {
			return history.decide(file, state, block);
		} catch (error) {
			log.error(error);
			return [];
		}
	};

	const toLines = (document, { bStart, bEnd, removed }) => ({ removed, added: splitLines(document.getText()).slice(bStart, bEnd) });
	const keepWhole = (file, raw) => saveEntry(file, raw, null) && !!note(file, 'kept');

	const remember = (item) => {
		undone.push({ ...item, batch });
		const [{ batch: oldest }] = undone;
		if (undone.length > MAX_RESTORES && (!batch || oldest !== batch)) undone.splice(0, oldest ? undone.filter((other) => other.batch === oldest).length : 1);
	};

	// Between an agent's write and the editor's reload, the editor shows old text. Deciding on it would hide or overwrite the new edit.
	const isBehind = (document, file) => {
		const disk = readText(file);
		const text = document.isDirty ? saved.get(document) : document.getText();
		return !!disk?.existed && text !== undefined && splitLines(disk.content).join('\n') !== splitLines(text).join('\n');
	};

	const replaceText = async ({ document, range, text }) => {
		const edit = new vscode.WorkspaceEdit();
		edit.replace(document.uri, range, text);
		if (!(await workspace.applyEdit(edit))) throw new Error(`${path.basename(document.fileName)} could not be changed.`);
		if (!(await document.save())) throw new Error(`${path.basename(document.fileName)} was changed but could not be saved.`);
	};

	const getEol = ({ eol }) => (eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n');
	const getWholeRange = (document) => new vscode.Range(0, 0, document.lineCount - 1, document.lineAt(document.lineCount - 1).text.length);

	const askToTrash = async ({ file, entry }) => {
		const [agent] = entry.edits.map((edit) => edit.agent).concat(entry.agent);
		const detail = `${getAgent(agent || 'other').name} created this file, so undoing it removes the file.`;
		return window.showWarningMessage(`Move ${path.basename(file)} to the trash?`, { detail, modal: true }, 'Move to Trash');
	};

	const trashFile = async (document, review) => {
		const { uri } = document;
		const { raw, file } = review;
		if (!batch && !(await askToTrash(review))) return;
		if (readRaw(entryFile(file)) !== raw || isBehind(document, file)) throw new Error(`${path.basename(file)} changed while the question was open, so it was left alone.`);

		if (document.isDirty) await document.save();
		const text = document.getText();
		await workspace.fs.delete(uri, { useTrash: true });
		remember({ uri, raw, file, text, isCreated: true, marks: note(file, 'undone') });
		saveEntry(file, raw, null);
		return null;
	};

	const undoTo = async ({ document, review, range, text, entry, lines }) => {
		const { raw, file } = review;
		const { uri } = document;
		const before = document.getText();
		await replaceText({ document, range, text });
		remember({ uri, raw, file, text: before, after: document.getText(), marks: note(file, 'undone', lines) });
		saveEntry(file, raw, entry);
	};

	const actions = {
		keep: ({ document, review, block }) => {
			const { raw, file, entry } = review;
			if (saveEntry(file, raw, keepBlock(entry, document.getText(), block))) note(file, 'kept', toLines(document, block));
			return block.bEnd;
		},
		undo: async ({ document, review, block }) => {
			const { edit, lines, entry } = undoBlock(review.entry, document.getText(), block);
			const { start, end } = edit;
			if (!review.entry.existed && !lines.join('')) return trashFile(document, review);

			const range = new vscode.Range(start.line, start.character, end.line, end.character);
			await undoTo({ document, review, range, entry, lines: toLines(document, block), text: edit.lines.join(getEol(document)) });
			return block.bStart + block.removed.length;
		},
		keepFile: ({ review }) => void keepWhole(review.file, review.raw),
		undoFile: async ({ document, review }) => {
			const lines = undoAll(review.entry, document.getText());
			if (!review.entry.existed && !lines.join('')) return trashFile(document, review);

			await undoTo({ document, review, entry: null, range: getWholeRange(document), text: lines.join(getEol(document)) });
		},
	};

	const keepAll = () => {
		const changed = pending.filter(({ raw, file }) => !keepWhole(file, raw));
		if (changed.length) window.showInformationMessage(`${NAME}: ${plural(changed.length, 'file')} changed again just now, so ${changed.length === 1 ? 'it is' : 'they are'} still here to review.`);
	};

	const putBack = async (file, { whole, blob, content }) => {
		if (!whole) return await workspace.fs.writeFile(vscode.Uri.file(file), Buffer.from(content));
		if (!fs.existsSync(blob)) throw new Error('its saved original is gone');

		fs.copyFileSync(blob, file);
	};

	// The agent's version goes to the trash first, so this undo can be taken back from there.
	const undoWhole = async ({ raw, file }) => {
		const { entry } = loadEntry(file);
		const { blob, existed } = entry;
		if (workspace.textDocuments.some((document) => document.isDirty && realPath(document.uri.fsPath) === file)) throw new Error('it has unsaved changes');
		if (existed && !fs.existsSync(blob)) throw new Error('its saved original is gone');
		if (!existed && !batch && !(await askToTrash({ file, entry }))) return;
		if (readRaw(entryFile(file)) !== raw) throw new Error('it changed again just now');

		if (fs.existsSync(file)) await workspace.fs.delete(vscode.Uri.file(file), { useTrash: true });
		if (existed) await putBack(file, entry);
		note(file, 'undone');
		saveEntry(file, raw, null);
	};

	const undoPending = async (item) => {
		const { raw, file, whole, deleted } = item;
		if (readRaw(entryFile(file)) !== raw) throw new Error('it changed again just now');
		if (whole) return await undoWhole(item);
		if (deleted) {
			if (fs.existsSync(file)) throw new Error('it exists again');
			await putBack(file, loadEntry(file).entry);
			note(file, 'undone');
			return void saveEntry(file, raw, null);
		}

		const document = await workspace.openTextDocument(vscode.Uri.file(file));
		const review = getReview(document);
		if (isBehind(document, file)) throw new Error(document.isDirty ? 'it has unsaved changes' : 'it changed again just now');
		if (review?.blocks.length) await actions.undoFile({ document, review });
	};

	const undoEveryFile = async () => {
		const items = pending;
		const names = items.slice(0, 8).map(({ file }) => workspace.asRelativePath(file)).join('\n') + (items.length > 8 ? `\nand ${items.length - 8} more` : '');
		const hasCreated = items.some(({ file }) => loadEntry(file)?.entry.existed === false);
		const detail = `${names}${hasCreated ? '\n\nFiles an agent created move to the trash.' : ''}`;
		const answer = await window.showWarningMessage(`Undo all changes in ${plural(items.length, 'file')}?`, { detail, modal: true }, 'Undo All Files');
		if (!answer) return;

		const failed = [];
		batch = randomBytes(8).toString('hex');
		try {
			for (const item of items) {
				try {
					await undoPending(item);
				} catch (error) {
					log.error(error);
					failed.push(`${path.basename(item.file)}: ${error.message}`);
				}
			}
		} finally {
			batch = undefined;
		}
		if (failed.length) window.showWarningMessage(`${NAME}: ${plural(failed.length, 'file')} could not be undone. ${failed.join('. ')}.`);
	};

	const step = (editor, block, direction) => {
		const blocks = getReview(editor.document)?.blocks || [];
		if (!blocks.length) return;

		const { line } = editor.selection.active;
		const from = block ? blocks.findIndex(({ bStart }) => bStart === block.bStart) : blocks.findLastIndex(({ bStart }) => bStart <= line);
		const isInside = block || (from >= 0 && line < Math.max(blocks[from].bEnd, blocks[from].bStart + 1));
		const target = from + direction + (direction < 0 && !isInside ? 1 : 0);
		reveal(editor, blocks[(target + blocks.length) % blocks.length]);
	};

	const resolveDeletion = async ({ raw, file, entry }) => {
		const name = path.basename(file);
		const restore = 'Restore the file';
		const answer = await window.showQuickPick(['Keep the deletion', restore], { title: `${getAgent(entry.edits.at(-1).agent).name} deleted ${name}` });
		if (!answer) return;
		if (readRaw(entryFile(file)) !== raw || fs.existsSync(file)) throw new Error(`${name} changed while the question was open, so it was left alone.`);

		if (answer === restore) await putBack(file, entry);
		note(file, answer === restore ? 'undone' : 'kept');
		saveEntry(file, raw, null);
	};

	const openPending = async ({ file, whole, deleted }, line = 0) => {
		if (deleted) {
			const loaded = loadEntry(file);
			if (loaded) await resolveDeletion({ file, ...loaded });
			return refresh();
		}
		// An image or other non-text file opens in whatever viewer the editor has for it.
		if (whole) return await commands.executeCommand('vscode.open', vscode.Uri.file(file));

		const editor = await window.showTextDocument(vscode.Uri.file(file), { preview: false });
		refresh();
		revealFrom(editor, line);
	};

	// The list acts on a file without opening it.
	const decideItem = async (isKeep, { item, block }) => {
		const { raw, file } = item;
		if (!block) {
			if (!isKeep) return await undoPending(item);
			if (!keepWhole(file, raw)) throw new Error(`${path.basename(file)} changed again just now, so it is still here to review.`);
			return;
		}

		const document = await workspace.openTextDocument(vscode.Uri.file(file));
		const review = getReview(document);
		const target = review?.raw === raw && !isBehind(document, file) && review.blocks.find(({ bStart, bEnd }) => bStart === block.bStart && bEnd === block.bEnd);
		if (!target) throw new Error(`${path.basename(file)} ${document.isDirty ? 'has unsaved changes' : 'changed again just now'}, so nothing was decided.`);

		await actions[isKeep ? 'keep' : 'undo']({ document, review, block: target });
	};

	const openNextFile = async (document, isBack) => {
		const current = document ? realPath(document.uri.fsPath) : '';
		const others = pending.filter(({ file }) => file !== current);
		const next = isBack
			? others.findLast(({ file }) => file.localeCompare(current) < 0) || others.at(-1)
			: others.find(({ file }) => file.localeCompare(current) > 0) || others[0];
		if (next) await openPending(next);
	};

	const openFile = async (file) => {
		const item = pending.find((other) => other.file === file);
		if (item) await openPending(item);
	};

	const toRow = (event) => {
		const { whole, from, to, path: file } = event;
		const state = history.getState(event, pending.some((item) => item.file === file));
		const canRedo = state === 'undone' || state === 'partly kept';
		const flags = whole ? [] : [state !== 'undone' && 'revert', canRedo && 'redo', from !== null && 'before', to !== null && 'after'].filter(Boolean);
		return { event, state, ...history.getCounts(event), parts: whole ? [] : history.getParts(event), flags: ['event', ...flags].join(' ') };
	};

	const timeline = createTimeline({ context, toRow });

	const updateTimeline = (folders) => {
		const events = history.load().filter(({ path: file, agent }) => !hidden.has(agent) && folders.some((folder) => isInside(file, folder)));
		const key = [history.getStamp(), new Date().toDateString(), ...folders, ...hidden, ...pending.map(({ file }) => file)].join('|');
		timeline.update({ key, batches: history.getBatches(events), note: hidden.size ? `without ${[...hidden].map((agent) => getAgent(agent).name).join(', ')}` : '' });
	};

	const getMoment = (at) => new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

	// Both sides of a past change, read from the timeline's saved versions.
	const showEvent = async ({ path: file, from, to, at, agent, whole, restore }) => {
		const uri = vscode.Uri.file(file);
		if (whole) return fs.existsSync(file) ? await commands.executeCommand('vscode.open', uri) : window.showInformationMessage(`${NAME}: ${path.basename(file)} is not text, so there are no lines to show, and the file is gone.`);

		const side = (name) => vscode.Uri.from({ scheme: PAST, path: file, query: name || '' });
		await commands.executeCommand('vscode.diff', side(from), side(to), `${path.basename(file)} · ${restore ? 'You' : getAgent(agent).name} · ${getMoment(at)}`, { preview: true });
	};

	const openForChange = async (file) => {
		const document = await workspace.openTextDocument(vscode.Uri.file(file));
		if (isBehind(document, file) || document.isDirty) throw new Error(`${path.basename(file)} ${document.isDirty ? 'has unsaved changes. Save or revert it first' : 'changed just now, so nothing was done. Try again'}.`);

		return document;
	};

	const trashAfter = async (file, question) => {
		if (!(await window.showWarningMessage(question, { modal: true }, 'Move to Trash'))) return false;

		await workspace.fs.delete(vscode.Uri.file(file), { useTrash: true });
		return true;
	};

	// Undoes one past change, or makes it again, in the file as it is now.
	const replayEvent = async (event, isRedo) => {
		const { path: file } = event;
		const name = path.basename(file);
		const [base, target] = isRedo ? [event.from, event.to] : [event.to, event.from];
		const total = history.getParts(event).length;
		const all = Array.from({ length: total }, (_, index) => index);
		const state = isRedo ? 'kept' : 'undone';
		const current = readText(file);

		if (base === null) {
			if (current?.existed) throw new Error(`${name} exists again, so it was left alone.`);
			await workspace.fs.writeFile(vscode.Uri.file(file), Buffer.from(history.getText(target)));
			return history.mark(event, state, all);
		}
		if (!current?.existed) throw new Error(`${name} is gone, so there is nothing to change.`);
		if (target === null) {
			if (current.content !== history.getText(base)) throw new Error(`${name} was edited since, so it was left alone.`);
			if (await trashAfter(file, `Move ${name} to the trash?`)) history.mark(event, state, all);
			return;
		}

		const document = await openForChange(file);
		const { done, text } = history.replay(event, document.getText(), isRedo);
		if (!done.length) throw new Error(`Those lines in ${name} were edited since, so nothing was changed.`);

		await replaceText({ document, text, range: getWholeRange(document) });
		history.mark(event, state, done);
		if (done.length < total) window.showInformationMessage(`${NAME}: ${done.length} of ${plural(total, 'part')} ${isRedo ? 'made again' : 'undone'} in ${name}. The rest was edited since.`);
	};

	// Sets a file back to one of the versions the timeline saved. The version it replaces is logged, so this can be reverted too.
	const restoreMoment = async (event, isAfter) => {
		const { path: file, at } = event;
		const name = path.basename(file);
		const text = history.getText(isAfter ? event.to : event.from);
		const detail = 'Everything that changed in the file since then is replaced. The Timeline keeps the version you have now, so you can revert this.';
		const answer = await window.showWarningMessage(`Restore ${name} to how it was ${isAfter ? 'after' : 'before'} the change of ${getMoment(at)}?`, { detail, modal: true }, 'Restore File');
		if (!answer) return;

		const current = readText(file);
		if (current?.existed) {
			const document = await openForChange(file);
			if (document.getText() === text) return window.showInformationMessage(`${NAME}: ${name} already is how it was then.`);
			await replaceText({ document, text, range: getWholeRange(document) });
		} else await workspace.fs.writeFile(vscode.Uri.file(file), Buffer.from(text));

		logChange({ at: Date.now(), agent: 'you', path: file, restore: true, deleted: false, existed: !!current?.existed, from: current?.existed ? keepText(current.content) : null, to: keepText(text) });
	};

	const past = {
		showEvent,
		redoEvent: (event) => replayEvent(event, true),
		revertEvent: (event) => replayEvent(event, false),
		restoreAfter: (event) => restoreMoment(event, true),
		restoreBefore: (event) => restoreMoment(event, false),
	};

	const filterTimeline = async () => {
		const agents = [...new Set(history.load().map(({ agent }) => agent))].filter((agent) => agent !== 'you');
		const items = agents.map((agent) => ({ agent, label: getAgent(agent).name, picked: !hidden.has(agent) }));
		const picked = await window.showQuickPick(items, { canPickMany: true, title: 'Show changes by' });
		if (!picked) return;

		hidden = new Set(agents.filter((agent) => !picked.some((item) => item.agent === agent)));
		refresh();
	};

	const perform = async (action, editor = window.activeTextEditor, given) => {
		try {
			if (action === 'openFile') return await openFile(given);
			if (action === 'openItem') return await openPending(given.item, given.block?.bStart);
			if (action === 'keepItem' || action === 'undoItem') {
				await decideItem(action === 'keepItem', given);
				return refresh();
			}
			if (past[action]) {
				await past[action](given.event);
				return refresh();
			}
			if (action === 'nextFile' || action === 'previousFile') return await openNextFile(editor?.document, action === 'previousFile');
			if (action === 'keepAll' || action === 'undoAll') {
				if (pending.length) await (action === 'keepAll' ? keepAll() : undoEveryFile());
				return refresh();
			}
			if (!editor) return;

			const { document, viewColumn } = editor;
			if (action === 'next' || action === 'previous') {
				step(editor, given, action === 'next' ? 1 : -1);
				return await window.showTextDocument(document, { viewColumn });
			}

			const whole = pending.find(({ file, whole: isWhole }) => isWhole && file === realPath(document.uri.fsPath));
			if (whole && (action === 'keepFile' || action === 'undoFile')) {
				await decideItem(action === 'keepFile', { item: whole });
				return refresh();
			}

			// A file or baseline that moved on since the buttons were drawn is drawn again, and nothing else happens.
			const review = getReview(document);
			if (!review?.blocks.length || review !== views.get(editor)?.review) return refresh();
			if (isBehind(document, review.file)) {
				if (document.isDirty) throw new Error(`${path.basename(review.file)} changed on disk while you have unsaved changes. Save or revert it first.`);
				return schedule();
			}

			const block = given || findBlock(review.blocks, editor.selection.active.line);
			const asked = (action === 'keep' || action === 'undo') && getAsk(review, block);
			if (asked?.isWorking) throw new Error(`${getAgent(asked.agent).name} is still working on this change. Stop it first.`);
			const line = await actions[action]({ document, review, block });
			if (asked && line !== null) asks.delete(review.file);
			refresh();
			if (line === null) return;

			const shown = await window.showTextDocument(document, { viewColumn });
			if (line !== undefined) revealFrom(shown, line);
		} catch (error) {
			log.error(error);
			window.showErrorMessage(`${NAME}: ${error.message}`);
			refresh();
		}
	};

	// One at a time, so quick repeated presses each act on the result of the one before.
	const run = (...args) => (queue = queue.then(() => perform(...args)));

	// The add-ons bring their own copy, so the commands don't have to be installed.
	const findClaude = () => {
		const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
		const folder = vscode.extensions.getExtension('anthropic.claude-code')?.extensionPath;
		return [folder && path.join(folder, 'resources', 'native-binary', name), path.join(os.homedir(), '.local', 'bin', name)].filter(Boolean).find(fs.existsSync) || name;
	};

	const findAntigravity = () => {
		const name = process.platform === 'win32' ? 'agy.exe' : 'agy';
		return [path.join(os.homedir(), '.gemini', 'bin', name), path.join(os.homedir(), '.local', 'bin', name)].find(fs.existsSync) || name;
	};

	// The answer shows at the change. A notice is only needed where that can't be seen.
	const showAnswer = async ({ document, block, agent, talk, text, reply }) => {
		const { name } = getAgent(agent);
		const { uri, fileName } = document;
		if (!reply || !hasInsets) return window.showInformationMessage(`${name}: ${reply.slice(0, MAX_REPLY) || 'nothing was changed.'}`, 'OK');

		const file = realPath(uri.fsPath);
		const { line } = asks.get(file);
		const now = getReview(document)?.blocks.find(({ bStart, bEnd }) => line >= bStart && line < Math.max(bEnd, bStart + 1));
		if (!now) return window.showInformationMessage(`${name}: ${reply.slice(0, MAX_REPLY)}`, 'OK');

		asks.set(file, { line, agent, text: '', opened: Date.now(), removed: block.removed.join('\n'), talk: [...talk, { question: text, answer: reply, from: agent }] });
		const at = Math.max(0, now.bEnd - 1);
		if (window.visibleTextEditors.some((editor) => editor.document === document && editor.visibleRanges.some(({ start, end }) => start.line <= at && at <= end.line))) return;

		const show = 'Show';
		if (await window.showInformationMessage(`${name} answered your question in ${path.basename(fileName)}.`, show) === show) reveal(await window.showTextDocument(uri), { bStart: at });
	};

	const getTarget = (editor, given) => {
		const review = getReview(editor.document);
		if (!review?.blocks.length) return null;

		const block = (given && review.blocks.find(({ bStart }) => bStart === given.bStart)) || findBlock(review.blocks, editor.selection.active.line);
		return { review, block, agent: getAsk(review, block)?.agent || findAsker(block) };
	};

	const askActions = {
		ask: async (editor, { review, block, agent }) => {
			const { file } = review;
			const old = asks.get(file);
			if (!agent) throw new Error('Claude Code, Codex or Antigravity has to be installed for this.');
			if (old?.isWorking) throw new Error(`one request at a time in ${path.basename(file)}. The last one is still being worked on.`);
			if (!hasInsets) {
				const text = await window.showInputBox({ title: `Ask ${getAgent(agent).name} to change this`, value: old?.text });
				if (text) await askActions.sendAsk(editor, { review, block, agent }, text);
				return;
			}
			asks.set(file, { agent, talk: [], line: block.bStart, text: old?.text || '', opened: Date.now(), isOpen: true, isTyping: true });
		},
		replyAsk: (_, { review }) => {
			const { file } = review;
			const item = asks.get(file);
			if (item && !item.isWorking) asks.set(file, { ...item, opened: Date.now(), isOpen: true, isTyping: true });
		},
		dropAsk: async ({ document, viewColumn }, { review }) => {
			if (!asks.get(review.file)?.isWorking) asks.delete(review.file);
			await window.showTextDocument(document, { viewColumn });
		},
		closeAsk: async ({ document, viewColumn }, { review }) => {
			const { file } = review;
			const item = asks.get(file);
			if (item?.talk.length) asks.set(file, { ...item, text: '', opened: Date.now(), isOpen: false });
			else asks.delete(file);
			await window.showTextDocument(document, { viewColumn });
		},
		stopAsk: (_, { review }) => asks.get(review.file)?.stop?.abort(),
		askInChat: async ({ document, viewColumn }, { review, block, agent }, text) => {
			const { name } = getAgent(agent);
			const { bStart, bEnd } = block;
			if (!(await commands.getCommands(true)).includes(CHATS[agent])) throw new Error(`the ${name} add-on is not installed here, so there is no chat to add this to.`);

			const last = Math.min(Math.max(bStart, bEnd - 1), document.lineCount - 1);
			await window.showTextDocument(document, { viewColumn, selection: new vscode.Range(Math.min(bStart, last), 0, last, document.lineAt(last).text.length) });
			const said = (asks.get(review.file)?.talk || []).map(({ question, answer }) => `I asked: ${question}\nThe answer was: ${answer}`);
			const note = [...said, text.trim()].filter(Boolean).join('\n\n');
			if (note) await vscode.env.clipboard.writeText(note);
			await commands.executeCommand(CHATS[agent]);
			asks.delete(review.file);
			if (note) window.showInformationMessage(`${NAME}: these lines are in the ${name} chat. ${said.length ? 'What was said here' : 'Your request'} is copied, so paste it there.`);
		},
		sendAsk: async ({ document, viewColumn }, { review, block, agent }, text) => {
			const { file, raw } = review;
			const { name } = getAgent(agent);
			if (!text?.trim()) return;
			if (asks.get(file)?.isWorking) return;
			if (isBehind(document, file)) throw new Error(`${path.basename(file)} changed on disk just now. Try again.`);
			// The agent reads the file from disk.
			if (document.isDirty && !(await document.save())) throw new Error(`${path.basename(file)} could not be saved.`);

			const { bStart } = block;
			const began = Date.now();
			const stop = new AbortController();
			const { talk = [] } = getAsk(review, block) || {};
			const isOther = !block.agents.includes(agent);
			const item = { text, stop, talk, agent, line: bStart, opened: began, isWorking: true, removed: block.removed.join('\n') };
			asks.set(file, item);
			refresh();
			await window.showTextDocument(document, { viewColumn });
			try {
				const cwd = realPath(workspace.getWorkspaceFolder(document.uri)?.uri.fsPath || path.dirname(file));
				const session = isOther ? undefined : history.load().findLast((event) => event.path === file && event.agent === agent && event.session)?.session;
				const { removed, added: now } = toLines(document, block);
				const reply = await ask({ cwd, text, agent, session, removed, isOther, talk: talk.map(({ from, ...said }) => ({ ...said, isOwn: from === agent })), line: bStart + 1, added: now, lines: splitLines(document.getText()), signal: stop.signal, name: path.relative(cwd, file), program: { claude: findClaude, codex: findCodex, antigravity: findAntigravity }[agent]() });
				log.info(`${name} answered after ${Math.round((Date.now() - began) / 1000)} s.`);
				const isSame = readRaw(entryFile(file)) === raw;
				if (isSame) showAnswer({ document, block, agent, talk, text, reply }).catch((error) => log.error(error));
				if (asks.get(file) === item) asks.delete(file);
			} catch (error) {
				// The text stays in the box, so nothing has to be typed again.
				asks.set(file, { text, talk, agent, line: item.line, opened: Date.now(), isOpen: true });
				if (!stop.signal.aborted) throw new Error(`${name} could not do this. ${error.message}`);
			}
		},
	};

	// Runs next to the queue, because a request can take a minute and Keep and Undo must go on working elsewhere.
	const handleAsk = async (action, editor, given, text) => {
		try {
			const target = editor && getTarget(editor, given);
			if (target) await askActions[action](editor, target, text);
		} catch (error) {
			log.error(error);
			window.showErrorMessage(`${NAME}: ${error.message}`);
		}
		if (!isDisposed) refresh();
	};

	const restoreItem = async (item) => {
		const { uri, raw, file, text, after, isCreated } = item;
		const name = path.basename(file);
		if (isCreated) {
			if (fs.existsSync(file)) throw new Error(`${name} exists again, so it was left alone.`);
			await workspace.fs.writeFile(uri, Buffer.from(text));
		} else {
			const document = await workspace.openTextDocument(uri);
			if (document.getText() !== after) throw new Error(`${name} changed after that undo, so it was left alone.`);
			await replaceText({ document, text, range: getWholeRange(document) });
		}

		saveEntry(file, readRaw(entryFile(file)), raw);
		history.unmark(item.marks);
		undone.splice(undone.indexOf(item), 1);
	};

	const restore = async () => {
		const last = undone.at(-1);
		if (!last) return window.showInformationMessage(`${NAME}: there is nothing to restore.`);

		const items = last.batch ? undone.filter((item) => item.batch === last.batch) : [last];
		const failed = [];
		for (const item of items) {
			try {
				await restoreItem(item);
				if (items.length === 1) await window.showTextDocument(item.uri);
			} catch (error) {
				failed.push(error.message);
			}
		}
		if (failed.length) window.showWarningMessage(`${NAME}: ${failed.join(' ')}`);
		refresh();
	};

	const list = async () => {
		refresh();
		const items = pending.map((item) => {
			const { file, count, agents, deleted } = item;
			const names = agents.map((agent) => getAgent(agent).name).join(', ');
			return { item, label: path.basename(file), description: workspace.asRelativePath(path.dirname(file), true), detail: `${names}: ${deleted ? 'deleted' : item.whole ? 'whole file' : plural(count, 'change')}` };
		});
		if (!items.length) return window.showInformationMessage(`${NAME}: nothing to review.`);

		const picked = await window.showQuickPick(items, { title: plural(items.length, 'file') + ' to review', matchOnDescription: true });
		if (!picked) return;

		try {
			await openPending(picked.item);
		} catch (error) {
			window.showWarningMessage(`${NAME}: ${error.message}`);
			refresh();
		}
	};

	const showRemoved = async (uri, line) => {
		const editor = await window.showTextDocument(uri);
		reveal(editor, { bStart: line });
		await commands.executeCommand('editor.action.showHover');
	};

	const hasNode = () => promisify(execFile)('node', ['--version']).then(() => true, () => false);

	const connect = async () => {
		const names = Object.keys(AGENTS);
		const isFirst = !names.some(isConnected);
		const items = names.map((agent) => ({ agent, label: AGENTS[agent].label, description: `~/${AGENTS[agent].file}`, picked: isFirst ? isInstalled(agent) : isConnected(agent) }));
		const picked = await window.showQuickPick(items, { canPickMany: true, ignoreFocusOut: true, title: 'Review edits from', placeHolder: 'Ticked agents get hooks in their settings. Untick to remove them.' });
		if (!picked) return;

		try {
			const added = picked.map(({ agent }) => agent).filter((agent) => !isConnected(agent));
			const dropped = names.filter((agent) => isConnected(agent) && !picked.some((item) => item.agent === agent));
			if (added.length) copyHook();
			for (const agent of added) setHooks(agent, false);
			for (const agent of dropped) setHooks(agent, true);
			if (!added.length && !dropped.length) return;

			await checkTrust();
			const trust = added.includes('codex') && isTrusted === null ? ' In Codex, run /hooks and trust the new hooks.' : '';
			window.showInformationMessage(`${NAME}: settings saved. Restart any agent session that is already running.${trust}`);
			if (added.length && !(await hasNode())) window.showWarningMessage(`${NAME}: the hooks need Node.js, and no \`node\` command was found. Install it from nodejs.org, or edits won't show up here.`);
			if (added.includes('codex')) await offerTrust();
		} catch (error) {
			log.error(error);
			window.showErrorMessage(`${NAME}: the agent settings could not be changed. ${error.message}`);
		}
	};

	const getAddon = () => vscode.extensions.getExtension('openai.chatgpt');

	// The Codex add-on brings its own Codex, so the command doesn't have to be installed.
	const findCodex = () => {
		const bin = path.join(getAddon()?.extensionPath || '', 'bin');
		const name = process.platform === 'win32' ? 'codex.exe' : 'codex';
		const folders = getAddon() && fs.existsSync(bin) ? fs.readdirSync(bin) : [];
		return folders.map((folder) => path.join(bin, folder, name)).find(fs.existsSync) || name;
	};

	const checkTrust = async () => {
		isTrusted = isConnected('codex') ? await readTrust(findCodex(), workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir()) : null;
		updateBar();
		return isTrusted;
	};

	const waitForTrust = async () => {
		if (isWaiting) return;

		isWaiting = true;
		for (let tries = 0; tries < TRUST_TRIES && !isDisposed && isConnected('codex'); tries++) {
			await wait(TRUST_WAIT);
			if (!(await checkTrust())) continue;

			window.showInformationMessage(`${NAME}: Codex trusts the hooks now. Restart any Codex session that is already running.`);
			break;
		}
		isWaiting = false;
	};

	// Trusting is left to the user on purpose: it is Codex's own safety check.
	// The messages have a button because VS Code cuts one without buttons down to a single line.
	const openTrust = async () => {
		if (getAddon()) {
			await vscode.env.openExternal(vscode.Uri.parse(`${vscode.env.uriScheme}://openai.chatgpt/settings/hooks-settings`));
			window.showInformationMessage(`${NAME}: allow the hooks that contain ".keepline/hook.js".`, 'OK');
		} else {
			const terminal = window.createTerminal('Codex');
			terminal.show();
			terminal.sendText('codex');
			window.showInformationMessage(`${NAME}: once Codex has started, type /hooks and trust the hooks that contain ".keepline/hook.js".`, 'OK');
		}
		await waitForTrust();
	};

	const offerTrust = async () => {
		if (isTrusted !== false) return;

		const answer = await window.showWarningMessage(`Codex skips ${NAME}'s hooks until you trust them, so its edits won't show up here.`, 'Trust in Codex');
		if (answer) await openTrust();
	};

	// Extensions live in <data folder>/extensions, next to the argv.json of the editor they run in.
	const argvFile = path.join(context.extensionPath, '..', '..', 'argv.json');
	const isAllowed = () => read(argvFile).includes(`"${ID}"`);

	const quit = async () => {
		const quitNow = `Quit ${vscode.env.appName}`;
		const answer = await window.showInformationMessage(`${NAME}: the buttons are turned on. Quit ${vscode.env.appName} completely and open it again to see them.`, quitNow);
		if (answer) await commands.executeCommand('workbench.action.quit');
	};

	const allowButtons = async () => {
		try {
			if (!fs.existsSync(argvFile)) {
				await vscode.env.clipboard.writeText(`"enable-proposed-api": ["${ID}"],`);
				await commands.executeCommand('workbench.action.configureRuntimeArguments');
				window.showInformationMessage(`${NAME}: paste the copied line after the first { in this file, save it, then quit ${vscode.env.appName} and open it again.`, 'OK');
				return;
			}
			if (!isAllowed()) save(argvFile, editArgv(read(argvFile), false));
			updateBar();
			await quit();
		} catch (error) {
			log.error(error);
			window.showErrorMessage(`${NAME}: the buttons could not be turned on. ${error.message}`);
		}
	};

	const offerButtons = async () => {
		if (!needsButtons || context.globalState.get(NO_BUTTONS)) return;
		if (isAllowed()) return quit();

		const turnOn = 'Turn On';
		const never = 'Keep Links';
		const answer = await window.showInformationMessage(`${NAME} can show Keep and Undo as buttons inside your code. They use VS Code features that are still in preview, so you have to allow them once. This adds one line to argv.json, and the old file is backed up.`, turnOn, never);
		if (answer === never) {
			await context.globalState.update(NO_BUTTONS, true);
			updateBar();
		}
		if (answer === turnOn) await allowButtons();
	};

	const offerAntigravity = async () => {
		if (!vscode.extensions.getExtension(ANTIGRAVITY) || isConnected('antigravity') || context.globalState.get(NO_ANTIGRAVITY)) return;

		const connectNow = 'Connect';
		const never = "Don't Ask Again";
		const answer = await window.showInformationMessage(`${NAME} can review Antigravity's edits too. That adds hooks to ~/${AGENTS.antigravity.file}, and Keep and Undo then replace Antigravity's own Accept and Reject.`, connectNow, never);
		if (answer === never) context.globalState.update(NO_ANTIGRAVITY, true);
		if (answer !== connectNow) return;

		copyHook();
		setHooks('antigravity', false);
		updateBar();
		window.showInformationMessage(`${NAME}: Antigravity is connected. Reload the window, then start a new Antigravity chat.`, 'OK');
	};

	const offerSetup = async () => {
		if (Object.keys(AGENTS).some(isConnected)) {
			copyHook();
			// Hooks from an older version miss the newer tools. Codex then asks to trust the added ones.
			for (const agent of Object.keys(AGENTS)) if (isConnected(agent) && !isCurrent(agent)) setHooks(agent, false);
			await checkTrust();
			await offerTrust();
			return offerAntigravity();
		}
		if (context.globalState.get(DECLINED)) return;

		const connectNow = 'Connect Agents';
		const never = "Don't Ask Again";
		const answer = await window.showInformationMessage(`${NAME} can review edits once it is connected to your coding agents. That adds hooks to each agent's settings file.`, connectNow, never);
		if (answer === never) context.globalState.update(DECLINED, true);
		if (answer === connectNow) await connect();
	};

	// The sidebar shows the steps that are left.
	const getSetup = () => {
		const isOff = needsButtons && !context.globalState.get(NO_BUTTONS);
		return [
			isOff && !isAllowed() && { text: 'Show buttons in your code', action: 'allow' },
			isOff && isAllowed() && { text: 'Quit and reopen to see the buttons', action: 'quit' },
			!Object.keys(AGENTS).some(isConnected) && { text: 'Connect your agents', action: 'connect' },
			isTrusted === false && { text: 'Trust the hooks in Codex', action: 'trust' },
		].filter(Boolean);
	};

	const getAgentStatus = (agent) => {
		if (!isConnected(agent)) return { status: isInstalled(agent) ? 'Not connected' : 'Not installed', command: 'connect', tooltip: 'Click to connect' };
		if (agent !== 'codex' || isTrusted) return { status: 'Connected', command: 'connect', tooltip: 'Click to change which agents are connected' };
		if (isTrusted === false) return { status: 'Hooks not trusted', command: 'trust', tooltip: 'Codex skips the hooks. Click to trust them' };

		return { status: 'Connected, trust unknown', command: 'trust', tooltip: 'Codex could not be asked whether it trusts the hooks. Click to check in Codex' };
	};

	const getStatus = () => {
		const rows = Object.keys(AGENTS).map((agent) => ({ id: agent, agent, label: AGENTS[agent].label, ...getAgentStatus(agent) }));
		if (!needsButtons) return rows;

		const [status, tooltip, command] = isAllowed() ? ['On after a restart', 'Click to quit', 'quit'] : ['Off', 'Click to turn on', 'allow'];
		return [...rows, { id: 'buttons', label: 'Buttons in code', status, tooltip, command }];
	};

	const updater = context.extension.packageJSON.enabledApiProposals && createUpdater({ log, context });

	const openSettings = async () => {
		const items = [
			{ label: '$(plug) Connect or disconnect agents', work: connect },
			isConnected('codex') && { label: '$(shield) Trust the hooks in Codex', work: openTrust },
			needsButtons && { label: '$(eye) Show buttons in code', work: allowButtons },
			{ label: '$(history) Restore the last undo', work: restore },
			{ label: '$(keyboard) Keyboard shortcuts', work: () => commands.executeCommand('workbench.action.openGlobalKeybindings', `@ext:${ID}`) },
			updater && { label: '$(cloud-download) Check for updates', work: () => updater.check({ isManual: true }) },
			{ label: '$(output) Show the log', work: () => log.show() },
		].filter(Boolean);
		const picked = await window.showQuickPick(items, { title: NAME });
		await picked?.work();
	};

	// A floating button passes the file of its own pane, which isn't always the active one.
	const findEditor = (uri) => {
		const { activeTextEditor: active, visibleTextEditors } = window;
		if (!(uri instanceof vscode.Uri) || active?.document.uri.toString() === uri.toString()) return active;

		return visibleTextEditors.find((editor) => isReviewable(editor) && editor.document.uri.toString() === uri.toString()) || active;
	};

	bar = createBar({ log, context, onChange: schedule, onAction: (action, file) => run(action, undefined, file) });
	sidebar = createSidebar({ context });
	sidebar.onDidChangeVisibility(schedule);
	agentStatus = createStatus({ context, getRows: getStatus });
	// Trust can be taken back in Codex at any time, so it is asked again whenever the section is opened.
	agentStatus.onDidChangeVisibility(({ visible }) => visible && checkTrust().catch((error) => log.error(error)));

	const lenses = {
		onDidChangeCodeLenses: lensChange.event,
		provideCodeLenses: (document) => {
			const blocks = hasInsets ? [] : getReview(document)?.blocks || [];
			return blocks.flatMap((block, index) => {
				const line = Math.min(block.bStart, document.lineCount - 1);
				const range = new vscode.Range(line, 0, line, 0);
				const names = block.agents.map((agent) => getAgent(agent).name).join(', ');
				const link = (title, action) => new vscode.CodeLens(range, { title, command: `keepline.${action}`, arguments: [undefined, block] });
				const { removed } = block;
				const more = removed.length > 1 ? ` (+${plural(removed.length - 1, 'line')})` : '';
				const old = removed.length ? [new vscode.CodeLens(range, { title: `− ${toTitle(removed[0])}${more}`, tooltip: 'Show the removed lines', command: 'keepline.showRemoved', arguments: [document.uri, line] })] : [];
				const item = getAsk(getReview(document), block);
				const asking = item?.isWorking ? [link(`${getAgent(item.agent).name} is working… Stop`, 'stopAsk')] : findAsker(block) ? [link('Ask', 'ask')] : [];
				return [link('Keep', 'keep'), link('Undo', 'undo'), ...asking, link(`${index + 1} of ${blocks.length} · ${names}`, 'next'), ...old];
			});
		},
	};

	const watcher = fs.watch(BASELINES, schedule);
	watcher.on('error', (error) => log.warn(error.message));
	// The file watcher can miss events, so this is the safety net.
	const poll = setInterval(refresh, POLL_TIME);

	context.subscriptions.push(
		log,
		hint,
		added,
		widenInsets(),
		status,
		lensChange,
		vscode.languages.registerCodeLensProvider({ scheme: 'file' }, lenses),
		commands.registerCommand('keepline.list', list),
		commands.registerCommand('keepline.restore', restore),
		commands.registerCommand('keepline.connect', connect),
		commands.registerCommand('keepline.trust', openTrust),
		commands.registerCommand('keepline.allow', allowButtons),
		commands.registerCommand('keepline.quit', quit),
		commands.registerCommand('keepline.settings', openSettings),
		commands.registerCommand('keepline.checkUpdates', () => updater?.check({ isManual: true })),
		...['openItem', 'keepItem', 'undoItem'].map((action) => commands.registerCommand(`keepline.${action}`, (node) => node && run(action, undefined, node))),
		commands.registerCommand('keepline.showRemoved', showRemoved),
		commands.registerCommand('keepline.filterTimeline', filterTimeline),
		...Object.keys(past).map((action) => commands.registerCommand(`keepline.${action}`, (node) => node && run(action, undefined, node))),
		workspace.registerTextDocumentContentProvider(PAST, { provideTextDocumentContent: ({ query }) => history.getText(query) }),
		// Menus pass a file and the group it is in. Only the fallback links pass a block.
		...['keep', 'undo', 'next', 'previous', 'keepFile', 'undoFile', 'keepAll', 'undoAll', 'nextFile', 'previousFile'].map((action) => {
			return commands.registerCommand(`keepline.${action}`, (uri, block) => run(action, findEditor(uri), block?.agents ? block : undefined));
		}),
		...['ask', 'stopAsk'].map((action) => commands.registerCommand(`keepline.${action}`, (uri, block) => handleAsk(action, findEditor(uri), block?.agents ? block : undefined))),
		window.onDidChangeVisibleTextEditors(schedule),
		window.onDidChangeActiveTextEditor(schedule),
		window.onDidChangeTextEditorViewColumn(redraw),
		window.onDidChangeTextEditorVisibleRanges(({ textEditor }) => {
			if (views.has(textEditor)) draw(textEditor);
		}),
		window.onDidChangeTextEditorSelection(({ textEditor }) => {
			const { review, active } = views.get(textEditor) || {};
			if (active && findBlock(review.blocks, textEditor.selection.active.line) !== active) draw(textEditor);
		}),
		window.tabGroups.onDidChangeTabGroups(({ opened, closed }) => {
			if (opened.length || closed.length) redraw();
		}),
		workspace.onDidChangeWorkspaceFolders(schedule),
		workspace.onDidChangeConfiguration((event) => {
			if (event.affectsConfiguration('editor')) schedule();
		}),
		workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
			for (const [editor, { insets }] of views) {
				if (editor.document !== document) continue;
				for (const change of contentChanges) for (const record of insets) record.line = shiftLine(record.line, change);
			}
			const item = asks.size && document.uri.scheme === 'file' && asks.get(realPath(document.uri.fsPath));
			if (item) for (const change of contentChanges) item.line = shiftLine(item.line, change);
			if (document.uri.scheme === 'file' && contentChanges.length) schedule();
		}),
		{
			dispose: () => {
				isDisposed = true;
				for (const { stop } of asks.values()) stop?.abort();
				watcher.close();
				clearInterval(poll);
				clearTimeout(timer);
				[...views.keys()].forEach(clear);
			},
		}
	);
	try {
		history.prune();
	} catch (error) {
		log.error(error);
	}
	refresh();
	commands.executeCommand('setContext', 'keepline.needsButtons', needsButtons);
	offerButtons().catch((error) => log.error(error));
	offerSetup().catch((error) => log.error(error));
	updater?.check();
};
