const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const vscode = require('vscode');

const { window, commands, workspace, Uri } = vscode;

const REPO = 'racha/keepline';
const LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;
const FILES = `https://github.com/${REPO}/releases/download/`;
const CHECKED = 'keepline.updateChecked';
const SKIPPED = 'keepline.updateSkipped';
const CHECK_EVERY = 12 * 60 * 60 * 1000;
const LOOK_EVERY = 60 * 60 * 1000;
const TIMEOUT = 60 * 1000;

const isNewer = (next, current) => next.localeCompare(current, 'en', { numeric: true }) > 0;

const download = async (url, accept) => {
	const response = await fetch(url, { headers: { accept, 'user-agent': 'keepline' }, signal: AbortSignal.timeout(TIMEOUT) });
	if (!response.ok) throw new Error(`GitHub answered with ${response.status}.`);

	return response;
};

const readLatest = async () => {
	const { tag_name: tag, html_url: page, assets } = await (await download(LATEST, 'application/vnd.github+json')).json();
	const [, version] = /^v(\d+\.\d+\.\d+)$/.exec(tag) || [];
	if (!version) throw new Error(`The latest release has an unexpected tag: ${tag}.`);

	const name = `keepline-${version}.vsix`;
	return { page, name, version, file: assets.find((asset) => asset.name === name) };
};

// Only the full version uses this. The stores update their own.
exports.createUpdater = ({ log, context }) => {
	const { globalState, globalStorageUri, extension } = context;
	const current = extension.packageJSON.version;
	let installed;
	let isBusy = false;

	const offerReload = async () => {
		const reload = 'Reload Window';
		const answer = await window.showInformationMessage(`Keepline ${installed} is installed. Reload the window to use it. That also restarts agents running inside the editor.`, reload);
		if (answer === reload) await commands.executeCommand('workbench.action.reloadWindow');
	};

	const install = async ({ name, file, version }) => {
		const { digest, browser_download_url: url } = file || {};
		if (!url?.startsWith(FILES) || !digest) throw new Error(`The release has no ${name} that can be checked.`);

		const data = Buffer.from(await (await download(url, 'application/octet-stream')).arrayBuffer());
		if (`sha256:${createHash('sha256').update(data).digest('hex')}` !== digest) throw new Error('The downloaded file is damaged.');

		await fs.mkdir(globalStorageUri.fsPath, { recursive: true });
		// Each window downloads its own copy, so one can't delete the file another is installing.
		const target = path.join(await fs.mkdtemp(path.join(globalStorageUri.fsPath, 'update-')), name);
		try {
			await fs.writeFile(target, data);
			await commands.executeCommand('workbench.extensions.installExtension', Uri.file(target));
		} finally {
			await fs.rm(path.dirname(target), { recursive: true, force: true });
		}
		installed = version;
		log.info(`Installed Keepline ${version}.`);
	};

	const offer = async (release) => {
		const { page, version } = release;
		const [update, news, skip] = ['Update', "What's New", 'Skip This Version'];
		const answer = await window.showInformationMessage(`Keepline ${version} is available. You have ${current}.`, update, news, skip);
		if (answer === skip) await globalState.update(SKIPPED, version);
		if (answer === news) {
			await vscode.env.openExternal(Uri.parse(page));
			return offer(release);
		}

		return answer === update;
	};

	const check = async ({ isManual = false } = {}) => {
		const mode = workspace.getConfiguration('keepline').get('updates');
		const isDue = Date.now() - globalState.get(CHECKED, 0) > CHECK_EVERY;
		// An earlier notice may still be waiting for an answer in the notification list.
		if (isBusy) return isManual && commands.executeCommand('notifications.showList');
		if (!isManual && (mode === 'off' || !isDue)) return;

		isBusy = true;
		let isInstalling = false;
		try {
			await globalState.update(CHECKED, Date.now());
			const release = await readLatest();
			const { version } = release;
			if (installed && !isNewer(version, installed)) return await offerReload();
			if (!isNewer(version, current)) return isManual && window.showInformationMessage(`Keepline ${current} is the latest version.`);
			if (!isManual && globalState.get(SKIPPED) === version) return;

			isInstalling = (mode === 'install' && !isManual) || (await offer(release));
			if (!isInstalling) return;

			await install(release);
			await offerReload();
		} catch (error) {
			log.warn(`Update: ${error.message}`);
			// Being offline is no reason to interrupt anyone.
			if (isManual || isInstalling) window.showWarningMessage(`Keepline could not update. ${error.message}`);
		} finally {
			isBusy = false;
		}
	};

	const timer = setInterval(check, LOOK_EVERY);
	context.subscriptions.push({ dispose: () => clearInterval(timer) });

	return { check };
};
