// Adds the hooks to an agent's own settings file, and takes them out again. The installer and the extension share it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { ROOT, readRaw, writeAtomic } = require('./hook');
const { name, publisher } = require('./package.json');

const HOME = process.env.KEEPLINE_USER_HOME || os.homedir();
const ID = `${publisher}.${name}`;
const HOOK = path.join(ROOT, 'hook.js');
const TRUST_TIMEOUT = 10000;

const AGENTS = {
	// `shell` matches the agent's terminal tool. `failed` is the event for a command that ran and failed, where the agent has one.
	claude: { label: 'Claude Code', file: '.claude/settings.json', matcher: 'Edit|Write|MultiEdit|NotebookEdit', shell: 'Bash', events: ['PreToolUse', 'PostToolUse'], failed: 'PostToolUseFailure', timeout: 10 },
	// The name of Codex's terminal tool has changed between versions.
	codex: { label: 'Codex', file: '.codex/hooks.json', matcher: '^apply_patch$', shell: '^(Bash|exec|shell|shell_command|local_shell|exec_command|unified_exec)$', events: ['PreToolUse', 'PostToolUse'], timeout: 10 },
	// Gemini counts its timeout in milliseconds.
	gemini: { label: 'Gemini CLI', file: '.gemini/settings.json', matcher: '^(write_file|replace)$', shell: '^run_shell_command$', events: ['BeforeTool', 'AfterTool'], timeout: 10000 },
	// Antigravity's file maps a name to a set of hooks, so ours sit under their own name.
	antigravity: { label: 'Antigravity', file: '.gemini/config/hooks.json', isNamed: true, matcher: '^(edit_file|write_file)$', shell: '^run_command$', events: ['PreToolUse', 'PostToolUse'], timeout: 10 },
};

const settingsFile = (agent) => path.join(HOME, AGENTS[agent].file);

// Unlike `readRaw`, this throws on a file that exists but can't be read, so it is never replaced by an empty one.
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');

const save = (file, text) => {
	const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
	const old = read(target);
	if (old === text) return console.log(`  unchanged  ${file}`);

	if (old) {
		const backup = path.join(ROOT, 'backup', `${path.relative(HOME, file).replace(/[\\/]/g, '-')}.${Date.now()}`);
		writeAtomic(backup, old);
		console.log(`  backup     ${backup}`);
		const { mode } = fs.statSync(target);
		writeAtomic(target, text);
		fs.chmodSync(target, mode);
	} else writeAtomic(target, text);
	console.log(`  updated    ${file}`);
};

const isOurs = ({ hooks }) => (hooks || []).some(({ command }) => String(command).includes(HOOK));

// Codex remembers trust by position, so existing hooks keep their places and ours go last, the edit hook before the terminal one.
const withHooks = (agent, text, isRemove) => {
	const { events, matcher, shell, failed, timeout, isNamed } = AGENTS[agent];
	const settings = text ? JSON.parse(text) : {};
	const key = isNamed ? name : 'hooks';
	const hooks = settings[key] || {};
	const group = (pattern) => ({ matcher: pattern, hooks: [{ type: 'command', command: `node "${HOOK}" ${agent}`, timeout }] });
	const ours = { ...Object.fromEntries(events.map((event) => [event, [group(matcher), group(shell)]])), ...(failed && { [failed]: [group(shell)] }) };
	for (const [event, added] of Object.entries(ours)) {
		const groups = (hooks[event] || []).filter((other) => !isOurs(other)).concat(isRemove ? [] : added);
		if (groups.length) hooks[event] = groups;
		else delete hooks[event];
	}
	if (Object.keys(hooks).length) settings[key] = hooks;
	else delete settings[key];

	const [, indent = '  '] = text.match(/^[{[]\r?\n([ \t]+)/) || [];
	return JSON.stringify(settings, null, indent) + (!text || text.endsWith('\n') ? '\n' : '');
};

const setHooks = (agent, isRemove) => {
	const file = settingsFile(agent);
	const text = read(file);
	if (text || !isRemove) save(file, withHooks(agent, text, isRemove));
};

const isConnected = (agent) => readRaw(settingsFile(agent)).includes(JSON.stringify(HOOK).slice(1, -1));
// False for hooks written by an older version, which miss the newer matchers.
const isCurrent = (agent) => {
	const text = read(settingsFile(agent));
	return withHooks(agent, text, false) === text;
};
const isInstalled = (agent) => fs.existsSync(path.dirname(settingsFile(agent)));

// The agents run a copy outside the extension folder, because that folder's name changes with every version.
const copyHook = () => {
	const text = fs.readFileSync(path.join(__dirname, 'hook.js'), 'utf8');
	if (readRaw(HOOK) !== text) writeAtomic(HOOK, text);
};

// argv.json has comments, so it is edited as text.
const editArgv = (text, isRemove) => {
	const list = /("enable-proposed-api"\s*:\s*\[)([^\]]*)\]/;
	const quoted = `"${ID}"`;
	const found = text.match(list);
	if (found) {
		const others = found[2].split(',').map((item) => item.trim()).filter((item) => item && item !== quoted);
		const items = isRemove ? others : [...others, quoted];
		if (items.length) return text.replace(list, (_, head) => `${head}${items.join(', ')}]`);

		return text.replace(/,?[ \t]*\r?\n?[ \t]*"enable-proposed-api"\s*:\s*\[[^\]]*\]/, '');
	}
	if (isRemove) return text;
	if (!text.trim()) return `{\n\t"enable-proposed-api": [${quoted}]\n}\n`;

	const end = text.lastIndexOf('}');
	if (end < 0) throw new Error('argv.json has no closing brace, so it was left alone.');
	const body = text.slice(0, end).trimEnd();
	const comma = /[{,]$/.test(body) ? '' : ',';
	return `${body}${comma}\n\t"enable-proposed-api": [${quoted}]\n${text.slice(end)}`;
};

// Codex skips hooks the user hasn't trusted, without saying so. Only Codex knows, so its own server is asked. Null means it could not be asked.
const readTrust = (codex, cwd) => new Promise((resolve) => {
	const child = spawn(codex, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, CODEX_HOME: path.dirname(settingsFile('codex')) } });
	const finish = (result) => {
		clearTimeout(timer);
		child.kill();
		resolve(result);
	};
	const timer = setTimeout(finish, TRUST_TIMEOUT, null);
	const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
	child.on('error', () => finish(null));
	child.on('exit', () => finish(null));
	child.stdin.on('error', () => finish(null));
	createInterface({ input: child.stdout }).on('line', (line) => {
		try {
			const { id, result } = JSON.parse(line);
			if (id === 1) {
				send({ method: 'initialized' });
				send({ id: 2, method: 'hooks/list', params: { cwds: [cwd] } });
			}
			if (id !== 2) return;

			const ours = result.data.flatMap(({ hooks }) => hooks).filter(({ command }) => String(command).includes(HOOK));
			finish(ours.length ? ours.every(({ enabled, trustStatus }) => enabled && ['trusted', 'managed'].includes(trustStatus)) : null);
		} catch {
			finish(null);
		}
	});
	send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'keepline', version: '1' } } });
});

module.exports = { ID, HOME, AGENTS, read, save, editArgv, setHooks, copyHook, readTrust, isCurrent, isConnected, isInstalled };
