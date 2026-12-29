// Sends one request about one change to the agent that made it. No `vscode` import, so it runs under plain Node.
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');

const MAX_TIME = 5 * 60 * 1000;
const AROUND = 300;
// Links to files can't be opened from an answer, so only their text is shown.
const LINK = /\[([^\]\n]+)\]\([^)\s]+\)/g;
const NO_SESSION = /no conversation found|no rollout found|valid session id|session not found/i;

// Codex reads files through the terminal it doesn't get here, so it is given the code around the change.
const getExcerpt = ({ line, added, lines }) => {
	const first = Math.max(0, line - 1 - AROUND);
	const part = lines.slice(first, line - 1 + added.length + AROUND);
	return `You cannot read files here. These are lines ${first + 1} to ${first + part.length} of the ${lines.length} in the file:\n${part.join('\n')}\n\nChange the file with a patch.`;
};

const getTalk = (talk) => talk.length ? `Said about it so far:\n${talk.map(({ question, answer, isOwn }) => `User: ${question}\n${isOwn ? 'You' : 'Another agent'}: ${answer}`).join('\n')}\n\n` : '';

const getPrompt = ({ name, line, removed, added, text, lines, isOther, talk = [] }) => `The user is reviewing a change ${isOther ? 'another agent' : 'you'} made in ${name}${added.length ? `, lines ${line} to ${line + added.length - 1}` : `, where lines were removed after line ${line - 1}`}.

Before:
${removed.join('\n') || '(nothing)'}

Now:
${added.join('\n') || '(nothing)'}

${getTalk(talk)}The user ${talk.length ? 'now says' : 'asks for this about it'}:
${text}

${lines ? getExcerpt({ line, added, lines }) : 'Read the file first, since it may have changed.'} If this asks for a change, edit the file and change nothing that was not asked for. If it is a question, answer it in one or two sentences and edit nothing.`;

const parse = (line) => {
	try {
		return JSON.parse(line) || {};
	} catch {
		return {};
	}
};

const toEvents = (output) => output.split('\n').map(parse);

// No agent gets a way to run commands. A copy of the session is continued, so the user's own chat stays as it is.
const ASKERS = {
	claude: {
		getArgs: (session) => ['-p', '--output-format', 'json', '--tools', 'Read,Edit,Write,Grep,Glob', '--permission-mode', 'acceptEdits', '--strict-mcp-config', '--no-session-persistence', ...(session ? ['--resume', session, '--fork-session'] : [])],
		read: (output) => {
			const { result, is_error: isError } = toEvents(output).findLast(({ type }) => type === 'result') || {};
			return isError ? { error: result || 'It stopped with an error.' } : { reply: result };
		},
	},
	codex: {
		isBlind: true,
		// Plugins and MCP servers can run code of their own, so they are switched off along with the terminal.
		off: ['-c', 'features.plugins=false', '-c', 'features.apps=false', '-c', 'features.shell_tool=false'],
		prepare: async (program, options) => {
			const { off } = ASKERS.codex;
			const { stdout } = await promisify(execFile)(program, [...off, 'mcp', 'list', '--json'], options);
			return [...off, ...JSON.parse(stdout).filter(({ enabled }) => enabled).flatMap(({ name }) => ['-c', `mcp_servers.${name}.enabled=false`])];
		},
		getArgs: (session, off) => ['exec', '-s', 'workspace-write', '--skip-git-repo-check', ...off, '--json', ...(session ? ['fork', '--ephemeral', session] : ['--ephemeral']), '-'],
		read: (output) => {
			const events = toEvents(output);
			const failed = events.findLast(({ type }) => type === 'turn.failed');
			if (failed) return { error: failed.error?.message || 'It stopped with an error.' };

			return { reply: events.findLast(({ type, item }) => type === 'item.completed' && item?.type === 'agent_message')?.item.text };
		},
	},
	// It can't copy a session, so each request starts a new one. A shared server would go on working after a stop.
	antigravity: {
		getArgs: () => ['--no-server', '--mode', 'accept-edits', '--settings', JSON.stringify({ permissions: { deny: ['command(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)'] } }), '--input-format', 'stream-json', '--output-format', 'stream-json'],
		getInput: (prompt) => `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n`,
		read: (output) => {
			const { status, response, error } = toEvents(output).findLast(({ event }) => event === 'result')?.result || {};
			return status && status !== 'SUCCESS' ? { error: error || 'It stopped with an error.' } : { reply: response };
		},
	},
};

const isWindows = process.platform === 'win32';

// `codex` and `claude` can be launchers that start the real program, so the whole family has to stop.
const killAll = ({ pid }) => {
	if (isWindows) return spawn('taskkill', ['/pid', pid, '/T', '/F'], { stdio: 'ignore' }).on('error', () => {});

	try {
		process.kill(-pid);
	} catch {
		// It ended just before.
	}
};

const start = ({ program, args, prompt, options, signal }) => new Promise((resolve, reject) => {
	signal.throwIfAborted();
	const child = spawn(program, args, { ...options, detached: !isWindows, windowsHide: true, stdio: 'pipe' });
	const stop = () => {
		if (child.pid) killAll(child);
		reject(signal.reason);
	};
	signal.addEventListener('abort', stop, { once: true });
	let output = '';
	let errors = '';
	child.stdout.setEncoding('utf8').on('data', (text) => (output += text));
	child.stderr.setEncoding('utf8').on('data', (text) => (errors += text));
	child.stdin.on('error', () => {});
	child.on('error', reject);
	child.on('close', (code) => {
		signal.removeEventListener('abort', stop);
		resolve({ code, output, errors });
	});
	child.stdin.end(prompt);
});

// Resolves to the agent's reply, and throws a message fit for the user.
const ask = async ({ agent, program, session, cwd, signal: stopped, lines, ...request }) => {
	const { isBlind, prepare, getArgs, getInput, read } = ASKERS[agent];
	// VS Code starts its extensions with this set, and it would turn an Electron-based program into plain Node.
	const { ELECTRON_RUN_AS_NODE, ...env } = process.env;
	const question = getPrompt({ ...request, lines: isBlind && lines });
	const prompt = getInput?.(question) || question;
	// The hook logs the edit under the original session, since the copy is gone afterwards and the next request needs one to continue.
	const options = { cwd, env: { ...env, ...(session && { KEEPLINE_SESSION: session }) } };
	const signal = AbortSignal.any([AbortSignal.timeout(MAX_TIME), ...(stopped ? [stopped] : [])]);
	try {
		const off = await prepare?.(program, options);
		let result = await start({ program, prompt, options, signal, args: getArgs(session, off) });
		if (result.code && session && NO_SESSION.test(result.output + result.errors)) result = await start({ program, prompt, options: { cwd, env }, signal, args: getArgs(null, off) });

		const { code, output, errors } = result;
		const { reply, error } = read(output);
		if (error || code) throw new Error(error || errors.trim().split('\n').at(-1) || `It stopped with code ${code}.`);

		return (reply || '').replace(LINK, '$1').trim();
	} catch (error) {
		if (error.name === 'TimeoutError') throw new Error('It took longer than 5 minutes, so it was stopped.');
		if (error.code === 'ENOENT') throw new Error('Its command was not found. Install it, then try again.');
		throw error;
	}
};

module.exports = { ASKERS, ask, getPrompt };
