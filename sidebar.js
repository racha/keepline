const path = require('node:path');
const vscode = require('vscode');
const { getAgent } = require('./agents');

const VIEW = 'keepline.files';
const MAX_LABEL = 80;
const MAX_LINES = 30;
// An icon in the list is a picture, so it can't take the text colour. This grey reads on light and dark themes.
const GREY = '#8a8a8a';

const { workspace } = vscode;

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const getCounts = (added, removed) => [added && `+${added}`, removed && `−${removed}`].filter(Boolean).join(' ');
const getNames = (agents) => agents.map((agent) => getAgent(agent).name).join(', ');

const getIcon = (agent) => {
	const { mark, logo } = getAgent(agent);
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-3 -3 30 30" fill="${logo.startsWith('#') ? logo : GREY}"><path d="${mark}"/></svg>`;
	return vscode.Uri.parse(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
};

const getDiff = ({ removed, lines }) => {
	const all = [...removed.map((line) => `- ${line}`), ...lines.map((line) => `+ ${line}`)];
	return all.slice(0, MAX_LINES).concat(all.length > MAX_LINES ? '…' : []).join('\n');
};

const getSize = (bytes) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

const getFileItem = ({ item }) => {
	const { file, size, count, whole, added, removed, deleted, agents } = item;
	const what = deleted ? 'deleted' : whole ? `whole file, ${getSize(size)}` : getCounts(added, removed);
	const uri = vscode.Uri.file(file);
	const folder = path.dirname(workspace.asRelativePath(file));
	const row = new vscode.TreeItem(path.basename(file), deleted || whole ? vscode.TreeItemCollapsibleState.None : vscode.TreeItemCollapsibleState.Expanded);
	return Object.assign(row, {
		id: file,
		resourceUri: uri,
		contextValue: 'item',
		iconPath: vscode.ThemeIcon.File,
		command: { title: 'Open', command: 'keepline.openItem', arguments: [{ item }] },
		description: [what, folder === '.' ? '' : folder].filter(Boolean).join('  '),
		tooltip: `${workspace.asRelativePath(file, true)}\n${deleted ? 'Deleted' : whole ? 'Changed' : plural(count, 'change')} by ${getNames(agents)}${whole ? '\nToo large or not text to show line by line, so it is kept or undone as a whole.' : ''}`,
	});
};

const getChangeItem = (node) => {
	const { item, block, index } = node;
	const { bStart, removed, lines, agents } = block;
	const code = (lines.length ? lines : removed).find((line) => line.trim()) || '(empty line)';
	const row = new vscode.TreeItem(`${bStart + 1}: ${code.trim().slice(0, MAX_LABEL)}`, vscode.TreeItemCollapsibleState.None);
	return Object.assign(row, {
		id: `${item.file}#${index}`,
		contextValue: 'item',
		iconPath: getIcon(agents.at(-1) || 'other'),
		description: getCounts(lines.length, removed.length),
		tooltip: new vscode.MarkdownString(`Line ${bStart + 1}, changed by ${getNames(agents)}`).appendCodeblock(getDiff(block), 'diff'),
		command: { title: 'Open', command: 'keepline.openItem', arguments: [node] },
	});
};

const getStepItem = ({ step }) => {
	const { text, action } = step;
	return Object.assign(new vscode.TreeItem(text), { id: action, iconPath: new vscode.ThemeIcon('circle-large-outline'), command: { title: text, command: `keepline.${action}` } });
};

const getStatusItem = ({ id, label, status, tooltip, command, agent }) => Object.assign(new vscode.TreeItem(label), {
	id,
	tooltip,
	description: status,
	iconPath: agent ? getIcon(agent) : new vscode.ThemeIcon('eye'),
	command: { title: label, command: `keepline.${command}` },
});

// The section below the changes: one row per agent, with what a click does in the tooltip.
exports.createStatus = ({ context, getRows }) => {
	const change = new vscode.EventEmitter();
	let shown = '';
	const view = vscode.window.createTreeView('keepline.agents', {
		treeDataProvider: { onDidChangeTreeData: change.event, getChildren: (row) => (row ? [] : getRows()), getTreeItem: getStatusItem },
	});
	context.subscriptions.push(view, change);

	return {
		onDidChangeVisibility: view.onDidChangeVisibility,
		update: () => {
			const key = JSON.stringify(getRows());
			if (key === shown) return;

			shown = key;
			change.fire();
		},
	};
};

const DAY = 24 * 60 * 60 * 1000;
const NOTES = {
	kept: 'You kept this change.',
	undone: 'You undid this change.',
	pending: 'Waiting for your review.',
	restored: 'You set the file back to an earlier moment.',
	'partly kept': 'You kept part of this change and undid the rest.',
	'no decision': 'The file had nothing left to review before this was kept or undone, or the lines were changed again.',
};

const startOf = (at) => new Date(at).setHours(0, 0, 0, 0);
const getClock = (at, second) => new Date(at).toLocaleTimeString(undefined, { second, hour: '2-digit', minute: '2-digit', hour12: false });

const getDayLabel = (day) => {
	const age = Math.round((startOf(Date.now()) - day) / DAY);
	return age === 0 ? 'Today' : age === 1 ? 'Yesterday' : new Date(day).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
};

const getDayItem = ({ day, batches }) => Object.assign(new vscode.TreeItem(getDayLabel(day), day === startOf(Date.now()) ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed), {
	id: `day-${day}`,
	description: plural(batches.reduce((sum, { events }) => sum + events.length, 0), 'change'),
});

const getBatchItem = ({ events, isNewest }) => {
	const [{ at: end, agent }] = events;
	const { id, at: start } = events.at(-1);
	const [from, to] = [start, end].map((at) => getClock(at));
	const files = [...new Set(events.map((event) => event.path))];
	return Object.assign(new vscode.TreeItem(from === to ? to : `${from} – ${to}`, isNewest ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed), {
		id: `batch-${id}`,
		iconPath: getIcon(agent),
		description: `${plural(events.length, 'change')} in ${plural(files.length, 'file')}`,
		tooltip: `${getAgent(agent).name}, ${new Date(start).toLocaleString()}\n${files.map((file) => workspace.asRelativePath(file)).join('\n')}`,
	});
};

const getEventItem = ({ event, state, flags, added, removed, parts }) => {
	const { id, at, agent, path: file, whole, existed, deleted, restore } = event;
	const what = restore ? '' : whole ? 'whole file' : deleted ? 'deleted' : !existed ? 'new file' : getCounts(added, removed);
	const who = restore ? 'You' : getAgent(agent).name;
	const lines = parts.flatMap((part) => [...part.removed.map((line) => `- ${line}`), ...part.added.map((line) => `+ ${line}`)]);
	const tooltip = new vscode.MarkdownString(`${workspace.asRelativePath(file, true)}\n\n${who}, ${new Date(at).toLocaleString()}\n\n${NOTES[state]}`);
	if (lines.length) tooltip.appendCodeblock(lines.slice(0, MAX_LINES).concat(lines.length > MAX_LINES ? '…' : []).join('\n'), 'diff');

	return Object.assign(new vscode.TreeItem(`${getClock(at, '2-digit')}  ${path.basename(file)}`), {
		id,
		tooltip,
		contextValue: flags,
		description: [what, state].filter(Boolean).join(' · '),
		iconPath: restore ? new vscode.ThemeIcon('history') : getIcon(agent),
		command: { title: 'Show', command: 'keepline.showEvent', arguments: [{ event }] },
	});
};

// Every change of the last days, newest first, under its day and the request it was made for. Rows are worked out when a batch is opened.
exports.createTimeline = ({ context, toRow }) => {
	const change = new vscode.EventEmitter();
	let days = [];
	// A batch of one needs no level of its own.
	const toNode = (batch) => (batch.events.length > 1 ? batch : toRow(batch.events[0]));
	let shown = '';
	const view = vscode.window.createTreeView('keepline.timeline', {
		showCollapseAll: true,
		treeDataProvider: {
			onDidChangeTreeData: change.event,
			getChildren: (node) => (!node ? days : node.batches ? node.batches.map(toNode) : node.events.map(toRow)),
			getTreeItem: (node) => (node.batches ? getDayItem(node) : node.events ? getBatchItem(node) : getEventItem(node)),
		},
	});
	context.subscriptions.push(view, change);

	return {
		update: ({ key, batches, note }) => {
			view.description = note;
			if (key === shown) return;

			shown = key;
			const byDay = new Map();
			for (const [index, { day, events }] of batches.entries()) byDay.set(day, [...(byDay.get(day) || []), { events, isNewest: !index }]);
			days = [...byDay].sort(([one], [other]) => other - one).map(([day, list]) => ({ day, batches: list }));
			change.fire();
		},
	};
};

exports.createSidebar = ({ context }) => {
	const change = new vscode.EventEmitter();
	let nodes = [];
	let shown = '';
	let revealed = '';

	const view = vscode.window.createTreeView(VIEW, {
		showCollapseAll: true,
		treeDataProvider: {
			onDidChangeTreeData: change.event,
			getParent: ({ parent }) => parent,
			getChildren: (node) => (node ? node.children || [] : nodes),
			getTreeItem: (node) => (node.step ? getStepItem(node) : node.block ? getChangeItem(node) : getFileItem(node)),
		},
	});
	context.subscriptions.push(view, change);

	const follow = (current) => {
		const node = nodes.find(({ item }) => item?.file === current);
		if (!node || !view.visible) return void (revealed = '');
		if (revealed === current) return;

		revealed = current;
		// The row may not be there yet while the list is loading. The next refresh tries again.
		view.reveal(node, { select: true, focus: false }).then(undefined, () => (revealed = ''));
	};

	return {
		onDidChangeVisibility: view.onDidChangeVisibility,
		update: ({ pending, steps, current }) => {
			const key = JSON.stringify([pending, steps]);
			if (key !== shown) {
				shown = key;
				const files = pending.map((item) => {
					const parent = { item };
					parent.children = item.deleted ? [] : item.blocks.map((block, index) => ({ item, block, index, parent }));
					return parent;
				});
				// With nothing to review, the welcome text shows the steps instead.
				nodes = files.length ? [...steps.map((step) => ({ step })), ...files] : [];
				const count = pending.reduce((sum, item) => sum + item.count, 0);
				view.description = files.length ? `${plural(count, 'change')} in ${plural(files.length, 'file')}` : '';
				view.badge = files.length ? { value: files.length, tooltip: `${plural(files.length, 'file')} to review` } : undefined;
				change.fire();
			}
			follow(current);
		},
	};
};
