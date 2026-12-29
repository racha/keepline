#!/usr/bin/env node
// node install.js             packages the extension, installs it in VS Code and Cursor, and connects Claude Code and Codex
// node install.js --agents claude,codex,gemini
// node install.js --editors "VS Code"
// node install.js --hooks-only   leaves the editors alone
// node install.js --remove    takes all of it out again; reviews in ~/.keepline stay until you delete that folder
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ROOT } = require('./hook');
const { ID, HOME, AGENTS, read, save, setHooks, copyHook, editArgv } = require('./connect');
const { name, version, publisher, displayName, description, engines } = require('./package.json');

const FILES = ['package.json', 'extension.js', 'review.js', 'agents.js', 'ask.js', 'store.js', 'views.js', 'bar.js', 'update.js', 'sidebar.js', 'history.js', 'hook.js', 'connect.js', 'media/icon.svg', 'media/icon.png', 'media/icon.woff'];

const EDITORS = {
	'VS Code': { cli: '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code', argv: '.vscode/argv.json' },
	Cursor: { cli: '/Applications/Cursor.app/Contents/Resources/app/bin/cursor', argv: '.cursor/argv.json' },
};

const pack = () => {
	const build = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
	const target = path.join(__dirname, `${name}-${version}.vsix`);
	const inside = path.join(build, 'extension');
	fs.mkdirSync(path.join(inside, 'media'), { recursive: true });
	for (const file of FILES) fs.copyFileSync(path.join(__dirname, file), path.join(inside, file));
	fs.writeFileSync(path.join(build, '[Content_Types].xml'), '<?xml version="1.0" encoding="utf-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".svg" ContentType="image/svg+xml"/><Default Extension=".png" ContentType="image/png"/><Default Extension=".woff" ContentType="font/woff"/><Default Extension=".vsixmanifest" ContentType="text/xml"/></Types>\n');
	fs.writeFileSync(path.join(build, 'extension.vsixmanifest'), `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
<Metadata><Identity Language="en-US" Id="${name}" Version="${version}" Publisher="${publisher}"/><DisplayName>${displayName}</DisplayName><Description xml:space="preserve">${description}</Description><Categories>Other</Categories><Icon>extension/media/icon.png</Icon><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="${engines.vscode}"/></Properties></Metadata>
<Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/>
<Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/><Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/media/icon.png" Addressable="true"/></Assets>
</PackageManifest>\n`);
	fs.rmSync(target, { force: true });
	execFileSync('zip', ['-qr', target, '[Content_Types].xml', 'extension.vsixmanifest', 'extension'], { cwd: build });
	fs.rmSync(build, { recursive: true, force: true });

	return target;
};

const main = () => {
	const args = process.argv.slice(2);
	const isRemove = args.includes('--remove');
	const agents = args.includes('--agents') ? args[args.indexOf('--agents') + 1].split(',') : isRemove ? Object.keys(AGENTS) : ['claude', 'codex'];
	const unknown = agents.filter((agent) => !AGENTS[agent]);
	if (unknown.length) throw new Error(`Unknown agent: ${unknown.join(', ')}. Choose from ${Object.keys(AGENTS).join(', ')}.`);

	const wanted = args.includes('--editors') ? args[args.indexOf('--editors') + 1].split(',') : Object.keys(EDITORS);
	const strange = wanted.filter((editor) => !EDITORS[editor]);
	if (strange.length) throw new Error(`Unknown editor: ${strange.join(', ')}. Choose from ${Object.keys(EDITORS).join(', ')}.`);

	const editors = args.includes('--hooks-only') ? [] : Object.entries(EDITORS).filter(([editor, { cli }]) => wanted.includes(editor) && fs.existsSync(cli));
	const vsix = editors.length && !isRemove ? pack() : '';
	for (const [editor, { cli, argv }] of editors) {
		console.log(editor);
		try {
			execFileSync(cli, isRemove ? ['--uninstall-extension', ID] : ['--install-extension', vsix, '--force'], { stdio: 'pipe' });
			console.log(`  extension ${isRemove ? 'removed' : 'installed'}`);
		} catch (error) {
			console.log(`  extension not ${isRemove ? 'removed' : 'installed'}: ${String(error.stderr || error.message).trim().split('\n').pop()}`);
		}
		const file = path.join(HOME, argv);
		save(file, editArgv(read(file), isRemove));
	}

	if (!isRemove) copyHook();
	for (const agent of agents) {
		console.log(agent);
		setHooks(agent, isRemove);
	}
	console.log(isRemove ? `\nDone. Quit and reopen the editors. Delete ${ROOT} to drop saved reviews and backups.` : '\nDone. Quit and reopen the editors. In Codex, run /hooks and trust the new hooks.');
};

if (require.main === module) main();

module.exports = { FILES, editArgv };
