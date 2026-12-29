#!/usr/bin/env node
// Runs before and after every agent edit: `node hook.js <agent>`, with the hook payload on stdin.
// It must never disturb the agent: every error is swallowed, nothing is printed, and it always exits 0.
// The extension requires this file too, so both sides share one storage format.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = process.env.KEEPLINE_HOME || path.join(os.homedir(), '.keepline');
const BASELINES = path.join(ROOT, 'baselines');
const STAGED = path.join(ROOT, 'staged');
const BLOBS = path.join(ROOT, 'blobs');
const HISTORY = path.join(ROOT, 'history');
const TEXTS = path.join(HISTORY, 'text');
const MAX_BYTES = 2 * 1024 * 1024;
// A file that can't be shown line by line is reviewed whole, from a copy of its original.
const MAX_WHOLE = 100 * 1024 * 1024;
const CHUNK = 1024 * 1024;
// A terminal command can change any file, so Git says which ones are worth copying before it runs.
const MAX_SNAPSHOT_FILES = 500;
const MAX_SNAPSHOT_BYTES = 20 * 1024 * 1024;
const GIT_TIMEOUT = 4000;
const SHELL_BUDGET = 6000;
const MAX_EDITS = 40;
// The wait outlasts a lock left by a crashed hook, and still fits the 10 second hook timeout.
const LOCK_WAIT = 6000;
const LOCK_STALE = 4000;
// A permission prompt can stay open for hours between the two hooks.
const STAGE_TTL = 24 * 60 * 60 * 1000;
const PRIVATE_DIRS = ['.claude', '.codex', '.grok', '.gemini'].map((name) => path.join(os.homedir(), name)).concat(ROOT);

const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 32);
const entryFile = (file) => path.join(BASELINES, `${hash(file)}.json`);
const makeDir = (dir) => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

const readRaw = (file) => {
	try {
		return fs.readFileSync(file, 'utf8');
	} catch {
		return '';
	}
};

const writeAtomic = (file, text) => {
	makeDir(path.dirname(file));
	const temp = `${file}.${randomUUID()}.tmp`;
	fs.writeFileSync(temp, text, { mode: 0o600 });
	fs.renameSync(temp, file);
};

const withLock = (file, work) => {
	makeDir(BASELINES);
	const lock = `${entryFile(file)}.lock`;
	const deadline = Date.now() + LOCK_WAIT;

	for (;;) {
		try {
			fs.mkdirSync(lock);
			break;
		} catch (error) {
			if (error.code !== 'EEXIST' || Date.now() > deadline) throw error;
			const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
			if (age > LOCK_STALE) fs.rmSync(lock, { recursive: true, force: true });
			else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
		}
	}

	try {
		return work();
	} finally {
		fs.rmSync(lock, { recursive: true, force: true });
	}
};

// Two spellings of one file must share an entry, and the file itself may not exist yet.
const realPath = (file) => {
	try {
		return fs.realpathSync.native(file);
	} catch {
		const parent = path.dirname(file);
		return parent === file ? file : path.join(realPath(parent), path.basename(file));
	}
};

const decode = (bytes) => {
	if (bytes.length > MAX_BYTES) return null;

	try {
		const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
		return content.includes('\0') ? null : content;
	} catch {
		return null;
	}
};

// Returns null for anything that can't be reviewed as text.
const readText = (file) => {
	const stat = fs.statSync(file, { throwIfNoEntry: false });
	if (!stat) return { existed: false, content: '' };
	if (!stat.isFile() || stat.size > MAX_BYTES) return null;

	const content = decode(fs.readFileSync(file));
	return content === null ? null : { existed: true, content };
};

// Text comes back with its content. Anything else that is a file of a sane size is marked `whole`.
const readState = (file) => {
	const text = readText(file);
	if (text) return text;

	const stat = fs.statSync(file, { throwIfNoEntry: false });
	return stat?.isFile() && stat.size <= MAX_WHOLE ? { existed: true, whole: true } : null;
};

const sameBytes = (one, other) => {
	const [size, otherSize] = [one, other].map((file) => fs.statSync(file, { throwIfNoEntry: false })?.size);
	if (size === undefined || size !== otherSize) return false;

	const fds = [one, other].map((file) => fs.openSync(file, 'r'));
	const [chunk, otherChunk] = [Buffer.alloc(CHUNK), Buffer.alloc(CHUNK)];
	try {
		for (;;) {
			const count = fs.readSync(fds[0], chunk, 0, CHUNK, null);
			const otherCount = fs.readSync(fds[1], otherChunk, 0, CHUNK, null);
			if (count !== otherCount || !chunk.subarray(0, count).equals(otherChunk.subarray(0, count))) return false;
			if (!count) return true;
		}
	} finally {
		for (const fd of fds) fs.closeSync(fd);
	}
};

const parse = (value) => {
	if (typeof value !== 'string') return value || {};

	try {
		return JSON.parse(value);
	} catch {
		return { command: value };
	}
};

const isPrivate = (file) => path.basename(file).startsWith('.env') || PRIVATE_DIRS.some((dir) => file.startsWith(dir + path.sep));

// A call that names no file but carries a command is a terminal command.
const getTargets = (payload) => {
	const input = parse(payload.tool_input || payload.toolInput || payload.toolArgs);
	const { command, patch, file_path: snake, filePath: camel, path: plain, notebook_path: notebook } = input;
	const text = [command, patch].find((value) => typeof value === 'string' && value.includes('*** Begin Patch')) || '';
	const patched = [...text.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\r?$/gm)].map(([, file]) => file.trim());
	const named = [payload.resolvedPath || snake || camel || plain || notebook].filter((file) => typeof file === 'string' && file);
	const files = [...new Set((patched.length ? patched : named).map((file) => realPath(path.resolve(payload.cwd || process.cwd(), file))))].filter((file) => !isPrivate(file));

	return { files, isShell: !text && !named.length && command !== undefined };
};

const stageFile = (file, callId) => path.join(STAGED, `${hash(file)}-${hash(callId)}.json`);

const isSame = (staged, current, file) => {
	if (staged.existed !== current.existed || !!staged.whole !== !!current.whole) return false;

	return staged.whole ? sameBytes(staged.blob, file) : staged.content === current.content;
};

// Both versions of a change are kept by their hash, so the many edits that share a version store it once.
const keepText = (text) => {
	const name = hash(text);
	const file = path.join(TEXTS, name);
	// The touch tells the clean-up that an old version is still in use.
	if (fs.existsSync(file)) fs.utimesSync(file, new Date(), new Date());
	else writeAtomic(file, text);
	return name;
};

// Which request this hook run belongs to, so the timeline can group what one request changed.
let origin = {};

// One line per change, for the timeline. A failure here must not cost the review that was just saved.
const logChange = (event) => {
	try {
		makeDir(HISTORY);
		fs.appendFileSync(path.join(HISTORY, `${new Date(event.at).toISOString().slice(0, 10)}.jsonl`), `${JSON.stringify({ id: randomUUID(), ...origin, ...event })}\n`, { mode: 0o600 });
	} catch {}
};

const toBlob = (file, { whole, blob, content }) => {
	const target = path.join(BLOBS, `${hash(file)}-${randomUUID()}`);
	makeDir(BLOBS);
	if (whole) fs.copyFileSync(blob, target);
	else fs.writeFileSync(target, content, { mode: 0o600 });
	return target;
};

const toWhole = (file, existed, original, edits) => ({ path: file, existed, whole: true, blob: existed ? toBlob(file, original) : null, edits: edits.map(({ agent, at, deleted }) => ({ agent, at, deleted })) });

// When another agent's hook starts right after this edit was written but before it was recorded, that agent takes the new text for its starting point.
// The edit then sits in front of the other agent's first edit since this one was staged, owned by nobody.
// Going by when each side read the file tells that apart from the reverse, where this edit started from the other agent's unrecorded text.
const findLost = ({ blame, edits }, { at, readAt = at, content }) => {
	const index = edits.findIndex(({ began, from }, place) => began >= readAt && from !== (place ? edits[place - 1].to : blame ? from : content));
	if (index < 0 || content === undefined) return null;

	const previous = edits[index - 1];
	const from = previous?.at >= at ? previous.to : content;
	const { from: to } = edits[index];
	return from === to ? null : { index, from, to };
};

// Only an edit that really happened gets here, so a denied or failed one never starts a review.
const record = (file, staged, agent) => {
	const seen = readState(file);
	if (!seen || isSame(staged, seen, file)) return;

	withLock(file, () => {
		// Another agent may have written the file while this hook waited, and an older text must not replace a newer one.
		const current = readState(file);
		if (!current) return;

		const target = entryFile(file);
		const saved = readRaw(target);
		const { existed, content } = staged;
		const isWhole = staged.whole || current.whole;
		const known = saved ? JSON.parse(saved) : isWhole ? toWhole(file, existed, staged, []) : { path: file, existed, content, edits: [] };
		// A reviewed text file that stopped being text can only be reviewed whole from here on.
		const entry = !known.whole && current.whole ? toWhole(file, known.existed, known, known.edits) : known;
		const { edits } = entry;
		const last = edits.at(-1);
		const mark = { agent, at: Date.now(), deleted: !current.existed };

		if (entry.whole) {
			if (last?.agent === agent) edits[edits.length - 1] = mark;
			else edits.push(mark);
			writeAtomic(target, JSON.stringify(entry));
			return logChange({ ...mark, path: file, whole: true, isFirst: !saved, existed: entry.existed });
		}

		const lost = findLost(entry, staged);
		if (lost) {
			const { index, from, to } = lost;
			if (!index) Object.assign(entry, { existed, content });
			edits.splice(index, 0, { agent, from, to, at: staged.at, began: staged.at, deleted: false });
			writeAtomic(target, JSON.stringify(entry));
			logChange({ ...mark, deleted: false, path: file, isFirst: false, existed: index > 0 || existed, from: keepText(from), to: keepText(to) });
		}

		// Another agent may have finished its own edit since this one was staged. Its lines aren't ours.
		const from = last && last.at >= staged.at ? last.to : content ?? last?.to ?? entry.content;
		if (current.existed && from === current.content) return;

		const next = { ...mark, began: staged.readAt || staged.at, from, to: current.content };
		if (last && last.agent === agent && last.to === from) edits[edits.length - 1] = { ...next, began: last.began, from: last.from };
		else edits.push(next);
		// ponytail: past 40 alternating edits the two oldest merge, which can credit the older lines to the wrong agent.
		if (edits.length > MAX_EDITS) edits.splice(0, 2, { ...edits[1], began: edits[0].began, from: edits[0].from });
		writeAtomic(target, JSON.stringify(entry));
		const hadFile = last && last.at >= staged.at ? !last.deleted : existed;
		logChange({ ...mark, path: file, isFirst: !saved, existed: hadFile, from: hadFile ? keepText(from) : null, to: current.existed ? keepText(current.content) : null });
	});
};

const before = (file, callId) => {
	const at = Date.now();
	const state = readState(file);
	if (!state) return;

	const stage = stageFile(file, callId);
	makeDir(STAGED);
	if (state.whole) fs.copyFileSync(file, `${stage}.blob`);
	writeAtomic(stage, JSON.stringify({ ...state, at, readAt: Date.now() }));
};

const after = (file, callId, agent) => {
	const stage = stageFile(file, callId);
	const blob = `${stage}.blob`;
	const raw = readRaw(stage);
	if (!raw) return;

	try {
		fs.rmSync(stage, { force: true });
		record(file, { ...JSON.parse(raw), blob }, agent);
	} finally {
		fs.rmSync(blob, { force: true });
	}
};

// Git must not take its index lock here: the agent's own Git command may be the next thing to run.
const git = (cwd, args) => execFileSync('git', args, { cwd, timeout: GIT_TIMEOUT, maxBuffer: MAX_WHOLE * 2, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });

// One call gives the commit and every file that differs from it, with whether Git has no older version. Ignored files are left out, so build output is never copied.
const getStatus = (root) => {
	const lines = git(root, ['status', '--porcelain=v2', '--branch', '-z', '--no-renames', '--untracked-files=all']).toString().split('\0');
	const head = lines.find((line) => line.startsWith('# branch.oid '))?.slice(13) || '';
	const skip = { 1: 8, u: 10, '?': 1 };
	const dirty = new Map(lines.filter(([kind]) => skip[kind]).map((line) => [line.split(' ').slice(skip[line[0]]).join(' '), line[0] === '?' || line[2] === 'A']));

	return { head, dirty };
};

const shellStage = (callId) => path.join(STAGED, `shell-${hash(callId)}`);

const beforeShell = (cwd, callId) => {
	const root = git(cwd, ['rev-parse', '--show-toplevel']).toString().trim();
	const { head, dirty } = getStatus(root);
	const stage = shellStage(callId);
	const names = [...dirty.keys()];
	const files = {};
	let bytes = 0;
	makeDir(STAGED);
	// ponytail: every changed file is copied again before each command. Past 500 files or 20 MB the rest go untracked; a cache keyed on size and time would lift that.
	for (const [index, name] of names.slice(0, MAX_SNAPSHOT_FILES).entries()) {
		const file = path.join(root, name);
		const state = isPrivate(realPath(file)) ? null : readState(file);
		if (!state) continue;

		bytes += state.whole ? fs.statSync(file).size : state.content.length;
		if (bytes > MAX_SNAPSHOT_BYTES) break;
		if (state.whole) fs.copyFileSync(file, (state.blob = `${stage}.${index}.blob`));
		files[name] = state;
	}
	writeAtomic(`${stage}.json`, JSON.stringify({ root, head, files, dirty: names, at: Date.now() }));
};

// A file Git had no changes for is read back from the commit, the way a checkout would write it.
const fromGit = (root, head, name, blob) => {
	const bytes = git(root, ['cat-file', '--filters', `${head}:${name}`]);
	const content = decode(bytes);
	if (content !== null) return { existed: true, content };

	fs.writeFileSync(blob, bytes, { mode: 0o600 });
	return { existed: true, whole: true, blob };
};

const afterShell = (callId, agent) => {
	const stage = shellStage(callId);
	const raw = readRaw(`${stage}.json`);
	if (!raw) return;

	const started = Date.now();
	try {
		fs.rmSync(`${stage}.json`, { force: true });
		const { root, head, files, dirty, at } = JSON.parse(raw);
		const now = getStatus(root);
		// A commit, checkout or pull moves many files at once, and none of that is an edit to review.
		if (now.head !== head) return;

		const known = new Set(dirty);
		for (const [index, name] of [...new Set([...Object.keys(files), ...now.dirty.keys()])].entries()) {
			// ponytail: a command that rewrites hundreds of untouched files is cut off here, so the hook stays inside its timeout.
			if (Date.now() - started > SHELL_BUDGET) break;

			const file = realPath(path.join(root, name));
			if (isPrivate(file)) continue;
			try {
				// A file that was changed before the command but not copied can't be told apart from one the command changed.
				const staged = files[name] || (known.has(name) ? null : now.dirty.get(name) ? { existed: false, content: '' } : fromGit(root, head, name, `${stage}.${index}.old`));
				if (staged) record(file, { ...staged, at }, agent);
			} catch {}
		}
	} finally {
		for (const name of fs.readdirSync(STAGED)) if (name.startsWith(`${path.basename(stage)}.`)) fs.rmSync(path.join(STAGED, name), { force: true });
	}
};

const dropOldStages = () => {
	for (const name of fs.readdirSync(STAGED)) {
		const file = path.join(STAGED, name);
		if (Date.now() - fs.statSync(file).mtimeMs > STAGE_TTL) fs.rmSync(file, { force: true });
	}
};

// Antigravity names everything differently, and sends the text of the request but no id for it.
const normalize = (payload) => {
	const { toolCall, conversationId, lastUserInput } = payload;
	if (!toolCall) return payload;

	const { id, args } = toolCall;
	const { Path: file, CommandLine: command } = args || {};
	return { ...payload, session_id: conversationId, prompt_id: hash(`${conversationId}:${lastUserInput}`), tool_use_id: id, tool_input: { file_path: file, command } };
};

const run = () => {
	const payload = normalize(JSON.parse(fs.readFileSync(0, 'utf8')));
	// Cursor also runs the hooks in Claude's settings file for its own agent, which has its own Keep and Undo.
	if (payload.cursor_version) return;

	const event = String(payload.hook_event_name || payload.hookEventName || process.argv[3] || '');
	const isBefore = /^(pre|before)/i.test(event);
	if (!isBefore && !/^(post|after)/i.test(event)) return;

	// A failed edit changed nothing, but a failed command may have changed files before it stopped.
	const { files, isShell } = getTargets(payload);
	if (/failure/i.test(event) && !isShell) return;

	// Grok also runs the hooks in Claude's settings file, and only its environment gives it away.
	const agent = process.env.GROK_HOOK_EVENT ? 'grok' : process.argv[2] || 'other';
	// A request from the review bar runs in a copy of a session, which is gone afterwards. The edit belongs to the original.
	origin = { session: process.env.KEEPLINE_SESSION || payload.session_id || payload.sessionId, turn: payload.prompt_id || payload.turn_id };
	const callId = `${agent}:${payload.tool_use_id || payload.toolUseId || payload.session_id || payload.sessionId || ''}`;

	if (isShell) {
		try {
			if (isBefore) beforeShell(payload.cwd || process.cwd(), callId);
			else afterShell(callId, agent);
		} catch {}
	}
	for (const file of files) {
		try {
			if (isBefore) before(file, callId);
			else after(file, callId, agent);
		} catch {}
	}
	if (isBefore) dropOldStages();
};

if (require.main === module) {
	try {
		run();
	} catch {}
	process.exitCode = 0;
}

module.exports = { ROOT, BASELINES, HISTORY, TEXTS, keepText, logChange, makeDir, readRaw, readText, realPath, withLock, sameBytes, entryFile, writeAtomic };
