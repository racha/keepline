const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { createHash } = require('node:crypto');

const calls = { asked: [], warned: [], installed: [] };
let mode;
let answers;
const vscode = {
	Uri: { file: (fsPath) => ({ fsPath }), parse: (url) => url },
	env: { openExternal: async () => true },
	workspace: { getConfiguration: () => ({ get: () => mode }) },
	commands: { executeCommand: async (command, uri) => command.endsWith('installExtension') && calls.installed.push(fs.readFileSync(uri.fsPath, 'utf8')) },
	window: {
		showWarningMessage: async (text) => void calls.warned.push(text),
		showInformationMessage: async (text) => {
			calls.asked.push(text);
			return answers.shift();
		},
	},
};
const load = Module._load;
Module._load = (name, ...rest) => (name === 'vscode' ? vscode : load(name, ...rest));
const { createUpdater } = require('../update');

const setUp = ({ version = '1.10.0', digest, status = 200, updates = 'ask', replies = [] }) => {
	const name = `keepline-${version}.vsix`;
	const hash = `sha256:${createHash('sha256').update('package').digest('hex')}`;
	const url = `https://github.com/racha/keepline/releases/download/v${version}/${name}`;
	const release = { tag_name: `v${version}`, html_url: 'page', assets: [{ name: `keepline-store-${version}.vsix` }, { name, digest: digest || hash, browser_download_url: url }] };
	Object.values(calls).forEach((list) => list.splice(0));
	mode = updates;
	answers = replies;
	globalThis.fetch = async (address) => new Response(address === url ? 'package' : JSON.stringify(release), { status });

	const stored = new Map();
	const context = {
		subscriptions: [],
		extension: { packageJSON: { version: '1.9.0' } },
		globalStorageUri: { fsPath: fs.mkdtempSync(path.join(os.tmpdir(), 'keepline-update-')) },
		globalState: { get: (key, missing) => stored.get(key) || missing, update: async (key, value) => void stored.set(key, value) },
	};
	const { check } = createUpdater({ context, log: { info: () => {}, warn: () => {} } });
	context.subscriptions[0].dispose();

	return { check, stored, folder: context.globalStorageUri.fsPath };
};

test('Update downloads, checks and installs the full package', async () => {
	const { check, folder } = setUp({ replies: ['Update'] });
	await check();
	assert.deepEqual(calls.installed, ['package']);
	assert.match(calls.asked[1], /1\.10\.0 is installed/);
	assert.deepEqual(fs.readdirSync(folder), []);
});

test('nothing is installed without a yes, and a dismissed notice waits', async () => {
	const { check } = setUp({});
	await check();
	await check();
	assert.equal(calls.asked.length, 1);
	assert.deepEqual(calls.installed, []);
});

test('a skipped version is only offered again by hand', async () => {
	const { check, stored } = setUp({ replies: ['Skip This Version'] });
	await check();
	stored.delete('keepline.updateChecked');
	await check();
	assert.equal(calls.asked.length, 1);
	await check({ isManual: true });
	assert.equal(calls.asked.length, 2);
});

test('the setting can install without asking, or never check', async () => {
	await setUp({ updates: 'install' }).check();
	assert.deepEqual(calls.installed, ['package']);
	await setUp({ updates: 'off' }).check();
	assert.deepEqual([calls.asked, calls.installed], [[], []]);
});

test('a damaged download is refused', async () => {
	await setUp({ digest: 'sha256:0', updates: 'install' }).check();
	assert.deepEqual(calls.installed, []);
	assert.match(calls.warned[0], /damaged/);
});

test('an old or missing release stays quiet unless asked by hand', async () => {
	await setUp({ version: '1.8.0' }).check();
	const { check } = setUp({ status: 404 });
	await check();
	assert.deepEqual([calls.asked, calls.warned], [[], []]);
	await check({ isManual: true });
	assert.match(calls.warned[0], /404/);
});
