// node build.js   writes both packages to dist/
// keepline-<version>.vsix        the full version for GitHub, with VS Code's preview APIs
// keepline-store-<version>.vsix  the same code without them, for the Marketplace and Open VSX
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { FILES } = require('./install');
const manifest = require('./package.json');

const DOCS = ['README.md', 'CHANGELOG.md', 'LICENSE'];
const { enabledApiProposals, scripts, contributes, ...common } = manifest;
const { configuration, ...shared } = contributes;
const { 'editor/content': floating, ...menus } = contributes.menus;
// The stores update extensions themselves.
const commands = contributes.commands.filter(({ command }) => command !== 'keepline.checkUpdates');
const { name, version } = manifest;

const builds = {
	[`${name}-${version}.vsix`]: { ...common, contributes, enabledApiProposals },
	[`${name}-store-${version}.vsix`]: { ...common, contributes: { ...shared, menus, commands } },
};

const dist = path.join(__dirname, 'dist');
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist);

for (const [target, packageJson] of Object.entries(builds)) {
	const stage = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
	for (const file of [...FILES, ...DOCS]) fs.cpSync(path.join(__dirname, file), path.join(stage, file));
	fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(packageJson, null, '\t'));
	execFileSync('npx', ['--yes', '@vscode/vsce@4', 'package', '--no-dependencies', '--out', path.join(dist, target)], { cwd: stage, stdio: 'inherit' });
	fs.rmSync(stage, { recursive: true, force: true });
}
