const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ask } = require('../ask');
const { answerHtml } = require('../views');

// Stands in for an agent: it notes how it was called and answers with what the test wrote to `answer`.
const makeAgent = (answer) => {
	const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'keepline-ask-'));
	const program = path.join(cwd, 'agent.js');
	fs.writeFileSync(program, `#!${process.execPath}\nconst fs = require('fs');\nconst args = process.argv.slice(2);\nconst input = args.includes('list') ? '' : fs.readFileSync(0, 'utf8');\nfs.appendFileSync(${JSON.stringify(path.join(cwd, 'calls'))}, JSON.stringify({ args, input, session: process.env.KEEPLINE_SESSION }) + '\\n');\n(${answer})(args);\n`, { mode: 0o755 });
	const getCalls = () => fs.readFileSync(path.join(cwd, 'calls'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
	return { cwd, program, getCalls };
};

const change = { name: 'src/cart.ts', line: 2, removed: ['old line'], added: ['new line'], text: 'use a loop', lines: ['first', 'new line', 'last'] };

test('Claude continues a copy of the session, without a way to run commands', async () => {
	const { cwd, program, getCalls } = makeAgent(`() => console.log(JSON.stringify({ type: 'result', is_error: false, result: 'Done' }))`);
	assert.equal(await ask({ ...change, cwd, program, agent: 'claude', session: 'abc' }), 'Done');

	const [{ args, input, session }] = getCalls();
	assert.equal(session, 'abc');
	assert.deepEqual(args.slice(-3), ['--resume', 'abc', '--fork-session']);
	assert.equal(args[args.indexOf('--tools') + 1], 'Read,Edit,Write,Grep,Glob');
	for (const part of ['src/cart.ts, lines 2 to 2', 'old line', 'new line', 'use a loop']) assert.ok(input.includes(part), part);
	assert.ok(!input.includes('last'));
});

test('A session that is gone is replaced by a new one', async () => {
	const { cwd, program, getCalls } = makeAgent(`(args) => { if (args.includes('--resume')) { console.error('No conversation found with session ID: abc'); process.exit(1); } console.log(JSON.stringify({ type: 'result', result: 'Done' })); }`);
	assert.equal(await ask({ ...change, cwd, program, agent: 'claude', session: 'abc' }), 'Done');
	assert.deepEqual(getCalls().map(({ session }) => session), ['abc', undefined]);

	const picky = makeAgent(`(args) => { if (args.includes('--resume')) { console.error('Error: --resume requires a valid session ID or session title'); process.exit(1); } console.log(JSON.stringify({ type: 'result', result: 'Done' })); }`);
	assert.equal(await ask({ ...change, ...picky, agent: 'claude', session: 's' }), 'Done');
});

test('Codex gets the code in the request and has its MCP servers switched off', async () => {
	const { cwd, program, getCalls } = makeAgent(`(args) => console.log(args.includes('list') ? '[{"name":"one","enabled":true},{"name":"two","enabled":false}]' : '{"type":"item.completed","item":{"type":"agent_message","text":"Done"}}')`);
	assert.equal(await ask({ ...change, cwd, program, agent: 'codex', session: 'abc' }), 'Done');

	const { args, input } = getCalls().at(-1);
	assert.ok(args.includes('mcp_servers.one.enabled=false') && !args.includes('mcp_servers.two.enabled=false'));
	assert.ok(args.includes('features.shell_tool=false'));
	assert.deepEqual(args.slice(-4), ['fork', '--ephemeral', 'abc', '-']);
	assert.ok(input.includes('lines 1 to 3 of the 3 in the file:\nfirst\nnew line\nlast'));
});

test('Antigravity gets the request as a message, with commands denied', async () => {
	const { cwd, program, getCalls } = makeAgent(`() => console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Renamed it in [cart.ts](file:///a/cart.ts#L1).' } }))`);
	assert.equal(await ask({ ...change, cwd, program, agent: 'antigravity', session: 'abc' }), 'Renamed it in cart.ts.');

	const [{ args, input }] = getCalls();
	assert.ok(JSON.parse(args[args.indexOf('--settings') + 1]).permissions.deny.includes('command(*)'));
	assert.ok(args.includes('--no-server') && !args.includes('abc'));
	assert.ok(JSON.parse(input).message.content.includes('use a loop'));

	const failing = makeAgent(`() => console.log(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'authentication required' } }))`);
	await assert.rejects(ask({ ...change, ...failing, agent: 'antigravity' }), /authentication required/);
});

test('An answer is shown with its code, and never as markup of its own', () => {
	assert.equal(answerHtml('It reads `a<b>` **once**.\n```ts\nlet a = `x`;\n```\nDone'), 'It reads <code>a&#60;b&#62;</code> <strong>once</strong>.<pre>let a = `x`;</pre>Done');
});

test('Failures are told in words', async () => {
	const failing = makeAgent(`() => { console.log(JSON.stringify({ type: 'result', is_error: true, result: 'Please run /login' })); process.exit(1); }`);
	await assert.rejects(ask({ ...change, ...failing, agent: 'claude' }), /Please run \/login/);
	await assert.rejects(ask({ ...change, cwd: failing.cwd, program: path.join(failing.cwd, 'missing'), agent: 'claude' }), /command was not found/);

	// The edit comes from a program the agent started, which has to stop as well.
	const slow = makeAgent(`() => { require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => require("fs").writeFileSync("edited", ""), 1200)'], { stdio: 'ignore' }); setTimeout(() => {}, 60000); }`);
	const stop = new AbortController();
	setTimeout(() => stop.abort(), 700);
	await assert.rejects(ask({ ...change, ...slow, agent: 'claude', signal: stop.signal }), { name: 'AbortError' });
	await new Promise((resolve) => setTimeout(resolve, 1500));
	assert.ok(!fs.existsSync(path.join(slow.cwd, 'edited')));
});
