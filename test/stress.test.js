// Many files, several agents, real hook processes running at once.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'keepline-')));
process.env.KEEPLINE_HOME = path.join(home, 'store');
const { loadEntry, saveEntry, listPending } = require('../store');
const { entryFile, BASELINES } = require('../hook');
const { undoAll, getBlocks, keepBlock, undoBlock } = require('../review');

const repo = path.join(home, 'repo');
fs.mkdirSync(repo);
const HOOK = path.join(__dirname, '..', 'hook.js');
const read = (file) => fs.readFileSync(file, 'utf8');
const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));
let calls = 0;

const hook = (agent, event, id, files) => new Promise((resolve) => {
	const command = ['*** Begin Patch', ...files.map((file) => `*** Update File: ${file}`), '*** End Patch'].join('\n');
	const child = spawn(process.execPath, [HOOK, agent], { stdio: ['pipe', 'pipe', 'pipe'] });
	let output = '';
	child.stdout.on('data', (data) => (output += data));
	child.stderr.on('data', (data) => (output += data));
	child.on('close', (code) => resolve(assert.equal(`${code}${output}`, '0')));
	child.stdin.end(JSON.stringify({ cwd: repo, tool_use_id: id, hook_event_name: event, tool_input: agent === 'codex' ? { command } : { file_path: files[0] } }));
});

const edit = async (agent, files, change) => {
	const id = `call-${calls++}`;
	await hook(agent, 'PreToolUse', id, files);
	for (const file of files) fs.writeFileSync(file, change(read(file)));
	await hook(agent, 'PostToolUse', id, files);
};

const make = (name, count = 60) => {
	const file = path.join(repo, name);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, Array.from({ length: count }, (_, line) => `line ${line}`).join('\n') + '\n');
	return file;
};

test('24 files edited by three agents at once keep every edit and its owner', async () => {
	const files = Array.from({ length: 24 }, (_, index) => make(`many/dir ${index % 4}/fi'le-ć${index}.ts`));
	const originals = files.map(read);
	await Promise.all(files.map(async (file, index) => {
		await edit('claude', [file], (text) => text.replace('line 5\n', `claude ${index}\n`));
		await edit('codex', [file], (text) => text.replace('line 30\n', `codex ${index}\nmore\n`));
		await edit('gemini', [file], (text) => text.replace('line 50\n', ''));
	}));
	assert.equal(listPending([repo]).length, 24);
	files.forEach((file, index) => {
		const { entry } = loadEntry(file);
		assert.deepEqual(getBlocks(entry, read(file)).map(({ agents }) => agents.join()), ['claude', 'codex', 'gemini'], file);
		assert.equal(undoAll(entry, read(file)).join('\n'), originals[index]);
	});
});

test('two agents overlapping in one file never lose an edit', async () => {
	const file = make('overlap.ts');
	const original = read(file);
	await Promise.all(['claude', 'codex'].map(async (agent, offset) => {
		for (let round = 0; round < 6; round++) await edit(agent, [file], (text) => text.replace(`line ${10 + round * 4 + offset * 2}\n`, `${agent} ${round}\n`));
	}));
	const { entry } = loadEntry(file);
	assert.equal(getBlocks(entry, read(file)).length, 12);
	assert.equal(undoAll(entry, read(file)).join('\n'), original);
});

test('keeping and undoing while an agent keeps editing loses nothing', async () => {
	const file = make('busy.ts', 200);
	let isDone = false;
	const agent = (async () => {
		for (let round = 0; round < 10; round++) await edit('claude', [file], (text) => text.replace(`line ${round * 15 + 3}\n`, `new ${round}\n`));
		isDone = true;
	})();
	let kept = 0;
	while (!isDone) {
		const loaded = loadEntry(file);
		const text = read(file);
		const [block] = loaded ? getBlocks(loaded.entry, text) : [];
		if (block && loaded.entry.edits.at(-1)?.to === text && saveEntry(file, loaded.raw, keepBlock(loaded.entry, text, block))) kept++;
		await wait(15);
	}
	await agent;
	const { entry } = loadEntry(file);
	assert.ok(kept > 0);
	assert.equal(kept + getBlocks(entry, read(file)).length, 10);
});

test('one patch over 20 files, and a damaged entry harms nobody else', async () => {
	const files = Array.from({ length: 20 }, (_, index) => make(`patch/${index}.ts`));
	await edit('codex', files, (text) => text.replace('line 1\n', 'changed\n'));
	fs.writeFileSync(entryFile(files[0]), '{"path":"' + files[0] + '","edits":[{"nonsense":1}]}');
	fs.writeFileSync(path.join(BASELINES, 'junk.json'), 'not json');
	assert.equal(listPending([path.join(repo, 'patch')]).length, 19);
});

test('a lock left by a crashed hook only delays the next edit', async () => {
	const file = make('locked.ts');
	fs.mkdirSync(`${entryFile(file)}.lock`);
	await edit('claude', [file], (text) => text.replace('line 1\n', 'changed\n'));
	assert.equal(getBlocks(loadEntry(file).entry, read(file)).length, 1);
});

test('odd files: empty, no final newline, emoji, one huge line, 30,000 lines', async () => {
	const cases = { empty: ['', 'one\ntwo\n'], bare: ['a\nb', 'a\nc'], emoji: ['👩‍💻\nž\n', '👩‍💻\nš\n'], wide: ['x'.repeat(500000), 'y'.repeat(500000)], blank: ['\n\n\n', '\n\n\n\n'], cleared: ['a\nb\n', ''] };
	for (const [name, [from, to]] of Object.entries(cases)) {
		const file = path.join(repo, `${name}.txt`);
		fs.writeFileSync(file, from);
		await edit('claude', [file], () => to);
		const { entry } = loadEntry(file);
		const blocks = getBlocks(entry, to);
		assert.ok(blocks.length, name);
		assert.equal(undoAll(entry, to).join('\n'), from, name);
		assert.equal(getBlocks(keepBlock(entry, to, blocks[0]), to).length, blocks.length - 1, name);
		assert.equal(undoBlock(entry, to, blocks[0]).lines.join('\n'), from, name);
	}
	const big = make('big.txt', 30000);
	const original = read(big);
	await edit('claude', [big], (text) => text.replaceAll('0\n', '0!\n'));
	const { entry } = loadEntry(big);
	const started = Date.now();
	assert.equal(undoAll(entry, read(big)).join('\n'), original);
	console.log(`30,000 lines with 3,000 changes: ${Date.now() - started} ms`);
});

test('an edit made while a hook waits for its turn is still recorded', async () => {
	const file = make('waiting.ts');
	const lock = `${entryFile(file)}.lock`;
	await hook('claude', 'PreToolUse', 'waiting', [file]);
	fs.writeFileSync(file, read(file).replace('line 10\n', 'claude\n'));
	fs.mkdirSync(lock, { recursive: true });
	const waiting = hook('claude', 'PostToolUse', 'waiting', [file]);
	await wait(400);
	fs.writeFileSync(file, read(file).replace('line 20\n', 'codex\n'));
	fs.rmSync(lock, { recursive: true });
	await waiting;
	assert.equal(loadEntry(file).entry.edits.at(-1).to, read(file));
});

test('an edit is not lost when another agent starts and finishes before it is recorded', async () => {
	for (const isReviewed of [false, true]) {
		const file = make(`between-${isReviewed}.ts`);
		const original = read(file);
		if (isReviewed) await edit('claude', [file], (text) => text.replace('line 1\n', 'first\n'));
		await hook('codex', 'PreToolUse', `slow-${isReviewed}`, [file]);
		fs.writeFileSync(file, read(file).replace('line 10\n', 'codex\n'));
		await edit('claude', [file], (text) => text.replace('line 30\n', 'claude\n'));
		await hook('codex', 'PostToolUse', `slow-${isReviewed}`, [file]);
		const { entry } = loadEntry(file);
		assert.deepEqual(getBlocks(entry, read(file)).map(({ agents }) => agents.join()), [...(isReviewed ? ['claude'] : []), 'codex', 'claude']);
		assert.equal(undoAll(entry, read(file)).join('\n'), original);
	}
});
