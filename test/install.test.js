const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { editArgv } = require('../install');

test('argv.json keeps its comments and other entries, and removal restores it', () => {
	const plain = '// comment\n{\n\t// "disable-gpu": true,\n\t"enable-crash-reporter": true\n}\n';
	const added = editArgv(plain, false);
	assert.ok(added.startsWith('// comment\n{\n\t// "disable-gpu": true,\n\t"enable-crash-reporter": true,\n\t"enable-proposed-api": ["racha.keepline"]\n}'));
	assert.equal(editArgv(added, false), added);
	assert.equal(editArgv(added, true), plain);
	const shared = '{\n\t"enable-proposed-api": ["other.one"]\n}\n';
	assert.ok(editArgv(shared, false).includes('["other.one", "racha.keepline"]'));
	assert.equal(editArgv(editArgv(shared, false), true), shared);
	assert.equal(editArgv('{\n}\n', false), '{\n\t"enable-proposed-api": ["racha.keepline"]\n}\n');
});

test('hooks written by an older version are brought up to date in place', () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'keepline-'));
	const env = { ...process.env, KEEPLINE_USER_HOME: home, KEEPLINE_HOME: path.join(home, 'store') };
	const ask = (code) => JSON.parse(execFileSync(process.execPath, ['-e', `const c=require('./connect');console.log(JSON.stringify(${code}))`], { env, cwd: path.join(__dirname, '..'), encoding: 'utf8' }).trim().split('\n').pop());
	const old = (matcher) => ({ matcher, hooks: [{ type: 'command', command: `node "${path.join(home, 'store/hook.js')}" codex`, timeout: 10 }] });
	const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'mine' }] };
	const file = path.join(home, '.codex/hooks.json');
	fs.mkdirSync(path.dirname(file));
	fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [mine, old('^apply_patch$')], PostToolUse: [old('^apply_patch$')] } }, null, 2));
	assert.deepEqual(ask("[c.isConnected('codex'), c.isCurrent('codex')]"), [true, false]);
	ask("(c.setHooks('codex', false), c.isCurrent('codex'))");
	const { PreToolUse } = JSON.parse(fs.readFileSync(file, 'utf8')).hooks;
	// The hook Codex already trusts keeps its place and its text.
	assert.deepEqual(PreToolUse.slice(0, 2), [mine, old('^apply_patch$')]);
	assert.equal(PreToolUse.length, 3);
});

test("Antigravity's hooks sit under their own name, next to others", () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'keepline-'));
	const env = { ...process.env, KEEPLINE_USER_HOME: home, KEEPLINE_HOME: path.join(home, 'store') };
	const run = (...args) => execFileSync(process.execPath, [path.join(__dirname, '..', 'install.js'), '--hooks-only', '--agents', 'antigravity', ...args], { env });
	const file = path.join(home, '.gemini/config/hooks.json');
	const original = `${JSON.stringify({ mine: { Stop: [{ command: 'mine' }] } }, null, 2)}\n`;
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, original);
	run();
	run();
	const { mine, keepline } = JSON.parse(fs.readFileSync(file, 'utf8'));
	assert.equal(mine.Stop.length, 1);
	assert.deepEqual(keepline.PostToolUse.map(({ matcher }) => matcher), ['^(edit_file|write_file)$', '^run_command$']);
	run('--remove');
	assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('hooks go last, install twice cleanly, and removal restores the file', () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'keepline-'));
	const env = { ...process.env, KEEPLINE_USER_HOME: home, KEEPLINE_HOME: path.join(home, 'store') };
	const run = (...args) => execFileSync(process.execPath, [path.join(__dirname, '..', 'install.js'), '--hooks-only', ...args], { env });
	const file = path.join(home, '.codex/hooks.json');
	const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'mine' }] };
	const original = `${JSON.stringify({ hooks: { PreToolUse: [mine], Stop: [mine] } }, null, 2)}\n`;
	fs.mkdirSync(path.dirname(file));
	fs.writeFileSync(file, original);
	run();
	run();
	const { hooks } = JSON.parse(fs.readFileSync(file, 'utf8'));
	assert.deepEqual(hooks.PreToolUse[0], mine);
	assert.deepEqual(hooks.PreToolUse.slice(1).map(({ matcher }) => matcher), ['^apply_patch$', '^(Bash|exec|shell|shell_command|local_shell|exec_command|unified_exec)$']);
	assert.equal(hooks.PostToolUse.length, 2);
	const claude = path.join(home, '.claude/settings.json');
	assert.deepEqual(JSON.parse(fs.readFileSync(claude, 'utf8')).hooks.PostToolUseFailure.map(({ matcher }) => matcher), ['Bash']);
	run('--remove');
	assert.equal(fs.readFileSync(claude, 'utf8'), '{}\n');
	assert.equal(fs.readFileSync(file, 'utf8'), original);
});
