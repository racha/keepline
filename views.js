const MOD = process.platform === 'darwin' ? '⌘' : 'Ctrl+';

const escapeHtml = (text) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

const chevron = (path) => `<svg viewBox="0 0 10 10" aria-hidden="true"><path d="${path}"/></svg>`;

const logo = ({ name, mark, logo: color }) => `<svg class="logo" viewBox="0 0 24 24" role="img" aria-label="Changed by ${name}" fill="${color}"><title>Changed by ${name}</title><path d="${mark}"/></svg>`;

const BAR_STYLE = `
.row { position: absolute; right: 0; bottom: 0; left: 0; }
.bar { position: absolute; top: 50%; right: 0; display: flex; align-items: center; gap: 2px; box-sizing: border-box; height: min(28px, 100%); padding: 2px; transform: translateY(-50%); border: 1px solid color-mix(in srgb, var(--vscode-editor-foreground, #cccccc) 16%, transparent); border-radius: 8px; background: var(--vscode-editorWidget-background, #2b2b2b); box-shadow: 0 2px 6px rgba(0, 0, 0, 0.2); color: var(--vscode-editor-foreground, #cccccc); font: 12px/1 var(--vscode-font-family); white-space: nowrap; }
.agents { display: flex; align-items: center; gap: 5px; padding: 0 7px; }
.logo { width: 14px; height: 14px; }
.counter { display: flex; align-items: center; height: 100%; padding: 0 4px; border: solid color-mix(in srgb, currentColor 14%, transparent); border-width: 0 1px; font-variant-numeric: tabular-nums; }
.counter span { padding: 0 2px; opacity: 0.75; }
button { display: flex; align-items: center; gap: 6px; height: 100%; margin: 0; padding: 0 8px; border: 0; border-radius: 5px; background: none; color: inherit; font: inherit; cursor: pointer; transition: background 140ms, opacity 140ms; }
button:hover { background: color-mix(in srgb, var(--vscode-editor-foreground, #cccccc) 12%, transparent); }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder, #0077d4); outline-offset: 1px; }
.step { padding: 0 5px; }
.step svg, .toggle svg { width: 10px; height: 10px; fill: none; stroke: currentColor; stroke-width: 1.25; opacity: 0.75; }
button:disabled { opacity: 0.35; cursor: default; }
.undo { margin-left: 2px; }
.keep, .keep:hover { background: var(--fill); color: #ffffff; font-weight: 600; }
.keep:hover { background: color-mix(in srgb, var(--fill) 88%, #000000); }
kbd { padding: 0; border: 0; background: none; box-shadow: none; color: inherit; font: inherit; font-weight: 400; opacity: 0.7; }
.compact kbd { display: none; }
`;

// The editor ignores the wheel over an inset, so it is forwarded as lines, at the editor's own speed of 50px per notch of 120.
// The row reaches past the editor, so the part on screen is as wide as the code, the minimap and the scrollbar together.
// No API reports the minimap's width, so it is worked out with VS Code's own formula, from `_computeMinimapLayout`.
// ponytail: assumes the minimap size "proportional". With "fill" or "fit" in a long file the bar can be some pixels off.
const getScript = ({ rows, ratio, minimap, scrollbar }) => `
const vscode = acquireVsCodeApi();
let pending = 0;
addEventListener('wheel', (event) => {
	if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;

	event.preventDefault();
	if (!pending) requestAnimationFrame(() => {
		vscode.postMessage({ scroll: pending / (innerHeight / ${rows}) });
		pending = 0;
	});
	pending -= (event.wheelDeltaY / 120) * 50;
}, { passive: false });

const bar = document.querySelector('.bar');
addEventListener('message', ({ data: { label, isActive } }) => {
	document.body.className = isActive ? 'active' : 'idle';
	if (bar) bar.querySelector('.label').textContent = label;
});
if (bar) {
	bar.addEventListener('click', ({ target }) => {
		const button = target.closest('button');
		if (button) vscode.postMessage({ action: button.dataset.action });
	});
	const minimap = ${JSON.stringify(minimap || null)};
	const getMinimapWidth = (width) => {
		if (!minimap) return 0;

		const { scale, maxColumn } = minimap;
		const size = (devicePixelRatio >= 2 ? Math.round(scale * 2) : scale) / devicePixelRatio;
		const context = document.createElement('canvas').getContext('2d');
		context.font = innerHeight / ${rows * ratio} + 'px ' + getComputedStyle(document.documentElement).getPropertyValue('--vscode-editor-font-family');
		const letter = context.measureText('n').width;
		return Math.min(Math.floor(maxColumn * size), Math.max(0, Math.floor(((width - ${scrollbar} - 2) * size) / (letter + size))) + 8);
	};
	const observer = new IntersectionObserver((entries) => {
		const { isIntersecting, intersectionRect } = entries.at(-1);
		if (!isIntersecting) return;

		const { left, width } = intersectionRect;
		const visible = width - getMinimapWidth(width) - ${scrollbar};
		bar.style.right = innerWidth - left - visible + 5 + 'px';
		bar.classList.toggle('compact', visible < 320);
	});
	const watch = () => { observer.disconnect(); observer.observe(document.documentElement); };
	// Scrolling sideways moves the visible part without changing its size, which reports nothing. Strips of 100px report every 2px of it.
	const track = new IntersectionObserver(watch, { threshold: Array.from({ length: 51 }, (_, step) => step / 50) });
	let strips = [];
	const layStrips = () => {
		track.disconnect();
		for (const strip of strips) strip.remove();
		strips = Array.from({ length: Math.ceil(innerWidth / 100) }, (_, index) => {
			const strip = document.createElement('i');
			strip.style.cssText = 'position: absolute; top: 0; left: ' + index * 100 + 'px; width: 100px; height: 1px; pointer-events: none;';
			document.body.append(strip);
			track.observe(strip);
			return strip;
		});
		watch();
	};
	addEventListener('resize', layStrips);
	layStrips();
}
vscode.postMessage({ ready: true });
`;

// The active change is the one the shortcuts act on.
const ACTIVE_STYLE = `
.active .bar { border-color: var(--accent); }
.bar { animation: appear 160ms ease-out; transition: opacity 180ms, border-color 180ms; }
.idle .bar { opacity: 0.75; }
@keyframes appear { from { opacity: 0; } }
.idle .bar:hover, .idle .bar:has(:focus-visible) { opacity: 1; }
`;

const page = ({ nonce, rows, ratio, minimap, scrollbar, agents, style, body }) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; }
${style}${ACTIVE_STYLE}body { --accent: ${agents.at(-1).logo}; color: var(--vscode-editor-foreground, #cccccc); }
</style>
</head>
<body>
${body}
<script nonce="${nonce}">${getScript({ rows, ratio, minimap, scrollbar })}</script>
</body>
</html>`;

// Editor zoom changes the row height but not the font-size variable, so the text is sized from the row.
const getRemovedStyle = ({ rows, ratio, tabSize, features }) => `
pre { box-sizing: border-box; margin: 0; overflow-x: auto; scrollbar-width: none; background: var(--vscode-diffEditor-removedLineBackground, rgba(255, 0, 0, 0.2)); color: var(--vscode-editor-foreground, #cccccc); font-family: var(--vscode-editor-font-family), Menlo, Monaco, 'Courier New', monospace; font-weight: var(--vscode-editor-font-weight); font-size: calc(100vh / ${rows * ratio}); line-height: calc(100vh / ${rows}); font-feature-settings: ${features.replace(/[<>{};]/g, '')}; tab-size: ${Number(tabSize) || 4}; }
`;

const getRemoved = (lines) => `<pre>${lines.map((line) => escapeHtml(line) || ' ').join('\n')}</pre>`;

const getControls = ({ label, agents }) => `<div class="bar">
	<div class="agents">${agents.map(logo).join('')}</div>

	<div class="counter">
		<button class="step" data-action="previous" aria-label="Previous change">${chevron('M2 6.5 5 3.5 8 6.5')}</button>
		<span class="label">${label}</span>
		<button class="step" data-action="next" aria-label="Next change">${chevron('M2 3.5 5 6.5 8 3.5')}</button>
	</div>

	<button class="undo" data-action="undo">Undo <kbd>${MOD}N</kbd></button>

	<button class="keep" data-action="keep">Keep <kbd>${MOD}Y</kbd></button>
</div>`;

exports.removedHtml = ({ lines, ...options }) => page({ ...options, style: getRemovedStyle(options), body: getRemoved(lines) });

// `lines` is only passed for a pure deletion, which has no changed line to sit between the old text and the bar.
exports.controlsHtml = ({ lines = [], ...options }) => {
	const { rows, agents } = options;
	const share = ((rows - lines.length) / rows) * 100;

	return page({
		...options,
		body: `${lines.length ? getRemoved(lines) : ''}<div class="row">${getControls(options)}</div>`,
		style: `${BAR_STYLE}${getRemovedStyle(options)}
.row { height: ${share}%; background: var(${lines.length ? '--vscode-diffEditor-removedLineBackground, rgba(255, 0, 0, 0.2)' : '--vscode-diffEditor-insertedLineBackground, #3b432b'}); }
.keep { --fill: ${agents.at(-1).fill}; }`,
	});
};

exports.probeHtml = ({ nonce }) => `<!DOCTYPE html>
<html lang="en">
<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}';"></head>
<body><script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const send = () => vscode.postMessage({ width: innerWidth });
addEventListener('resize', send);
send();
</script></body>
</html>`;

const PANEL_STYLE = `
html, body { margin: 0; padding: 0; }
body.floating { height: 100vh; overflow: hidden; }
.panel { display: flex; flex-direction: column; box-sizing: border-box; color: var(--vscode-editor-foreground, #cccccc); font: 12px/1 var(--vscode-font-family), system-ui, sans-serif; }
.floating .panel { position: absolute; width: max-content; max-width: 100vw; border: 1px solid color-mix(in srgb, var(--vscode-editor-foreground, #cccccc) 18%, transparent); border-radius: 8px; background: var(--vscode-editorWidget-background, #252526); }
.floating .panel.up { flex-direction: column-reverse; }
.floating .panel.pinned { left: 50%; bottom: var(--bottom); transform: translateX(-50%); }
.panel .bar { position: relative; top: auto; right: auto; height: 34px; padding: 3px; transform: none; border: 0; background: none; box-shadow: none; }
.floating .bar { cursor: grab; touch-action: none; }
.floating.dragging .bar { cursor: grabbing; }
.panel { user-select: none; }
.panel button { white-space: nowrap; }
.panel .counter { padding: 0 8px; white-space: nowrap; }
.panel .files { padding: 0 2px; }
.panel .changes { border-right: 0; }
.floating .changes { justify-content: center; min-width: 64px; }
.floating .total { display: inline-block; min-width: 78px; text-align: center; }
.floating .agents { justify-content: center; min-width: calc(var(--agents, 1) * 19px - 5px); }
.floating .keep { justify-content: center; }
.floating .review { min-width: 164px; }
.floating .bar > * { flex: none; }
.floating .bar > .ghost { position: absolute; top: 3px; height: 28px; margin: 0; pointer-events: none; }
.floating .changes span { display: inline-block; }
.changes span { padding: 0; opacity: 1; }
.grip { width: 8px; height: 14px; margin-left: 5px; opacity: 0.4; background: radial-gradient(circle, currentColor 1px, transparent 1.2px) 0 0 / 4px 4.6px; }
.keep { --fill: var(--vscode-button-background, #0077d4); }
[hidden] { display: none !important; }
.vscode-reduce-motion * { transition: none !important; animation: none !important; }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
.floating.dragging .panel { box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35); }
.fold { display: flex; flex-direction: column; flex: none; width: 0; min-width: 100%; overflow: hidden; }
.up .fold { flex-direction: column-reverse; }
.fold > * { flex: none; }
.toggle svg { transition: rotate 220ms cubic-bezier(0.2, 0, 0, 1); }
.toggle[aria-expanded="true"] svg, .up .toggle svg { rotate: 180deg; }
.up .toggle[aria-expanded="true"] svg { rotate: 0deg; }
.list { position: relative; }
.list li { position: relative; }
.list .marker { position: absolute; top: 4px; right: 4px; left: 4px; height: 24px; border-radius: 5px; background: color-mix(in srgb, var(--vscode-editor-foreground, #cccccc) 9%, transparent); }
.list { max-height: min(320px, 60vh); margin: 0; padding: 4px; overflow-y: auto; list-style: none; border: 0 solid color-mix(in srgb, currentColor 14%, transparent); border-top-width: 1px; }
.up .list { border-width: 0 0 1px; }
.list button { width: 100%; height: 24px; padding: 0 8px; }
.kind { flex: none; width: 24px; overflow: hidden; color: var(--vscode-descriptionForeground, #9d9d9d); font-size: 9px; font-weight: 600; text-align: left; text-transform: uppercase; }
.name { overflow: hidden; text-overflow: ellipsis; line-height: 18px; }
.gone .name { text-decoration: line-through; opacity: 0.7; }
.plus { color: var(--vscode-gitDecoration-addedResourceForeground, #81b88b); }
.minus { color: var(--vscode-gitDecoration-deletedResourceForeground, #c74e39); }
.plus, .minus { font-size: 11px; font-variant-numeric: tabular-nums; }
.list .logo { flex: none; width: 12px; height: 12px; }
.list .logo:first-of-type { margin-left: auto; }
.all { display: flex; align-items: center; gap: 4px; height: 34px; box-sizing: border-box; padding: 3px 3px 3px 12px; border: 0 solid color-mix(in srgb, currentColor 14%, transparent); border-top-width: 1px; }
.up .all { border-width: 0 0 1px; }
.all span { margin-right: auto; opacity: 0.75; }
.all button { height: 26px; }
.all .every { font-weight: 600; background: color-mix(in srgb, var(--vscode-editor-foreground, #cccccc) 12%, transparent); }
.all .every:hover { background: color-mix(in srgb, var(--vscode-editor-foreground, #cccccc) 20%, transparent); }
.kind[data-kind^="ts"] { color: #519aba; }
.kind[data-kind^="js"] { color: #cbcb41; }
.kind[data-kind*="css"], .kind[data-kind="html"] { color: #e37933; }
.kind[data-kind="json"], .kind[data-kind="py"] { color: #8dc149; }

@media (max-width: 470px) {
	.floating :is(.agents, .changes) { display: none; }
}
@media (max-width: 340px) {
	.floating .files { display: none; }
}
`;

// While floating, the page is as large as the window and the extension clips it down to the panel, so dragging needs no resizing.
const LEAVE_TIME = 160;
exports.LEAVE_TIME = LEAVE_TIME;

const getPanelScript = (place, bottom) => `
const vscode = acquireVsCodeApi();
const get = (selector) => document.querySelector(selector);
const [panel, bar, fold, list, marker, toggle] = ['.panel', '.bar', '.fold', '.list', '.marker', '.toggle'].map(get);
const MORPH_TIME = 220;
const make = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text });
const plural = (count, word) => count + ' ' + word + (count === 1 ? '' : 's');
// No place means pinned to the bottom center of the code.
let place = ${JSON.stringify(place || null).replace(/</g, '\\u003c')};
let isFloating = false;
let isOpen = false;
let sent = '';
let grab;
let folding;
let widening;
let moving = [];
let logosShown = '';
let leaving;
let fileCount = 0;
document.body.style.setProperty('--bottom', '${bottom}px');

const isStill = () => document.body.classList.contains('vscode-reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
const animate = (element, frames, duration, options) => element.animate(frames, { duration: isStill() ? 0 : duration, easing: 'cubic-bezier(0.2, 0, 0, 1)', ...options });

// The extension clips the page to this size, so a moving list reports its larger end until it stops. Transforms are left out on purpose.
const getSize = () => {
	const height = fold.hidden ? 0 : folding ? Math.max(folding.from, folding.to) : fold.offsetHeight;
	const width = widening ? Math.max(widening.from, widening.to) : parseFloat(getComputedStyle(panel).width);
	return { width, height: bar.offsetHeight + 2 + height };
};

const send = (area, isMoved) => {
	const key = JSON.stringify([area, place]);
	if (key === sent) return;

	sent = key;
	vscode.postMessage(isMoved ? { area, spot: place } : { area });
};

const layout = (isMoved) => {
	if (!isFloating || grab) return;

	panel.classList.toggle('pinned', !place);
	if (!place) {
		panel.classList.add('up');
		panel.style.cssText = '';
		return send(getSize(), isMoved);
	}

	const { side, edge, x, y } = place;
	panel.classList.toggle('up', edge === 'bottom');
	const { width, height } = getSize();
	const across = Math.max(0, Math.min(x, innerWidth - width));
	const down = Math.max(0, Math.min(y, innerHeight - height));
	panel.style.cssText = side + ':' + across + 'px;' + edge + ':' + down + 'px';
	send({ width, height, left: side === 'left' ? across : innerWidth - across - width, top: edge === 'top' ? down : innerHeight - down - height }, isMoved);
};

const getFoldHeight = () => (fold.hidden ? 0 : fold.getBoundingClientRect().height);

const moveFold = (from) => {
	folding?.animation.cancel();
	folding = undefined;
	fold.hidden = false;
	const to = isOpen ? fold.offsetHeight : 0;
	if (from === undefined || Math.abs(from - to) < 1) {
		fold.hidden = !isOpen;
		return layout();
	}

	const animation = animate(fold, [{ height: from + 'px', opacity: from ? 1 : 0 }, { height: to + 'px', opacity: to ? 1 : 0 }], 160);
	folding = { to, from, animation };
	animation.onfinish = () => {
		folding = undefined;
		fold.hidden = !isOpen;
		layout();
	};
	layout();
};

const setOpen = (value) => {
	if (value === isOpen) return;

	const from = getFoldHeight();
	isOpen = value;
	toggle.setAttribute('aria-expanded', String(isOpen));
	moveFold(from);
};

const setText = (element, text) => {
	if (element.textContent === text) return;

	element.textContent = text;
	if (isFloating && fileCount) animate(element, [{ opacity: 0.2 }, {}], MORPH_TIME);
};

const getMain = () => get('.keep:not([hidden])');

// Where every part of the bar is drawn right now, measured from the panel's own edge, also halfway through a move.
const measure = () => {
	const { left: edge, width } = panel.getBoundingClientRect();
	const parts = [...bar.children].filter((part) => part.offsetWidth && !part.matches('.ghost'));
	const places = parts.map((part) => {
		const { left, width: size } = part.getBoundingClientRect();
		return [part.matches('.keep') ? 'main' : part, { size, left: left - edge }];
	});
	return { width, main: getMain(), places: new Map(places) };
};

const settle = () => {
	for (const animation of [widening?.animation, ...moving]) animation?.cancel();
	for (const ghost of bar.querySelectorAll('.ghost')) ghost.remove();
	widening = undefined;
	moving = [];
};

// Everything slides from where it was to where it belongs now. The main button is one shape that changes its size and label.
const morph = (before) => {
	const after = measure();
	const { width: from } = before;
	const { width: to, main } = after;
	if (Math.abs(from - to) >= 1) {
		widening = { from, to, animation: animate(panel, [{ width: from + 'px' }, { width: to + 'px' }], MORPH_TIME) };
		widening.animation.onfinish = () => {
			widening = undefined;
			layout();
		};
	}
	for (const [key, { left, size }] of after.places) {
		const element = key === 'main' ? main : key;
		const old = before.places.get(key);
		if (!old) moving.push(animate(element, [{ opacity: 0 }, {}], MORPH_TIME));
		else if (Math.abs(old.left - left) >= 1 || (key === 'main' && Math.abs(old.size - size) >= 1)) {
			const start = { transform: 'translateX(' + (old.left - left) + 'px)' };
			const end = { transform: 'none' };
			if (key === 'main') Object.assign(start, { width: old.size + 'px', minWidth: 0 }) && Object.assign(end, { width: size + 'px', minWidth: 0 });
			moving.push(animate(element, [start, end], MORPH_TIME));
		}
	}
	if (main && main !== before.main) moving.push(animate(main.firstElementChild, [{ opacity: 0.2 }, {}], MORPH_TIME));
	for (const [key, { left, size }] of before.places) {
		if (key === 'main' || after.places.has(key)) continue;

		const ghost = key.cloneNode(true);
		ghost.hidden = false;
		ghost.classList.add('ghost');
		ghost.setAttribute('aria-hidden', 'true');
		ghost.inert = true;
		Object.assign(ghost.style, { left: left + 'px', width: size + 'px' });
		bar.insertBefore(ghost, key);
		const leave = animate(ghost, [{}, { opacity: 0 }], MORPH_TIME / 2, { fill: 'forwards' });
		leave.onfinish = () => ghost.remove();
		moving.push(leave);
	}
};

const getRow = ({ file, name, dir, title, kind, added, removed, deleted, isCurrent, logo }) => {
	const row = document.createElement('li');
	const button = make('button', (isCurrent ? 'current ' : '') + (deleted ? 'gone' : ''), '');
	Object.assign(button, { title });
	Object.assign(button.dataset, { action: 'openFile', file });
	const badge = make('span', 'kind', kind);
	badge.dataset.kind = kind;
	button.append(badge, make('span', 'name', name), make('span', 'dir', dir));
	if (added) button.append(make('span', 'plus', '+' + added));
	if (removed) button.append(make('span', 'minus', '-' + removed));
	button.insertAdjacentHTML('beforeend', logo);
	row.append(button);
	return row;
};

const render = ({ files, count, logos, agentCount }) => {
	const index = files.findIndex(({ isCurrent }) => isCurrent);
	if (logos !== logosShown) {
		get('.agents').innerHTML = logosShown = logos;
		if (isFloating && fileCount) animate(get('.agents'), [{ opacity: 0.2 }, {}], MORPH_TIME);
	}
	document.body.style.setProperty('--agents', agentCount || 1);
	setText(get('.changes span'), (count ? plural(count, 'change') : 'No changes'));
	setText(get('.total'), index < 0 ? plural(files.length, 'file') : index + 1 + ' of ' + plural(files.length, 'file'));
	for (const button of document.querySelectorAll('.step')) button.disabled = files.length < 2 && index >= 0;
	get('.undo').hidden = get('.keep:not(.review)').hidden = !count;
	get('.review').hidden = !!count;
	get('.all').hidden = files.length < 2;
	get('.all span').textContent = 'All ' + plural(files.length, 'file');
	bar.hidden = !files.length;
	const { scrollTop } = list;
	for (const row of list.querySelectorAll('li:not(.marker)')) row.remove();
	list.append(...files.map(getRow));
	list.scrollTop = scrollTop;
	marker.hidden = index < 0;
	if (index >= 0) marker.style.translate = '0 ' + index * 100 + '%';
};

const show = (data) => {
	const wasFloating = isFloating;
	const from = getFoldHeight();
	const isNew = !fileCount || !wasFloating || leaving;
	const before = !isNew && !grab && data.isFloating && data.files.length ? measure() : null;
	settle();
	leaving?.cancel();
	leaving = undefined;
	({ isFloating } = data);
	fileCount = data.files.length;
	document.body.classList.toggle('floating', isFloating);
	render(data);
	if (before) morph(before);
	sent = '';
	moveFold(wasFloating ? from : undefined);
	if (isNew && fileCount) animate(panel, [{ opacity: 0 }, {}], 160);
};

addEventListener('message', ({ data }) => {
	if (!isFloating || !data.isFloating || data.files.length || !fileCount) return show(data);
	if (leaving) return;

	leaving = animate(panel, [{}, { opacity: 0 }], ${LEAVE_TIME}, { fill: 'forwards' });
	leaving.onfinish = () => {
		isOpen = false;
		toggle.setAttribute('aria-expanded', 'false');
		show(data);
	};
});
addEventListener('resize', () => {
	if (grab?.isMoving && !grab.isPlaced) panel.style.visibility = 'hidden';
	layout();
});
addEventListener('keydown', ({ key }) => key === 'Escape' && isFloating && setOpen(false));

panel.addEventListener('click', ({ target, detail }) => {
	const button = target.closest('button');
	if (!button) return;
	if (button === toggle) return setOpen(!isOpen);

	const { action, file } = button.dataset;
	// Next turns into Keep all changes under the cursor, so a double click must not decide the file it just opened.
	if (detail > 1 && ['keepFile', 'undoFile', 'keepAll', 'undoAll'].includes(action)) return;

	vscode.postMessage({ action, file });
});

bar.addEventListener('pointerdown', (event) => {
	const { button, target, pointerId, clientX, clientY } = event;
	if (!isFloating || button || target.closest('button')) return;

	const { left, top } = panel.getBoundingClientRect();
	grab = { x: clientX - left, y: clientY - top, clientX, clientY };
	bar.setPointerCapture(pointerId);
});
bar.addEventListener('pointermove', ({ clientX, clientY }) => {
	if (!grab) return;
	if (!grab.isMoving) {
		if (Math.hypot(clientX - grab.clientX, clientY - grab.clientY) < 4) return;

		grab.isMoving = true;
		grab.size = place ? '' : innerWidth + ' ' + innerHeight;
		document.body.classList.add('dragging');
		vscode.postMessage({ dragging: true });
	}

	// The first drag grows the page from the code area to the window. Until then, positions would be in the old coordinates.
	if (grab.size === innerWidth + ' ' + innerHeight) return;

	grab.isPlaced = true;
	panel.classList.remove('pinned');
	panel.style.visibility = '';
	const { width, height } = getSize();
	const left = Math.max(0, Math.min(clientX - grab.x, innerWidth - width));
	const top = Math.max(0, Math.min(clientY - grab.y, innerHeight - height));
	panel.style.cssText = 'left:' + left + 'px;top:' + top + 'px';
});
// The nearest corner is remembered, so the bar stays with it when the window changes size.
bar.addEventListener('lostpointercapture', () => {
	const { isPlaced } = grab;
	grab = undefined;
	document.body.classList.remove('dragging');
	if (!isPlaced) {
		sent = '';
		return layout();
	}

	const { width, height } = getSize();
	const { left, top } = Object.fromEntries(['left', 'top'].map((side) => [side, parseFloat(panel.style[side])]));
	// The list flips to the roomier side of the bar, so the bar's own position is what has to stay put.
	const thickness = bar.offsetHeight + 2;
	const barTop = panel.classList.contains('up') ? top + height - thickness : top;
	const isRight = left + width / 2 > innerWidth / 2;
	const isBottom = barTop + thickness / 2 > innerHeight / 2;
	place = { side: isRight ? 'right' : 'left', edge: isBottom ? 'bottom' : 'top', x: isRight ? innerWidth - left - width : left, y: isBottom ? innerHeight - barTop - thickness : barTop };
	layout(true);
});
bar.addEventListener('dblclick', ({ target }) => {
	if (!isFloating || target.closest('button')) return;

	place = null;
	layout(true);
	animate(panel, [{ opacity: 0 }, {}], 160);
});
vscode.postMessage({ ready: true, width: innerWidth });
`;

exports.barHtml = ({ nonce, place, bottom }) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">${BAR_STYLE}${PANEL_STYLE}</style>
</head>
<body>
<div class="panel">
	<div class="bar" hidden>
		<div class="grip" title="Drag to move, double-click to put back"></div>

		<div class="agents"></div>

		<div class="counter changes"><span></span></div>

		<div class="counter files">
			<button class="step" data-action="previousFile" aria-label="Previous file">${chevron('M6.5 2 3.5 5 6.5 8')}</button>
			<button class="toggle" aria-label="Show changed files"><span class="total"></span>${chevron('M2 3.5 5 6.5 8 3.5')}</button>
			<button class="step" data-action="nextFile" aria-label="Next file">${chevron('M3.5 2 6.5 5 3.5 8')}</button>
		</div>

		<button class="undo" data-action="undoFile">Undo all</button>

		<button class="keep" data-action="keepFile"><span>Keep all changes</span></button>

		<button class="keep review" data-action="nextFile" title="Go to the next file to review"><span>Next</span></button>
	</div>

	<div class="fold">
		<ul class="list"><li class="marker" aria-hidden="true"></li></ul>

		<div class="all" hidden>
			<span></span>

			<button data-action="undoAll">Undo all files</button>

			<button class="every" data-action="keepAll">Keep all files</button>
		</div>
	</div>
</div>
<script nonce="${nonce}">${getPanelScript(place, bottom)}</script>
</body>
</html>`;

exports.logo = logo;
