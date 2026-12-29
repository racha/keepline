const test = require('node:test');
const assert = require('node:assert/strict');
const { getEol, undoAll, diffLines, getBlocks, keepBlock, undoBlock, splitLines, isMixed } = require('../review');

const entryOf = (content, ...steps) => {
	let from = content;
	const edits = steps.map(([agent, to]) => {
		const edit = { agent, from, to };
		from = to;
		return edit;
	});

	return { edits, content, existed: true, path: '/file' };
};

// Applies the edit the way the editor does, so the positions are tested as well as the lines.
const applyEdit = (text, { start, end, lines }) => {
	const eol = getEol(text);
	const rows = text.split(/\r\n|\n|\r/);
	const head = [...rows.slice(0, start.line), rows[start.line].slice(0, start.character)].join(eol);
	const tail = [rows[end.line].slice(end.character), ...rows.slice(end.line + 1)].join(eol);

	return head + lines.join(eol) + tail;
};

const undoEach = (entry, text) => {
	for (let left = 500; left; left--) {
		const [block] = getBlocks(entry, text);
		if (!block) return text;
		const result = undoBlock(entry, text, block);
		text = applyEdit(text, result.edit);
		assert.deepEqual(splitLines(text), result.lines);
		entry = result.entry;
	}
	assert.fail('undo never finished');
};

const keepEach = (entry, text) => {
	for (let left = 500; left; left--) {
		const [block] = getBlocks(entry, text);
		if (!block) return entry.content;
		entry = keepBlock(entry, text, block);
	}
	assert.fail('keep never finished');
};

const CASES = {
	'replaced line': ['a\nb\nc\n', 'a\nX\nc\n'],
	'pure insertion': ['a\nc\n', 'a\nb\nc\n'],
	'pure deletion': ['a\nb\nc\n', 'a\nc\n'],
	'first line changed': ['a\nb\n', 'X\nb\n'],
	'first line deleted': ['a\nb\n', 'b\n'],
	'first line inserted': ['a\n', 'X\na\n'],
	'last line changed': ['a\nb', 'a\nX'],
	'last line deleted': ['a\nb', 'a'],
	'last line inserted': ['a', 'a\nb'],
	'final newline added': ['a\nb', 'a\nb\n'],
	'final newline removed': ['a\nb\n', 'a\nb'],
	'whole file replaced': ['a\nb\n', 'x\ny\nz\n'],
	'emptied file': ['a\nb\n', ''],
	'filled empty file': ['', 'a\nb\n'],
	'CRLF': ['a\r\nb\r\nc\r\n', 'a\r\nX\r\nY\r\nc\r\n'],
	'CRLF without final newline': ['a\r\nb', 'a\r\nb\r\nc'],
};

for (const [name, [content, current]] of Object.entries(CASES)) {
	test(name, () => {
		const entry = entryOf(content, ['claude', current]);
		assert.ok(getBlocks(entry, current).length);
		assert.equal(undoEach(entry, current), content);
		assert.equal(keepEach(entry, current), current);
		assert.deepEqual(undoAll(entry, current), splitLines(content));
	});
}

test('keep one block and undo the other', () => {
	const content = 'a\nb\nc\nd\ne\n';
	const current = 'a\nB\nc\nD\ne\n';
	const [first] = getBlocks(entryOf(content, ['claude', current]), current);
	const kept = keepBlock(entryOf(content, ['claude', current]), current, first);
	assert.equal(kept.content, 'a\nB\nc\nd\ne\n');
	assert.equal(undoEach(kept, current), 'a\nB\nc\nd\ne\n');
});

test('two agents in one file keep their own blocks', () => {
	const steps = [['claude', 'A\nb\nc\nd\n'], ['codex', 'A\nb\nc\nD\n']];
	assert.deepEqual(getBlocks(entryOf('a\nb\nc\nd\n', ...steps), 'A\nb\nc\nD\n').map(({ agents }) => agents), [['claude'], ['codex']]);
});

test('added lines from two agents split, and each part undoes alone', () => {
	const current = 'one\ntwo\nthree\nfour\n';
	const entry = { ...entryOf('', ['claude', 'one\ntwo\n'], ['codex', current]), existed: false };
	const blocks = getBlocks(entry, current);
	assert.deepEqual(blocks.map(({ agents, bStart, bEnd }) => [agents, bStart, bEnd]), [[['claude'], 0, 2], [['codex'], 2, 4]]);
	assert.equal(applyEdit(current, undoBlock(entry, current, blocks[1]).edit), 'one\ntwo\n');
	assert.equal(applyEdit(current, undoBlock(entry, current, blocks[0]).edit), 'three\nfour\n');
});

test('one replaced block touched by two agents lists both, latest last', () => {
	const steps = [['codex', 'X\nY\nc\n'], ['claude', 'X\nZ\nc\n']];
	assert.deepEqual(getBlocks(entryOf('a\nb\nc\n', ...steps), 'X\nZ\nc\n').map(({ agents }) => agents), [['codex', 'claude']]);
});

test("the person's own edits are not up for review", () => {
	const entry = entryOf('a\nb\nc\nd\n', ['claude', 'A\nb\nc\nd\n']);
	assert.equal(getBlocks(entry, 'A\nb\nc\nmine\n').length, 1);
	assert.equal(getBlocks(entry, 'a\nb\nc\nmine\n').length, 0);
});

test('a formatter pass keeps the owner', () => {
	assert.deepEqual(getBlocks(entryOf('a\nb\n', ['codex', 'a\nfoo( 1 )\n']), 'a\nfoo(1);\n').map(({ agents }) => agents), [['codex']]);
});

test('a kept line that the person edits later stays settled', () => {
	const current = 'A\nb\nC\n';
	const entry = entryOf('a\nb\nc\n', ['claude', current]);
	const kept = keepBlock(entry, current, getBlocks(entry, current)[0]);
	assert.deepEqual(getBlocks(kept, 'mine\nb\nC\n').map(({ bStart }) => bStart), [2]);
});

test('a deleted region keeps its agent', () => {
	assert.deepEqual(getBlocks(entryOf('a\nb\nc\n', ['codex', 'a\nc\n']), 'a\nc\n').map(({ agents, removed }) => [agents, removed]), [[['codex'], ['b']]]);
});

test('an added function starts at its first line', () => {
	const content = 'const a = () => {\n\treturn 1;\n};\n\nconst c = () => {\n\treturn 3;\n};\n';
	const current = content.replace('const c', 'const b = () => {\n\treturn 2;\n};\n\nconst c');
	assert.deepEqual(getBlocks(entryOf(content, ['claude', current]), current).map(({ bStart, bEnd }) => [bStart, bEnd]), [[4, 8]]);
});

test('random edits always rebuild, undo and keep exactly', () => {
	let seed = 7;
	const random = (limit) => (seed = (seed * 48271) % 2147483647) % limit;
	const mutate = (lines) => {
		const next = [...lines];
		for (let count = random(4) + 1; count; count--) next.splice(random(next.length + 1), random(4), ...Array.from({ length: random(4) }, () => 'abcde}\t '[random(8)]));
		return next.length ? next : [''];
	};

	for (let round = 0; round < 3000; round++) {
		const eol = round % 3 ? '\n' : '\r\n';
		const original = Array.from({ length: random(14) + 1 }, () => 'abcde}\t '[random(8)]);
		const one = mutate(original);
		const two = mutate(one);
		const rebuilt = [];
		let at = 0;
		for (const { aStart, aEnd, bStart, bEnd } of diffLines(original, two)) {
			rebuilt.push(...original.slice(at, aStart), ...two.slice(bStart, bEnd));
			at = aEnd;
		}
		assert.deepEqual([...rebuilt, ...original.slice(at)], two);

		const [content, middle, current] = [original, one, two].map((lines) => lines.join(eol));
		const entry = entryOf(content, ['claude', middle], ['codex', current]);
		assert.deepEqual(splitLines(undoEach(entry, current)), original, `undo ${round}`);
		assert.deepEqual(splitLines(keepEach(entry, current)), two, `keep ${round}`);
		assert.deepEqual(undoAll(entry, current), original, `undo all ${round}`);
	}
});

test('a large file diffs quickly', () => {
	const original = Array.from({ length: 20000 }, (_, line) => `line ${line}`);
	const started = Date.now();
	diffLines(original, original.map((line, index) => (index % 50 ? line : `${line} changed`)));
	assert.ok(Date.now() - started < 1000);
});

test("Antigravity's view of both versions is told apart from typing", () => {
	const [old, now] = ['a\n\treturn null;\nb\n', "a\n\treturn 'test';\nb\n"];
	const both = "a\n\treturn null;\n\treturn 'test';\nb\n";
	assert.equal(isMixed(both, now, [old]), true);
	assert.equal(isMixed(now, now, [old]), false);
	assert.equal(isMixed(`${both}mine\n`, now, [old]), false);
	assert.equal(isMixed(both.replace("'test'", "'tests'"), now, [old]), false);
});
