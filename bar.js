const vscode = require('vscode');
const { randomBytes } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { barHtml, probeHtml, LEAVE_TIME } = require('./views');

const VIEW = 'keepline.bar';
const HOME = 'workbench.view.extension.keepline';
const HOLDER = 'workbench.view.extension.keepline-bar';
const PLACE = 'keepline.spot';
const BOTTOM = 16;
const PROBE_TIME = 5000;
const RESTORE_TRIES = 5;
const RESTORE_WAIT = 300;
const MEMORY_WAIT = 300;
const CLOSED = 'workbench.action.closeSidebar';
const BUILT_IN = ['explorer', 'search', 'scm', 'debug', 'extensions', 'extension.test'].map((name) => `workbench.view.${name}`);

const { window, commands } = vscode;

const FRAME = 'iframe.webview[src*="extensionId=racha.keepline"]';
const PANEL = `${FRAME}[src*="purpose=webviewView"]`;

// No API floats a panel over the window. Decorations pass `textDecoration` through as CSS, so nested rules in it can lift our own panel out of the sidebar.
// If an editor update ever breaks this, the floating toolbar buttons come back, and the list in the sidebar is a view of its own.
const createStyle = (rules) => window.createTextEditorDecorationType({
	textDecoration: `none; ${rules.map(([selector, css]) => `${selector.replace(/^:root/, ':root:not(&)')} { ${css} }`).join(' ')}`,
});

// The editor anchors the panel to its place in the sidebar, and the browser hides anchored boxes while their anchor is hidden.
const LOOSE = 'position: fixed !important; position-anchor: auto !important; position-visibility: always !important;';
const CODE = '--keepline-code';
const SIDE = '--keepline-side';
const MEMORY = '.monaco-workbench > .monaco-aria-container';
// Without a visible code area, for example under a maximized terminal, the panel collapses to nothing.
const GROUP = ':root .part.editor:not(.embedded-aux-bar-editor):not(.part.auxiliarybar *) .editor-group-container.active';
const OVER_CODE = `inset: anchor(${CODE} top, 0px) anchor(${CODE} right, 0px) anchor(${CODE} bottom, 100%) anchor(${CODE} left, 0px) !important;`;

const getClip = (rect, isPinned) => {
	if (!rect) return 'none';

	const { left, top, width, height } = rect;
	if (isPinned) return `inset(calc(100% - ${BOTTOM + height}px) calc(50% - ${width / 2}px) ${BOTTOM}px round 8px)`;

	return `inset(${top}px calc(100% - ${left + width}px) calc(100% - ${top + height}px) ${left}px round 8px)`;
};

// Pinned, the page covers the active code area, so the browser moves it along with the terminal and the sidebars. Once dragged, it covers the window.
const getFloatRules = (rect, isPinned) => {
	const area = isPinned ? OVER_CODE : 'inset: 0 !important;';
	const clip = getClip(rect, isPinned);

	return [
		// Cursor builds its agent chat as a second editor area inside the right-hand bar, and the last match would win.
		[`${GROUP} > .editor-container`, `anchor-name: ${CODE};`],
		// With no file open the code area is not drawn, so the empty group stands in for it.
		[`${GROUP}.empty`, `anchor-name: ${CODE};`],
		[`:root div:has(> div > ${PANEL})`, `${LOOSE} ${area} width: auto !important; height: auto !important; clip-path: none !important; z-index: 36 !important;`],
		[`:root div:has(> ${PANEL})`, `${LOOSE} ${area} width: auto !important; height: auto !important; visibility: visible !important; clip-path: ${clip} !important;`],
	];
};

// An inset is only as wide as the longest line, and can't tell where the code area ends. Past the right edge of the editor, it can measure that.
// The bar's own view container only exists to load the page, so its icon has nothing to show.
const hideHolder = () => createStyle([[':root .composite-bar .action-item:has([aria-label^="Keepline Bar"])', 'display: none !important;']]);

exports.widenInsets = () => createStyle([[`:root .view-zones > :not([style*="height: 0px"]) > ${FRAME}`, 'width: calc(100% + 1000px) !important;']]);

// The part of the page past its lines lies over the code, so all of it but the answer is cut away and clicks reach the code.
exports.giveRoom = ({ id, isAbove, ...sizes }) => {
	const { px, left, right } = Object.fromEntries(Object.entries(sizes).map(([key, value]) => [key, Number(value) || 0]));
	if (!px || !/^[\w-]+$/.test(id)) return undefined;

	const frame = `${FRAME}[src*="id=${id}"]`;
	const edge = `calc(100% - ${px}px)`;
	const shape = isAbove
		? `0 ${px}px, ${left}px ${px}px, ${left}px 0, ${right}px 0, ${right}px ${px}px, 100% ${px}px, 100% 100%, 0 100%`
		: `0 0, 100% 0, 100% ${edge}, ${right}px ${edge}, ${right}px 100%, ${left}px 100%, ${left}px ${edge}, 0 ${edge}`;
	return createStyle([
		[`:root .view-zones > div:has(> ${frame})`, 'z-index: 20 !important;'],
		[`:root .view-zones > div > ${frame}`, `position: relative !important; top: ${isAbove ? -px : 0}px !important; height: calc(100% + ${px}px) !important; clip-path: polygon(${shape}) !important;`],
	]);
};

const getOpenRule = (name) => (name === CLOSED ? ':has(.monaco-workbench.nosidebar)' : `:has(.monaco-workbench:not(.nosidebar) .part.sidebar [id="${name}"])`);

const getSideBars = () => {
	const added = vscode.extensions.all.flatMap(({ packageJSON }) => packageJSON.contributes?.viewsContainers?.activitybar || []);
	return [CLOSED, ...BUILT_IN, ...added.map(({ id }) => `workbench.view.extension.${id}`).filter((id) => id !== HOLDER)];
};

// Nothing reports which sidebar is open. A hidden zero-height inset gets a width that depends on it, and reports that width back.
const findSideBar = async (editor) => {
	const names = getSideBars();
	const target = `[style*="height: 0px"] > ${FRAME}`;
	const style = createStyle(names.map((name, index) => [`:root${getOpenRule(name)} ${target}`, `width: ${1000 + index}px !important; height: 10px !important;`]));
	let inset;
	let timer;
	try {
		return await new Promise((resolve) => {
			timer = setTimeout(resolve, PROBE_TIME);
			inset = window.createWebviewTextEditorInset(editor, editor.visibleRanges[0]?.start.line || 0, 0, { enableScripts: true });
			inset.webview.onDidReceiveMessage(({ width }) => names[width - 1000] && resolve(names[width - 1000]));
			inset.webview.html = probeHtml({ nonce: randomBytes(16).toString('hex') });
		});
	} finally {
		clearTimeout(timer);
		inset?.dispose();
		style.dispose();
	}
};

// With no file open there is no editor to measure in. An off-screen element takes a width per sidebar, and a transition that never starts
// keeps that width after the bar's panel has taken the sidebar's place. The bar's own page then reads it as its width.
const rememberSideBar = (names) => createStyle([
	[`:root ${MEMORY}`, `anchor-name: ${SIDE}; width: 1px; transition: width 0s 99999s !important;`],
	...names.map((name, index) => [`:root${getOpenRule(name)} ${MEMORY}`, `width: ${1000 + index}px !important; transition: width 0s !important;`]),
	[`:root div:has(> ${PANEL})`, `position: fixed !important; width: anchor-size(${SIDE} width, 0px) !important;`],
]);

exports.createBar = ({ log, context, onAction, onChange }) => {
	const { globalState } = context;
	let state = { files: [] };
	let isMounting = false;
	let isTried = false;
	let isReady = false;
	let resolved;
	let reported;
	let memory;
	let style;
	let view;
	let rect;
	let leaving;
	let place = globalState.get(PLACE);

	const isFloating = () => !!view && isReady;

	const restyle = (area = rect) => {
		const next = isFloating() && state.files.length && area !== undefined ? createStyle(getFloatRules(area, !place && area !== null)) : undefined;
		style?.dispose();
		style = next;
	};

	const post = () => isReady && view?.webview.postMessage({ ...state, isFloating: isFloating() });

	const receive = ({ ready, width, area, spot, dragging, action, file }) => {
		if (ready) {
			reported?.(width);
			memory?.dispose();
			isReady = true;
			post();
			// The page can only measure itself at full window size, so it is first shown with everything clipped away.
			rect = { left: 0, top: 0, width: 0, height: 0 };
			restyle();
			return onChange();
		}
		if (dragging) return restyle(null);
		if (area) {
			if (spot !== undefined) globalState.update(PLACE, (place = spot || undefined));
			rect = Object.fromEntries(['left', 'top', 'width', 'height'].map((key) => [key, Number(area[key]) || 0]));
			return restyle();
		}
		if (action) onAction(action, file);
	};

	const provider = {
		resolveWebviewView: (opened) => {
			const { webview } = opened;
			view = opened;
			isReady = false;
			webview.options = { enableScripts: true };
			webview.onDidReceiveMessage(receive);
			webview.html = barHtml({ nonce: randomBytes(16).toString('hex'), place, bottom: BOTTOM });
			// Its place in the sidebar is empty, so whoever opens it gets the list.
			opened.onDidChangeVisibility(() => opened.visible && !isMounting && commands.executeCommand(HOME));
			opened.onDidDispose(() => {
				view = undefined;
				isReady = false;
				restyle();
				onChange();
			});
			resolved?.();
		},
	};

	// The panel has to be opened once per window before it can float. This runs with the first editor or the first pending file, before anyone is typing.
	const mount = async (editor) => {
		if (view || isMounting || isTried) return;

		isMounting = true;
		try {
			const names = getSideBars();
			if (!editor) memory = rememberSideBar(names);
			const known = editor ? await findSideBar(editor) : await wait(MEMORY_WAIT);
			if (view) return;
			isTried = true;
			if (editor && !known) return log.warn('The floating bar is not available here. The changed files are in the Keepline sidebar.');

			const opened = new Promise((resolve) => (resolved = resolve));
			const measured = new Promise((resolve) => (reported = resolve));
			await commands.executeCommand(`${VIEW}.focus`, { preserveFocus: true });
			await opened;
			// If the width never arrives, the Keepline list is the least surprising thing to leave open.
			const sideBar = known || names[(await Promise.race([measured, wait(PROBE_TIME)])) - 1000] || HOME;
			// While the editor is still starting, the switch back can get lost.
			for (let tries = 0; tries < RESTORE_TRIES; tries++) {
				await commands.executeCommand(sideBar);
				await wait(RESTORE_WAIT);
				if (!view?.visible) break;
			}
			if (sideBar !== CLOSED) await commands.executeCommand('workbench.action.focusActiveEditorGroup');
		} catch (error) {
			log.warn(`The floating bar could not open. ${error.message}`);
		} finally {
			memory?.dispose();
			isMounting = false;
		}
	};

	context.subscriptions.push(
		hideHolder(),
		window.registerWebviewViewProvider(VIEW, provider, { webviewOptions: { retainContextWhenHidden: true } }),
		{
			dispose: () => {
				clearTimeout(leaving);
				style?.dispose();
			},
		}
	);

	return {
		mount,
		isShown: () => !!view && isReady,
		update: (next) => {
			if (JSON.stringify(next) === JSON.stringify(state)) return;

			const hadFiles = state.files.length > 0;
			state = next;
			post();
			clearTimeout(leaving);
			if (hadFiles === next.files.length > 0) return;
			// The page fades out first.
			if (hadFiles) leaving = setTimeout(restyle, LEAVE_TIME + 40);
			else restyle();
		},
	};
};
