// The timeline: every change the hooks logged, and what was decided about each one since.
const fs = require('node:fs');
const path = require('node:path');
const { HISTORY, TEXTS, makeDir, readRaw } = require('./hook');
const { getEol, diffLines, splitLines } = require('./review');

const KEEP_DAYS = 5;
const DAY = 24 * 60 * 60 * 1000;
const PAUSE = 5 * 60 * 1000;

const hunks = new Map();
let loaded = { key: '', events: [] };

const getText = (name) => (name ? readRaw(path.join(TEXTS, name)) : '');
const getDays = () => (fs.existsSync(HISTORY) ? fs.readdirSync(HISTORY).filter((name) => name.endsWith('.jsonl')).sort() : []);

const parse = (line) => {
	try {
		return JSON.parse(line);
	} catch {
		return null;
	}
};

// The saved versions of older changes may be gone already, so those changes must not be offered any more.
const getRecent = (events) => events.filter(({ at }) => at >= Date.now() - KEEP_DAYS * DAY);

// Every change, oldest first, each with the state of its parts: { 0: 'kept', 2: 'undone' }.
const load = () => {
	const days = getDays().map((name) => path.join(HISTORY, name));
	const key = days.map((file) => `${file}:${fs.statSync(file, { throwIfNoEntry: false })?.size}`).join();
	if (key === loaded.key) return getRecent(loaded.events);

	const lines = days.flatMap((file) => readRaw(file).split('\n').map(parse)).filter(Boolean);
	const events = lines.filter(({ id }) => id).map((event) => ({ ...event, states: {} }));
	const byId = new Map(events.map((event) => [event.id, event]));
	for (const { state, marks } of lines.filter((line) => line.marks)) {
		for (const { ref, parts } of marks) {
			const { states } = byId.get(ref) || { states: {} };
			for (const part of parts) state ? (states[part] = state) : delete states[part];
		}
	}

	events.sort((one, other) => one.at - other.at);
	// A file's review starts over each time it has nothing left to review. Decisions only reach the changes of the review in progress.
	const open = new Set();
	for (const event of [...events].reverse()) {
		const { path: file, isFirst, restore } = event;
		event.isOpen = !restore && !open.has(file);
		if (isFirst) open.add(file);
	}

	loaded = { key, events };
	return getRecent(events);
};

// The changes made for one request, newest request first. Older changes and some agents carry no request, so there a pause starts a new batch.
const getBatches = (events) => {
	const latest = new Map();
	const batches = [];
	for (const event of events) {
		const { at, agent, session, turn, restore } = event;
		const day = new Date(at).setHours(0, 0, 0, 0);
		const key = `${agent}:${turn || session || ''}`;
		const known = latest.get(key);
		if (known?.day === day && !restore && (turn || at - known.events[0].at <= PAUSE)) known.events.unshift(event);
		else {
			const batch = { day, events: [event] };
			latest.set(key, batch);
			batches.push(batch);
		}
	}

	return batches.sort((one, other) => other.events[0].at - one.events[0].at);
};

// The parts of a change: each run of lines it replaced. A file that isn't text counts as one part.
const getParts = (event) => {
	const { id, from, to, whole } = event;
	if (whole) return [{ added: [], removed: [] }];
	if (hunks.has(id)) return hunks.get(id);

	const a = from === null ? [] : splitLines(getText(from));
	const b = to === null ? [] : splitLines(getText(to));
	const parts = diffLines(a, b).map((hunk) => ({ ...hunk, removed: a.slice(hunk.aStart, hunk.aEnd), added: b.slice(hunk.bStart, hunk.bEnd) }));
	hunks.set(id, parts);
	return parts;
};

const getCounts = (event) => getParts(event).reduce(({ added, removed }, part) => ({ added: added + part.added.length, removed: removed + part.removed.length }), { added: 0, removed: 0 });

// `isPending` says whether the file still has changes to review.
const getState = (event, isPending) => {
	const { states, restore } = event;
	const total = getParts(event).length;
	const decided = Object.values(states);
	if (restore && !decided.length) return 'restored';
	if (decided.length < total && isPending && event.isOpen) return 'pending';
	if (!decided.length) return 'no decision';

	const isKept = decided.includes('kept');
	return isKept && decided.includes('undone') ? 'partly kept' : isKept ? 'kept' : 'undone';
};

const within = (part, whole) => !!part.length && whole.some((_, start) => part.every((line, index) => whole[start + index] === line));
const overlaps = (one, other) => within(one, other) || within(other, one);
// ponytail: parts are matched by their lines alone, so a short common line such as "}" can match the wrong change in the same file. Matching by position needs each later edit replayed.
const isSamePart = ({ added, removed }, block) => (added.length ? overlaps(added, block.added) : overlaps(removed, block.removed));

const write = (line) => {
	makeDir(HISTORY);
	fs.appendFileSync(path.join(HISTORY, `${new Date().toISOString().slice(0, 10)}.jsonl`), `${JSON.stringify({ at: Date.now(), ...line })}\n`, { mode: 0o600 });
};

// Records a decision on a file, or on one block of it, and returns what it marked so that it can be taken back.
const decide = (file, state, block) => {
	const marks = [];
	for (const event of load().filter((entry) => entry.path === file && entry.isOpen)) {
		const parts = getParts(event).map((part, index) => ({ part, index })).filter(({ part, index }) => !event.states[index] && (!block || (!event.whole && isSamePart(part, block))));
		if (parts.length) marks.push({ ref: event.id, parts: parts.map(({ index }) => index) });
	}
	if (marks.length) write({ state, marks });
	return marks;
};

const getStamp = () => loaded.key;
const mark = ({ id }, state, parts) => write({ state, marks: [{ ref: id, parts }] });
const unmark = (marks) => marks?.length && write({ state: null, marks });

const isBetween = (point, { aStart, aEnd }) => aStart < point && point < aEnd;
const collides = (one, other) => {
	const isOneEmpty = one.aStart === one.aEnd;
	const isOtherEmpty = other.aStart === other.aEnd;
	if (isOneEmpty && isOtherEmpty) return one.aStart === other.aStart;
	if (isOneEmpty) return isBetween(one.aStart, other);
	if (isOtherEmpty) return isBetween(other.aStart, one);

	return one.aStart < other.aEnd && other.aStart < one.aEnd;
};

// Makes the change from `base` to `target` in `current`, part by part. A part whose lines were edited since is left out.
const apply = ({ base, target, current, isReverse }) => {
	const [a, b] = [splitLines(base), splitLines(target)];
	const lines = splitLines(current);
	const forward = isReverse ? diffLines(b, a).map(({ aStart, aEnd, bStart, bEnd }) => ({ aStart: bStart, aEnd: bEnd, bStart: aStart, bEnd: aEnd })) : diffLines(a, b);
	const since = diffLines(a, lines);
	const done = [];

	for (const [index, part] of [...forward.entries()].reverse()) {
		if (since.some((other) => collides(part, other))) continue;

		const shift = since.filter(({ aEnd }) => aEnd <= part.aStart).reduce((sum, { aStart, aEnd, bStart, bEnd }) => sum + bEnd - bStart - (aEnd - aStart), 0);
		lines.splice(part.aStart + shift, part.aEnd - part.aStart, ...b.slice(part.bStart, part.bEnd));
		done.unshift(index);
	}

	return { done, total: forward.length, text: lines.join(getEol(current)) };
};

// Undoes a change in the file as it is now. `isRedo` makes it again instead.
const replay = (event, current, isRedo) => {
	const [from, to] = [getText(event.from), getText(event.to)];
	return isRedo ? apply({ current, base: from, target: to }) : apply({ current, base: to, target: from, isReverse: true });
};

const prune = () => {
	const limit = Date.now() - KEEP_DAYS * DAY;
	for (const name of getDays().filter((day) => Date.parse(day.slice(0, 10)) < limit - DAY)) fs.rmSync(path.join(HISTORY, name), { force: true });
	if (!fs.existsSync(TEXTS)) return;

	for (const name of fs.readdirSync(TEXTS)) {
		const file = path.join(TEXTS, name);
		if (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs < limit) fs.rmSync(file, { force: true });
	}
};

module.exports = { load, mark, getStamp, apply, prune, decide, replay, unmark, getText, getBatches, getParts, getState, getCounts };
