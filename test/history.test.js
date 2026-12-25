const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// The modules read their folder from the environment when they load.
process.env.KEEPLINE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'keepline-history-'));
const { HISTORY, TEXTS } = require('../hook');
const history = require('../history');

const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'keepline-work-')));
const HOOK = path.join(__dirname, '..', 'hook.js');
let calls = 0;

const edit = (agent, name, content) => {
	const file = path.join(work, name);
	const payload = { cwd: work, tool_use_id: `call-${calls++}`, tool_input: { file_path: file } };
	const hook = (event) => spawnSync(process.execPath, [HOOK, agent], { input: JSON.stringify({ ...payload, hook_event_name: event }), env: process.env });
	hook('PreToolUse');
	content === null ? fs.rmSync(file) : fs.writeFileSync(file, content);
	hook('PostToolUse');
	return file;
};

const of = (file) => history.load().filter((event) => event.path === file);
const states = (file, isPending) => of(file).map((event) => history.getState(event, isPending));

test('making or undoing a change leaves lines edited since alone', () => {
	const base = 'a\nb\nc\nd\ne\n';
	const target = 'a\nB\nc\nd\nE\nf\n';
	assert.deepEqual(history.apply({ base, target, current: 'top\na\nb\nc\nd\ne\n' }), { done: [0, 1], total: 2, text: 'top\na\nB\nc\nd\nE\nf\n' });
	assert.deepEqual(history.apply({ base, target, current: 'a\nb2\nc\nd\ne\n' }), { done: [1], total: 2, text: 'a\nb2\nc\nd\nE\nf\n' });
	assert.deepEqual(history.apply({ base: target, target: base, current: 'a\nB\nc\nnew\nd\nE\nf\n', isReverse: true }), { done: [0, 1], total: 2, text: 'a\nb\nc\nnew\nd\ne\n' });
	assert.equal(history.apply({ base, target, current: 'x\ny\n' }).done.length, 0);
	assert.equal(history.apply({ base: 'a\r\nb\r\n', target: 'a\r\nB\r\n', current: 'a\r\nb\r\nc\r\n' }).text, 'a\r\nB\r\nc\r\n');
});

test('every change is logged with both versions, and decisions change its state', () => {
	const file = path.join(work, 'cart.ts');
	fs.writeFileSync(file, 'one\ntwo\nthree\nfour\nfive\n');
	edit('claude', 'cart.ts', 'one\nTWO\nthree\nfour\nFIVE\n');
	edit('codex', 'cart.ts', 'one\nTWO\nthree\nadded\nfour\nFIVE\n');

	const [first, second] = of(file);
	assert.deepEqual([first.agent, second.agent, first.existed, first.deleted], ['claude', 'codex', true, false]);
	assert.equal(history.getText(first.to), history.getText(second.from));
	assert.deepEqual([history.getCounts(first), history.getCounts(second)], [{ added: 2, removed: 2 }, { added: 1, removed: 0 }]);
	assert.deepEqual(states(file, true), ['pending', 'pending']);

	const marks = history.decide(file, 'kept', { added: ['TWO'], removed: ['two'] });
	assert.deepEqual(marks, [{ ref: first.id, parts: [0] }]);
	assert.deepEqual(states(file, true), ['pending', 'pending']);
	history.decide(file, 'undone', { added: ['FIVE'], removed: ['five'] });
	assert.deepEqual(states(file, true), ['partly kept', 'pending']);
	history.unmark(marks);
	assert.deepEqual(states(file, true), ['pending', 'pending']);
	history.decide(file, 'kept');
	assert.deepEqual(states(file, false), ['partly kept', 'kept']);
	assert.deepEqual(history.decide(file, 'undone'), []);

	fs.rmSync(path.join(process.env.KEEPLINE_HOME, 'baselines'), { recursive: true });
	edit('claude', 'cart.ts', 'one\nTWO\nthree\nadded\nfour\nsix\n');
	history.unmark([{ ref: second.id, parts: [0] }]);
	assert.deepEqual(states(file, true), ['partly kept', 'no decision', 'pending']);
	assert.deepEqual(history.decide(file, 'undone').map(({ ref }) => ref), [of(file)[2].id]);
});

test('a change can be undone and made again in a file that moved on', () => {
	const file = path.join(work, 'ship.ts');
	fs.writeFileSync(file, 'a\nb\nc\n');
	edit('claude', 'ship.ts', 'a\nB\nc\n');
	const [event] = of(file);
	const undone = history.replay(event, 'intro\na\nB\nc\n');
	assert.deepEqual(undone, { done: [0], total: 1, text: 'intro\na\nb\nc\n' });
	assert.equal(history.replay(event, undone.text, true).text, 'intro\na\nB\nc\n');
	assert.equal(history.replay(event, 'a\nmine\nc\n').done.length, 0);
});

test('new, deleted and non-text files are logged, and a change nobody decided says so', () => {
	const made = edit('claude', 'new.ts', 'hello\n');
	edit('claude', 'new.ts', null);
	assert.deepEqual(of(made).map(({ existed, deleted, from, to }) => [existed, deleted, from === null, to === null]), [[false, false, true, false], [true, true, false, true]]);
	assert.deepEqual(states(made, false), ['no decision', 'no decision']);

	const image = path.join(work, 'pic.png');
	fs.writeFileSync(image, Buffer.from([0, 1]));
	edit('codex', 'pic.png', Buffer.from([0, 2]));
	const [{ whole, from }] = of(image);
	assert.deepEqual([whole, from, states(image, true)], [true, undefined, ['pending']]);
	history.decide(image, 'undone', { added: ['x'], removed: [] });
	assert.deepEqual(states(image, true), ['pending']);
	history.decide(image, 'undone');
	assert.deepEqual(states(image, false), ['undone']);
});

test('history older than 5 days is removed, and a version still in use is not', () => {
	const old = path.join(HISTORY, '2020-01-01.jsonl');
	fs.writeFileSync(old, '{}\n');
	const [stale, fresh] = fs.readdirSync(TEXTS).map((name) => path.join(TEXTS, name));
	fs.utimesSync(stale, new Date(0), new Date(0));
	history.prune();
	assert.deepEqual([fs.existsSync(old), fs.existsSync(stale), fs.existsSync(fresh)], [false, false, true]);
});

test('a change past the limit is no longer listed, even before its file is removed', () => {
	const past = (days) => ({ id: `past-${days}`, at: Date.now() - days * 24 * 60 * 60 * 1000, agent: 'claude', path: path.join(work, 'past.txt'), from: null, to: null });
	fs.appendFileSync(path.join(HISTORY, `${new Date().toISOString().slice(0, 10)}.jsonl`), `${[past(5.1), past(4.9)].map((event) => JSON.stringify(event)).join('\n')}\n`);
	assert.deepEqual(history.load().filter(({ id }) => id.startsWith('past-')).map(({ id }) => id), ['past-4.9']);
});

test('changes are grouped by request, and by pauses where the request is unknown', () => {
	const noon = new Date(2026, 0, 5, 12).getTime();
	const at = (minute, more) => ({ id: `${minute}`, at: noon + minute * 60000, agent: 'claude', ...more });
	const events = [at(0), at(4), at(10), at(11, { agent: 'codex' }), at(12), at(20, { turn: 'a' }), at(21, { turn: 'b' }), at(40, { turn: 'a' }), at(41, { agent: 'you', restore: true }), at(42, { agent: 'you', restore: true }), at(24 * 60, { turn: 'a' })];
	const batches = history.getBatches(events).map((batch) => batch.events.map(({ id }) => id).join());
	assert.deepEqual(batches, ['1440', '42', '41', '40,20', '21', '12,10', '11', '4,0']);
});

test('the hook logs the request a change belongs to', () => {
	const file = path.join(work, 'request.txt');
	fs.writeFileSync(file, 'one\n');
	const hook = (event) => spawnSync(process.execPath, [HOOK, 'claude'], { input: JSON.stringify({ cwd: work, session_id: 's1', prompt_id: 'p1', tool_use_id: 'request', tool_input: { file_path: file }, hook_event_name: event }), env: process.env });
	hook('PreToolUse');
	fs.writeFileSync(file, 'two\n');
	hook('PostToolUse');
	const { session, turn } = history.load().find((event) => event.path === fs.realpathSync(file));
	assert.deepEqual([session, turn], ['s1', 'p1']);
});
