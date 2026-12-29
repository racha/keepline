const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync, execFileSync } = require('node:child_process');

const HOOK = path.join(__dirname, '..', 'hook.js');

const setup = () => {
	const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'keepline-')));
	const home = path.join(base, 'home');
	const work = path.join(base, 'work');
	fs.mkdirSync(work);
	const env = { ...process.env, KEEPLINE_HOME: home, GROK_HOOK_EVENT: '' };
	const run = (agent, payload, extra) => {
		const input = typeof payload === 'string' ? payload : JSON.stringify({ cwd: work, ...payload });
		const { status, stdout, stderr } = spawnSync(process.execPath, [HOOK, agent], { input, encoding: 'utf8', env: { ...env, ...extra } });
		assert.deepEqual({ status, stdout, stderr }, { status: 0, stdout: '', stderr: '' });
	};
	const entries = () => {
		const dir = path.join(home, 'baselines');
		return fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))) : [];
	};

	// The store reads its folder from the environment when it loads, so it runs in a process of its own.
	const pending = () => JSON.parse(execFileSync(process.execPath, ['-e', "console.log(JSON.stringify(require('./store').listPending([process.argv[1]])))", fs.realpathSync(work)], { env, cwd: path.join(__dirname, '..'), encoding: 'utf8' }));

	return { env, run, home, work, entries, pending, file: (name) => path.join(work, name) };
};

const git = ({ work }, ...args) => execFileSync('git', args, { cwd: work, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });

const repo = (box, files) => {
	git(box, 'init', '-q');
	for (const [name, content] of Object.entries(files)) fs.writeFileSync(box.file(name), content);
	git(box, 'add', '-A');
	git(box, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start');
};

const shell = ({ run }, work, { agent = 'claude', id = 'sh', after = 'PostToolUse' } = {}) => {
	const payload = { tool_use_id: id, tool_name: 'Bash', tool_input: { command: 'make it so' } };
	run(agent, { ...payload, hook_event_name: 'PreToolUse' });
	work();
	run(agent, { ...payload, hook_event_name: after });
};

const byName = ({ entries }) => Object.fromEntries(entries().map((entry) => [path.basename(entry.path), entry]));

const edit = ({ run, file }, { agent = 'claude', name = 'a.ts', id = 'one', content, extra }) => {
	const payload = { tool_use_id: id, tool_input: { file_path: file(name) } };
	run(agent, { ...payload, hook_event_name: 'PreToolUse' }, extra);
	fs.writeFileSync(file(name), content);
	run(agent, { ...payload, hook_event_name: 'PostToolUse' }, extra);
};

test('a Claude edit stores the original', () => {
	const box = setup();
	fs.writeFileSync(box.file('a.ts'), 'before\n');
	edit(box, { content: 'after\n' });
	const [{ path: file, content, existed, edits }] = box.entries();
	assert.deepEqual({ file, content, existed }, { file: box.file('a.ts'), content: 'before\n', existed: true });
	assert.deepEqual(edits.map(({ agent, from, to }) => [agent, from, to]), [['claude', 'before\n', 'after\n']]);
	assert.equal(fs.statSync(box.home).mode & 0o777, 0o700);
	assert.deepEqual(fs.readdirSync(path.join(box.home, 'staged')), []);
});

test('a second edit during a review keeps the true original', () => {
	const box = setup();
	fs.writeFileSync(box.file('a.ts'), '1\n');
	edit(box, { content: '2\n' });
	edit(box, { id: 'two', content: '3\n' });
	edit(box, { id: 'three', agent: 'codex', content: '4\n' });
	const [{ content, edits }] = box.entries();
	assert.equal(content, '1\n');
	assert.deepEqual(edits.map(({ agent, from, to }) => [agent, from, to]), [['claude', '1\n', '3\n'], ['codex', '3\n', '4\n']]);
});

test('a multi-file Codex patch', () => {
	const box = setup();
	for (const name of ['update.ts', 'delete.ts', 'move.ts']) fs.writeFileSync(box.file(name), `${name}\n`);
	const command = '*** Begin Patch\n*** Add File: new/add.ts\n+x\n*** Update File: update.ts\n@@\n*** Delete File: delete.ts\n*** Update File: move.ts\n*** Move to: moved.ts\n*** End Patch';
	const payload = { tool_use_id: 'patch', tool_name: 'apply_patch', tool_input: { command } };
	box.run('codex', { ...payload, hook_event_name: 'PreToolUse' });
	fs.mkdirSync(box.file('new'));
	fs.writeFileSync(box.file('new/add.ts'), 'x\n');
	fs.writeFileSync(box.file('update.ts'), 'updated\n');
	fs.rmSync(box.file('delete.ts'));
	fs.renameSync(box.file('move.ts'), box.file('moved.ts'));
	box.run('codex', { ...payload, hook_event_name: 'PostToolUse' });
	const found = Object.fromEntries(box.entries().map(({ path: file, existed, edits }) => [path.relative(box.work, file), [existed, edits[0].deleted]]));
	assert.deepEqual(found, { 'new/add.ts': [false, false], 'update.ts': [true, false], 'delete.ts': [true, true], 'move.ts': [true, true], 'moved.ts': [false, false] });
});

test('a denied or failed edit creates no review', () => {
	const box = setup();
	fs.writeFileSync(box.file('a.ts'), 'same\n');
	const payload = { tool_use_id: 'denied', tool_input: { file_path: box.file('a.ts') } };
	box.run('claude', { ...payload, hook_event_name: 'PreToolUse' });
	box.run('claude', { ...payload, hook_event_name: 'PostToolUseFailure' });
	assert.deepEqual(box.entries(), []);
	box.run('codex', { ...payload, hook_event_name: 'PreToolUse' });
	box.run('codex', { ...payload, hook_event_name: 'PostToolUse' });
	assert.deepEqual(box.entries(), []);
});

test('malformed input is ignored', () => {
	const box = setup();
	for (const input of ['', 'nope', '[]', 'null', '{}', '{"hook_event_name":"PreToolUse","tool_input":7}', '{"hook_event_name":"PostToolUse","tool_input":{"file_path":5}}']) box.run('claude', input);
	assert.deepEqual(box.entries(), []);
});

test('env files are skipped, and binary, non-UTF-8 and oversized files are reviewed whole', () => {
	const box = setup();
	const files = { '.env.local': 'SECRET=1\n', 'image.png': Buffer.from([0, 1, 2]), 'latin.txt': Buffer.from([0xe9, 0x0a]), 'big.txt': 'x'.repeat(3 * 1024 * 1024) };
	for (const [name, content] of Object.entries(files)) {
		fs.writeFileSync(box.file(name), content);
		edit(box, { name, id: name, content: 'changed\n' });
	}
	const found = byName(box);
	assert.deepEqual(Object.keys(found).sort(), ['big.txt', 'image.png', 'latin.txt']);
	for (const [name, { whole, blob, existed, content, edits }] of Object.entries(found)) {
		assert.deepEqual([whole, existed, content, edits.length, edits[0].agent], [true, true, undefined, 1, 'claude']);
		assert.ok(fs.readFileSync(blob).equals(Buffer.from(files[name])));
	}
	assert.deepEqual(fs.readdirSync(path.join(box.home, 'staged')), []);
});

test('a new binary file, a text file that turns binary, and a whole file changed back', () => {
	const box = setup();
	edit(box, { name: 'new.bin', content: Buffer.from([0, 9]) });
	fs.writeFileSync(box.file('t.txt'), 'one\n');
	edit(box, { name: 't.txt', id: 'a', content: 'two\n' });
	edit(box, { name: 't.txt', id: 'b', agent: 'codex', content: Buffer.from([0, 7]) });
	const { 'new.bin': created, 't.txt': turned } = byName(box);
	assert.deepEqual([created.whole, created.existed, created.blob], [true, false, null]);
	assert.equal(fs.readFileSync(turned.blob, 'utf8'), 'one\n');
	assert.deepEqual(turned.edits.map(({ agent }) => agent), ['claude', 'codex']);

	fs.writeFileSync(box.file('p.png'), Buffer.from([0, 1]));
	edit(box, { name: 'p.png', id: 'c', content: Buffer.from([0, 2]) });
	const pending = () => box.pending().map(({ file, whole, count }) => [path.basename(file), whole, count]);
	assert.deepEqual(pending(), [['new.bin', true, 1], ['p.png', true, 1], ['t.txt', true, 1]]);
	fs.writeFileSync(box.file('p.png'), Buffer.from([0, 1]));
	assert.deepEqual(pending().map(([name]) => name), ['new.bin', 't.txt']);
});

test('a terminal command: changed, new and deleted files are recorded, the rest is left alone', () => {
	const box = setup();
	repo(box, { '.gitignore': 'dist/\n', 'clean.ts': 'a\nb\n', 'dirty.ts': 'one\n', 'same.ts': 'keep\n', 'gone.ts': 'bye\n', 'pic.png': Buffer.from([0, 1, 2]), 'calm.ts': 'calm\n' });
	fs.writeFileSync(box.file('dirty.ts'), 'one\nmine\n');
	fs.writeFileSync(box.file('same.ts'), 'keep\nmine\n');
	fs.writeFileSync(box.file('notes.md'), 'my notes\n');
	shell(box, () => {
		fs.writeFileSync(box.file('clean.ts'), 'a\nB\n');
		fs.writeFileSync(box.file('dirty.ts'), 'one\nmine\nagent\n');
		fs.writeFileSync(box.file('made.ts'), 'new\n');
		fs.writeFileSync(box.file('pic.png'), Buffer.from([0, 9]));
		fs.writeFileSync(box.file('.env'), 'SECRET=1\n');
		fs.mkdirSync(box.file('dist'));
		fs.writeFileSync(box.file('dist/out.js'), 'built\n');
		fs.rmSync(box.file('gone.ts'));
	});
	const found = byName(box);
	assert.deepEqual(Object.keys(found).sort(), ['clean.ts', 'dirty.ts', 'gone.ts', 'made.ts', 'pic.png']);
	assert.deepEqual([found['clean.ts'].content, found['clean.ts'].edits[0].to, found['clean.ts'].edits[0].agent], ['a\nb\n', 'a\nB\n', 'claude']);
	assert.deepEqual([found['dirty.ts'].content, found['dirty.ts'].edits[0].to], ['one\nmine\n', 'one\nmine\nagent\n']);
	assert.deepEqual([found['made.ts'].existed, found['gone.ts'].content, found['gone.ts'].edits[0].deleted], [false, 'bye\n', true]);
	assert.ok(fs.readFileSync(found['pic.png'].blob).equals(Buffer.from([0, 1, 2])));
	assert.deepEqual(fs.readdirSync(path.join(box.home, 'staged')), []);
});

test('a terminal command that fails still counts, and one that only reads records nothing', () => {
	const box = setup();
	repo(box, { 'a.ts': 'a\n' });
	fs.writeFileSync(box.file('mine.ts'), 'mine\n');
	shell(box, () => {}, { id: 'read' });
	assert.deepEqual(box.entries(), []);
	shell(box, () => fs.writeFileSync(box.file('a.ts'), 'A\n'), { id: 'fail', after: 'PostToolUseFailure' });
	assert.deepEqual(Object.keys(byName(box)), ['a.ts']);
});

test('a commit or checkout by the agent, and a folder without Git, record nothing', () => {
	const box = setup();
	repo(box, { 'a.ts': 'a\n' });
	shell(box, () => {
		fs.writeFileSync(box.file('a.ts'), 'A\n');
		git(box, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'more');
	});
	assert.deepEqual(box.entries(), []);

	const plain = setup();
	fs.writeFileSync(plain.file('a.ts'), 'a\n');
	shell(plain, () => fs.writeFileSync(plain.file('a.ts'), 'A\n'));
	assert.deepEqual(plain.entries(), []);
});

test("an edit another agent made while a command ran is not credited to the command's agent", () => {
	const box = setup();
	repo(box, { 'a.ts': 'a\n', 'b.ts': 'b\n' });
	shell(box, () => {
		edit(box, { agent: 'codex', name: 'a.ts', id: 'inner', content: 'A\n' });
		fs.writeFileSync(box.file('b.ts'), 'B\n');
	});
	const { 'a.ts': other, 'b.ts': own } = byName(box);
	assert.deepEqual(other.edits.map(({ agent }) => agent), ['codex']);
	assert.deepEqual(own.edits.map(({ agent }) => agent), ['claude']);
});

test('Grok running the Claude hook is credited to Grok', () => {
	const box = setup();
	edit(box, { content: 'x\n', extra: { GROK_HOOK_EVENT: 'pre_tool_use' } });
	assert.equal(box.entries()[0].edits[0].agent, 'grok');
});

test("Cursor's own agent running the Claude hook is ignored", () => {
	const box = setup();
	const payload = { cursor_version: '3.36.4', model: 'grok-4.7', tool_name: 'Write', tool_use_id: 'c', tool_input: { file_path: box.file('c.ts') } };
	box.run('claude', { ...payload, hook_event_name: 'preToolUse' });
	fs.writeFileSync(box.file('c.ts'), 'x\n');
	box.run('claude', { ...payload, hook_event_name: 'postToolUse' });
	assert.equal(box.entries().length, 0);

	edit(box, { name: 'c.ts', content: 'y\n' });
	assert.equal(box.entries()[0].edits[0].agent, 'claude');
});

test('Gemini event names work', () => {
	const box = setup();
	const payload = { session_id: 's', tool_input: { file_path: 'g.ts' } };
	box.run('gemini', { ...payload, hook_event_name: 'BeforeTool' });
	fs.writeFileSync(box.file('g.ts'), 'x\n');
	box.run('gemini', { ...payload, hook_event_name: 'AfterTool' });
	assert.equal(box.entries()[0].edits[0].agent, 'gemini');
});

test('Antigravity edits are recorded from its own kind of event', () => {
	const box = setup();
	const payload = { cwd: box.file('.'), conversationId: 'c', lastUserInput: 'add g', toolCall: { id: '1', name: 'write_file', args: { Path: box.file('g.ts'), Content: 'x\n' } } };
	box.run('antigravity', { ...payload, hookEventName: 'PreToolUse' });
	fs.writeFileSync(box.file('g.ts'), 'x\n');
	box.run('antigravity', { ...payload, hookEventName: 'PostToolUse' });
	assert.equal(box.entries()[0].edits[0].agent, 'antigravity');
});

test('overlapping edits credit each agent with its own lines', () => {
	const box = setup();
	fs.writeFileSync(box.file('a.ts'), 'a\nb\n');
	const payload = { tool_use_id: 'x', tool_input: { file_path: box.file('a.ts') } };
	box.run('claude', { ...payload, hook_event_name: 'PreToolUse' });
	box.run('codex', { ...payload, hook_event_name: 'PreToolUse' });
	fs.writeFileSync(box.file('a.ts'), 'A\nb\n');
	box.run('claude', { ...payload, hook_event_name: 'PostToolUse' });
	fs.writeFileSync(box.file('a.ts'), 'A\nB\n');
	box.run('codex', { ...payload, hook_event_name: 'PostToolUse' });
	assert.deepEqual(box.entries()[0].edits.map(({ agent, from, to }) => [agent, from, to]), [['claude', 'a\nb\n', 'A\nb\n'], ['codex', 'A\nb\n', 'A\nB\n']]);
});

test('parallel hooks never lose an edit', async () => {
	const box = setup();
	const names = Array.from({ length: 6 }, (_, index) => `agent${index}`);
	fs.writeFileSync(box.file('a.ts'), 'start\n');
	const payload = { cwd: box.work, tool_use_id: 'p', tool_input: { file_path: box.file('a.ts') } };
	for (const name of names) box.run(name, { ...payload, hook_event_name: 'PreToolUse' });
	fs.writeFileSync(box.file('a.ts'), 'end\n');
	await Promise.all(names.map((name) => new Promise((resolve) => {
		const child = spawn(process.execPath, [HOOK, name], { env: box.env });
		child.on('close', resolve);
		child.stdin.end(JSON.stringify({ ...payload, hook_event_name: 'PostToolUse' }));
	})));
	// Only the first to arrive finds a change that nobody has recorded yet.
	const [{ edits }] = box.entries();
	assert.deepEqual(edits.map(({ from, to }) => [from, to]), [['start\n', 'end\n']]);
});
