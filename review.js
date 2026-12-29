// Review logic without any `vscode` import, so it runs under plain Node.
// Line numbers are zero-based and ranges exclude their end. `a` is the baseline side, `b` the current file.
const MAX_DISTANCE = 3000;
const PERSON = '@person';

const splitLines = (text) => text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
const getEol = (text) => (text.includes('\r\n') ? '\r\n' : '\n');
const isAgent = (owner) => !!owner && owner !== PERSON;
const getIndent = (line) => (line.trim() ? line.search(/\S/) : Infinity);

const findPath = (a, b) => {
	const max = Math.min(a.length + b.length, MAX_DISTANCE);
	const offset = max + 1;
	const reach = new Int32Array(2 * max + 3);
	const trace = [];

	for (let distance = 0; distance <= max; distance++) {
		trace.push(reach.slice(offset - distance - 1, offset + distance + 2));
		for (let k = -distance; k <= distance; k += 2) {
			const isDown = k === -distance || (k !== distance && reach[offset + k - 1] < reach[offset + k + 1]);
			let x = isDown ? reach[offset + k + 1] : reach[offset + k - 1] + 1;
			while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
			reach[offset + k] = x;
			if (x >= a.length && x - k >= b.length) return trace;
		}
	}

	return null;
};

const diffMiddle = (a, b) => {
	if (!a.length && !b.length) return [];
	const whole = [{ aStart: 0, aEnd: a.length, bStart: 0, bEnd: b.length }];
	if (!a.length || !b.length) return whole;

	// ponytail: Myers keeps every step in memory, so past 3000 changed lines the region becomes one block.
	const trace = findPath(a, b);
	if (!trace) return whole;

	const changes = [];
	let x = a.length;
	let y = b.length;
	for (let distance = trace.length - 1; distance > 0; distance--) {
		const reach = trace[distance];
		const at = (k) => reach[k + distance + 1];
		const k = x - y;
		const isDown = k === -distance || (k !== distance && at(k - 1) < at(k + 1));
		const previousX = at(isDown ? k + 1 : k - 1);
		const previousY = previousX - (isDown ? k + 1 : k - 1);
		const aEnd = isDown ? previousX : previousX + 1;
		const bEnd = isDown ? previousY + 1 : previousY;
		const next = changes[0];

		if (next && next.aStart === aEnd && next.bStart === bEnd) Object.assign(next, { aStart: previousX, bStart: previousY });
		else changes.unshift({ aStart: previousX, aEnd, bStart: previousY, bEnd });
		x = previousX;
		y = previousY;
	}

	return changes;
};

// A pure insertion or deletion can often slide over repeated lines. Start it at the least indented line, as low as possible.
const slide = (changes, a, b) => {
	return changes.map((change, index) => {
		const { aStart, aEnd, bStart, bEnd } = change;
		if (aStart !== aEnd && bStart !== bEnd) return change;

		const isInsert = aStart === aEnd;
		const [lines, start, end] = isInsert ? [b, bStart, bEnd] : [a, aStart, aEnd];
		const previous = changes[index - 1];
		const next = changes[index + 1];
		const top = previous ? (isInsert ? previous.bEnd : previous.aEnd) + 1 : 0;
		const bottom = next ? (isInsert ? next.bStart : next.aStart) - 1 : lines.length;

		let low = 0;
		let high = 0;
		while (start + low - 1 >= top && lines[start + low - 1] === lines[end + low - 1]) low--;
		while (end + high < bottom && lines[start + high] === lines[end + high]) high++;

		let best = low;
		for (let shift = low; shift <= high; shift++) if (getIndent(lines[start + shift]) <= getIndent(lines[start + best])) best = shift;
		return { aStart: aStart + best, aEnd: aEnd + best, bStart: bStart + best, bEnd: bEnd + best };
	});
};

const diffLines = (a, b) => {
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let tail = 0;
	while (tail < a.length - start && tail < b.length - start && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;

	const middle = diffMiddle(a.slice(start, a.length - tail), b.slice(start, b.length - tail));
	const changes = middle.map(({ aStart, aEnd, bStart, bEnd }) => {
		return { aStart: aStart + start, aEnd: aEnd + start, bStart: bStart + start, bEnd: bEnd + start };
	});

	return slide(changes, a, b);
};

// Blame keeps an owner for every line, plus one for every gap between lines, because deleted lines leave no line behind.
const createBlame = (lines) => ({ lines, owners: lines.map(() => null), gaps: Array(lines.length + 1).fill(null) });

const advance = (blame, lines, agent) => {
	const { owners, gaps } = blame;
	const next = createBlame(lines);
	let a = 0;
	let b = 0;
	const copyUntil = (end) => {
		for (; a < end; a++, b++) {
			next.owners[b] = owners[a];
			next.gaps[b] = next.gaps[b] || gaps[a];
		}
		next.gaps[b] = next.gaps[b] || gaps[a];
	};

	for (const { aStart, aEnd, bStart, bEnd } of diffLines(blame.lines, lines)) {
		copyUntil(aStart);
		// A person or a formatter reworking an agent's lines doesn't end the review, so those lines keep their owner.
		const owner = agent || owners.slice(aStart, aEnd).findLast(isAgent) || PERSON;
		next.owners.fill(owner, bStart, bEnd);
		if (bStart === bEnd) next.gaps[bStart] = owner;
		a = aEnd;
		b = bEnd;
	}
	copyUntil(blame.lines.length);

	return next;
};

const getBlame = ({ blame, edits, content }, text) => {
	const start = blame ? { ...blame, lines: splitLines(blame.text) } : createBlame(splitLines(edits[0] ? edits[0].from : content));
	const latest = edits.reduce((state, { from, to, agent }) => advance(advance(state, splitLines(from), null), splitLines(to), agent), start);

	return advance(latest, splitLines(text), null);
};

const getLastAgent = ({ edits, agent }) => edits.at(-1)?.agent || agent;

// Repeated lines can line up differently here than in the blame. A change of unknown origin is shown, never hidden.
const getAgents = ({ owners, gaps }, { bStart, bEnd }, entry) => {
	const { edits } = entry;
	const known = [...owners.slice(bStart, bEnd), ...gaps.slice(bStart, bEnd + 1)].filter(Boolean);
	const found = new Set(known.length ? known.filter(isAgent) : [getLastAgent(entry)]);
	const recency = (agent) => edits.findLastIndex((edit) => edit.agent === agent);

	return [...found].sort((one, other) => recency(one) - recency(other));
};

// Lines that were only added can be split by agent, because every part undoes on its own.
const splitByAgent = (change, { owners }) => {
	const { aStart, aEnd, bStart, bEnd } = change;
	if (aStart !== aEnd) return [change];

	const parts = [];
	for (let line = bStart; line < bEnd; line++) {
		const owner = owners[line];
		const part = parts.at(-1);
		if (part && (!owner || !part.owner || owner === part.owner)) Object.assign(part, { bEnd: line + 1, owner: part.owner || owner });
		else parts.push({ aStart, aEnd, owner, bStart: line, bEnd: line + 1 });
	}

	return parts;
};

// Two edits with only a bracket or a blank line between them read as one change.
const joinClose = (blocks, lines) => {
	return blocks.reduce((joined, block) => {
		const last = joined.at(-1);
		const gap = last ? lines.slice(last.bEnd, block.bStart) : [];
		const size = last ? last.bEnd - last.bStart + last.aEnd - last.aStart + block.bEnd - block.bStart + block.aEnd - block.aStart : 0;
		const isClose = gap.length && gap.join('').replace(/\s/g, '').length <= 4 && size > 5;
		if (!isClose || last.agents.join() !== block.agents.join()) return [...joined, block];

		return [...joined.slice(0, -1), { ...last, aEnd: block.aEnd, bEnd: block.bEnd }];
	}, []);
};

// `agents` is ordered, with the one that edited last at the end. The person's own changes are left out.
const getBlocks = (entry, text) => {
	const a = splitLines(entry.content);
	const blame = getBlame(entry, text);
	const { lines } = blame;
	const isNew = a.length === 1 && !a[0] && lines.length > 1 && !lines.at(-1);
	const changes = isNew ? [{ aStart: 0, aEnd: 0, bStart: 0, bEnd: lines.length - 1 }] : diffLines(a, lines);
	const blocks = changes
		.flatMap((change) => splitByAgent(change, blame))
		.map(({ owner, ...change }) => ({ ...change, agents: getAgents(blame, change, entry) }))
		.filter(({ agents }) => agents.length);

	return joinClose(blocks, lines).map((block) => ({ ...block, removed: a.slice(block.aStart, block.aEnd) }));
};

const settle = (entry, blame) => {
	const { lines, owners, gaps } = blame;
	return { ...entry, edits: [], agent: getLastAgent(entry), blame: { gaps, owners, text: lines.join('\n') } };
};

const keepBlock = (entry, text, { aStart, aEnd, bStart, bEnd }) => {
	const { content } = entry;
	const blame = getBlame(entry, text);
	const lines = splitLines(content);
	lines.splice(aStart, aEnd - aStart, ...blame.lines.slice(bStart, bEnd));
	blame.owners.fill(null, bStart, bEnd);
	blame.gaps.fill(null, bStart, bEnd + 1);
	const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';

	return settle({ ...entry, existed: true, content: bom + lines.join(getEol(content || text)) }, blame);
};

// The result describes the edit to make in the file: replace `start`..`end` (line, character) with `lines` joined by its line ending.
const undoBlock = (entry, text, { aStart, aEnd, bStart, bEnd }) => {
	const { lines } = getBlame(entry, text);
	const restored = splitLines(entry.content).slice(aStart, aEnd);
	const after = [...lines.slice(0, bStart), ...restored, ...lines.slice(bEnd)];
	const blame = getBlame(entry, text);
	blame.lines = after;
	blame.owners.splice(bStart, bEnd - bStart, ...restored.map(() => null));
	blame.gaps.splice(bStart, bEnd - bStart + 1, ...Array(restored.length + 1).fill(null));

	const endOf = (line) => ({ line, character: lines[line].length });
	const edit = (() => {
		if (restored.length && bStart < bEnd) return { start: { line: bStart, character: 0 }, end: endOf(bEnd - 1), lines: restored };
		if (bEnd < lines.length) return { start: { line: bStart, character: 0 }, end: { line: bEnd, character: 0 }, lines: restored.length ? [...restored, ''] : [''] };
		if (bStart > 0) return { start: endOf(bStart - 1), end: endOf(lines.length - 1), lines: restored.length ? ['', ...restored] : [''] };

		return { start: { line: 0, character: 0 }, end: endOf(lines.length - 1), lines: restored.length ? restored : [''] };
	})();

	return { edit, lines: after, entry: settle(entry, blame) };
};

const undoAll = (entry, text) => {
	const lines = getBlame(entry, text).lines;
	const original = splitLines(entry.content);
	for (const { aStart, aEnd, bStart, bEnd } of getBlocks(entry, text).reverse()) lines.splice(bStart, bEnd - bStart, ...original.slice(aStart, aEnd));

	return lines;
};

// Antigravity shows a change by writing the removed lines back between the new ones. True when `shown` is exactly that, with nothing typed in it.
const isMixed = (shown, text, olds) => {
	const lines = splitLines(shown);
	const old = new Set(olds.flatMap(splitLines));
	const added = diffLines(splitLines(text), lines);
	return !!added.length && added.every(({ aStart, aEnd, bStart, bEnd }) => aStart === aEnd && lines.slice(bStart, bEnd).every((line) => old.has(line)));
};

module.exports = { isMixed, getEol, undoAll, diffLines, getBlocks, keepBlock, undoBlock, splitLines };
