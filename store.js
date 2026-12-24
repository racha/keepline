// Pending reviews as the extension sees them. Hooks write the entries, so every change here goes through their lock.
const fs = require('node:fs');
const path = require('node:path');
const { makeDir, BASELINES, readRaw, readText, withLock, sameBytes, entryFile, writeAtomic } = require('./hook');
const { getBlocks, splitLines } = require('./review');

// An agent can replace a file in two steps, so a review has to look finished for this long before it is dropped.
const SETTLE_TIME = 1500;

const cache = new Map();

const parseEntry = (raw) => {
	try {
		const entry = JSON.parse(raw);
		return typeof entry.path === 'string' && Array.isArray(entry.edits) ? entry : null;
	} catch {
		return null;
	}
};

const loadEntry = (file) => {
	const raw = readRaw(entryFile(file));
	const entry = raw && parseEntry(raw);

	return entry ? { raw, entry } : null;
};

// Changes nothing and returns false when an agent touched the entry in the meantime.
const saveEntry = (file, raw, entry) => {
	return withLock(file, () => {
		const target = entryFile(file);
		if (readRaw(target) !== raw) return false;

		if (entry) writeAtomic(target, typeof entry === 'string' ? entry : JSON.stringify(entry));
		else {
			const { blob } = parseEntry(raw) || {};
			fs.rmSync(target, { force: true });
			if (blob) fs.rmSync(blob, { force: true });
		}
		return true;
	});
};

const examine = (entry) => {
	const { path: file, edits, existed, agent, whole, blob } = entry;
	if (whole) {
		const size = fs.statSync(file, { throwIfNoEntry: false })?.size;
		const result = { size, whole, count: 1, added: 0, removed: 0, blocks: [], agents: [...new Set(edits.map((edit) => edit.agent))] };
		if (size === undefined) return existed ? { ...result, deleted: true } : { count: 0 };

		return existed && sameBytes(blob, file) ? { count: 0 } : result;
	}

	const current = readText(file);
	if (!current) return { count: 0 };

	const last = edits.at(-1);
	if (!current.existed) return existed && last?.deleted ? { count: 1, added: 0, deleted: true, agents: [last.agent], removed: splitLines(entry.content).length } : { count: 0 };

	const blocks = getBlocks(entry, current.content);
	const agents = [...new Set(blocks.flatMap((block) => block.agents))];
	const added = blocks.reduce((sum, { bStart, bEnd }) => sum + bEnd - bStart, 0);
	const removed = blocks.reduce((sum, block) => sum + block.removed.length, 0);
	const lines = splitLines(current.content);
	const shown = blocks.map((block) => ({ ...block, lines: lines.slice(block.bStart, block.bEnd) }));
	return { added, removed, blocks: shown, count: blocks.length, agents: agents.length ? agents : [agent] };
};

// One damaged entry or unreadable file must not take the other reviews down with it. It is kept, not dropped.
const inspect = (entry) => {
	try {
		return examine(entry);
	} catch {
		return { count: 0, isBroken: true };
	}
};

const isInside = (file, folder) => file === folder || file.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep);

// Reads what is on disk, so an editor that hasn't reloaded yet can't make a fresh review look finished.
const listPending = (folders) => {
	const pending = [];
	makeDir(BASELINES);
	for (const name of fs.readdirSync(BASELINES).filter((entry) => entry.endsWith('.json'))) {
		const raw = readRaw(path.join(BASELINES, name));
		const entry = raw && parseEntry(raw);
		if (!entry || !folders.some((folder) => isInside(entry.path, folder))) continue;

		const { path: file } = entry;
		const stamp = `${fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs}:${raw}`;
		const known = cache.get(file);
		const isKnown = known?.stamp === stamp;
		const { result, since } = isKnown ? known : { result: inspect(entry), since: Date.now() };
		cache.set(file, { stamp, since, result });
		if (result.count) pending.push({ raw, file, ...result });
		else if (!result.isBroken && Date.now() - since > SETTLE_TIME) saveEntry(file, raw, null);
	}

	return pending.sort((one, other) => one.file.localeCompare(other.file));
};

module.exports = { isInside, loadEntry, saveEntry, listPending };
