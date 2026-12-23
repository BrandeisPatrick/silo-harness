// The arguments of a tool call against the tool's schema (agent/tool-args.ts): what has one meaning is mended (Claude
// Code's tool and argument names, "10" for a number, a list as JSON text, raw line breaks), anything else that does not
// fit is refused before the tool runs. Then the same through the agent, against the mock model: a write_file without
// its content leaves the file as it was, and a deny rule judges the mended call (test/hooks.js: what a hook sees).
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { argsProblem, readArgs, tidyArgs, tidyCall } = require(path.join(projectDir, 'dist/main/agent/tool-args.js'));
const { allTools } = require(path.join(projectDir, 'dist/main/agent/tool-set.js'));
const { toTranscript } = require(path.join(projectDir, 'dist/main/sessions/sessions.js'));
const { createApp } = require(path.join(projectDir, 'dist/main/app/app.js'));
const { ArtifactStore } = require(path.join(projectDir, 'dist/main/outputs/artifacts.js'));
const { startMock } = require('./support/mock-model.js');
const { check, done, waitFor } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

const tools = allTools('ask');
const tool = (name) => tools.find((t) => t.name === name);
const raw = (name, args) => ({ id: 'c1', type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } });
const tidy = (name, args) => tidyCall(raw(name, args), tools).function;
const parsed = (name, args) => JSON.parse(tidy(name, args).arguments);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

(async () => {
  // ---------- Names ----------
  const names = { Read: 'read_file', Write: 'write_file', Edit: 'edit_file', Bash: 'bash', LS: 'list_directory', TodoWrite: 'update_tasks', WebFetch: 'web_fetch', 'read-file': 'read_file', readFile: 'read_file', 'functions.grep': 'grep' };
  for (const [said, meant] of Object.entries(names)) check(`the tool ${said} is ${meant}`, tidy(said, {}).name === meant, tidy(said, {}).name);
  check('a name that means no tool stays as it is', tidy('delete_everything', {}).name === 'delete_everything');
  const twins = [{ name: 'a_b', parameters: {} }, { name: 'ab', parameters: {} }];
  check('a name that could mean two tools stays as it is', tidyCall(raw('A-B', {}), twins).function.name === 'A-B');

  // ---------- Arguments mended ----------
  const exact = raw('read_file', '{ "path": "a.txt",  "limit": 5 }');
  check('a call that fits is the same object, spacing and all', tidyCall(exact, tools) === exact);
  check('no arguments at all is an empty object', same(readArgs('  '), {}) && tidyCall(raw('terminal_list', ''), tools).function.arguments === '');
  check('file_path is path', same(parsed('read_file', { file_path: 'a.txt' }), { path: 'a.txt' }), parsed('read_file', { file_path: 'a.txt' }));
  check('camel case is snake case', same(parsed('edit_file', { filePath: 'a', oldString: 'x', newString: 'y', replaceAll: true }), { path: 'a', old_string: 'x', new_string: 'y', replace_all: true }), parsed('edit_file', { filePath: 'a', oldString: 'x', newString: 'y', replaceAll: true }));
  check('file_text and contents are content', parsed('write_file', { path: 'a', file_text: 'x' }).content === 'x' && parsed('write_file', { path: 'a', contents: 'x' }).content === 'x');
  check("the argument's own name wins over another", same(parsed('write_file', { path: 'a', file_text: 'no', content: 'yes' }), { path: 'a', file_text: 'no', content: 'yes' }));
  check('"10" is a number, "true" a boolean, 42 a string', same(parsed('read_file', { path: 42, limit: '10' }), { path: '42', limit: 10 }) && parsed('grep', { pattern: 'x', ignore_case: 'True' }).ignore_case === true);
  check('"false" for replace_all is false', parsed('edit_file', { path: 'a', old_string: 'x', new_string: 'y', replace_all: 'false' }).replace_all === false);
  check('a list sent as JSON text is a list', same(parsed('edit_file', { path: 'a', edits: '[{"old_string":"x","new_string":"y"}]' }).edits, [{ old_string: 'x', new_string: 'y' }]));
  check('null for an optional argument is left out', same(parsed('read_file', { path: 'a', offset: null, limit: null }), { path: 'a' }));
  check('an enum in capitals is the enum', parsed('browser_click', { ref: 'e1', button: 'Right' }).button === 'right');
  check('raw line breaks and tabs in the JSON are kept as text', parsed('write_file', '{"path":"a","content":"one\n\ttwo \\"q\\" \\n three"}').content === 'one\n\ttwo "q" \n three');
  check('the whole object sent as JSON text is read', same(parsed('read_file', JSON.stringify('{"path":"a.txt"}')), { path: 'a.txt' }));
  check('text that is not JSON is left alone', tidy('read_file', '{"path": "a').arguments === '{"path": "a' && readArgs('{"path": "a') === undefined);
  check('a string argument that looks like JSON or a number stays text', same(parsed('write_file', { path: 'a', content: '{"a": 1}' }), { path: 'a', content: '{"a": 1}' }) && parsed('write_file', { path: 'a', content: '12' }).content === '12');
  const odd = tidyArgs(tool('read_file'), JSON.parse('{"path":"a","__proto__":{"limit":1},"constructor":"x"}'));
  check('__proto__ and constructor are no way into the arguments', odd.limit === undefined && Object.getPrototypeOf(odd) === Object.prototype, odd);

  // ---------- Arguments refused ----------
  const why = (name, args) => argsProblem(tool(name), tidyArgs(tool(name), args)) ?? '';
  check('write_file without content is refused and says so', /^Error: write_file was not run/.test(why('write_file', { path: 'a' })) && /- content is missing \(string\)/.test(why('write_file', { path: 'a' })), why('write_file', { path: 'a' }));
  check('null for a required argument is missing', /content is missing/.test(why('write_file', { path: 'a', content: null })));
  check('an unknown argument is named', /Not an argument of write_file: body\./.test(why('write_file', { path: 'a', body: 'x' })), why('write_file', { path: 'a', body: 'x' }));
  check('an object for the text is refused', /content must be a string, not an object \(send the text itself\)/.test(why('write_file', { path: 'a', content: { a: 1 } })), why('write_file', { path: 'a', content: { a: 1 } }));
  check('an empty content is allowed', why('write_file', { path: 'a', content: '' }) === '');
  check('an edit in a list without its new_string is refused, with its place', /edits\[1\]\.new_string is missing/.test(why('edit_file', { path: 'a', edits: [{ old_string: 'x', new_string: 'y' }, { old_string: 'z' }] })));
  check('a word for a number is refused', /limit must be an integer, not "ten"/.test(why('read_file', { path: 'a', limit: 'ten' })), why('read_file', { path: 'a', limit: 'ten' }));
  check('a value outside the enum is refused with the choices', /button must be one of "left", "right", "middle"/.test(why('browser_click', { ref: 'e1', button: 'back' })), why('browser_click', { ref: 'e1', button: 'back' }));
  check('arguments that are not an object are refused', /must be a JSON object, not an array/.test(argsProblem(tool('read_file'), ['a'])));
  check('at most five problems are listed', (why('update_tasks', {}) || 'x') === 'x' && argsProblem({ name: 't', parameters: { type: 'object', required: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] } }, {}).includes('…and 2 more'));
  check('a tool that checks its own arguments is left to it', argsProblem(tool('ask_user'), {}) === null && argsProblem(tool('next_step'), {}) === null);
  const mcp = { name: 'mcp__s__t', parameters: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] }, mcp: { server: 's' } };
  check("an MCP tool's arguments go to its server as they are", argsProblem(mcp, {}) === null && tidyCall(raw('mcp__s__t', { n: '1' }), [mcp]).function.arguments === '{"n":"1"}');
  // Every built-in tool's schema is one the check reads: a call that fits it is never refused
  const sample = (s) => (s.enum ? s.enum[0] : s.type === 'array' ? [sample(s.items ?? { type: 'string' })] : s.type === 'object' ? Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, sample(v)])) : s.type === 'boolean' ? true : s.type === 'integer' || s.type === 'number' ? 1 : 'x');
  const refused = [...new Set([...tools, ...allTools('plan')])].filter((t) => argsProblem(t, sample(t.parameters)) !== null || !same(tidyArgs(t, sample(t.parameters)), sample(t.parameters)));
  check('a full call of every built-in tool passes unchanged', refused.length === 0, refused.map((t) => t.name));

  // ---------- Through the agent ----------
  const mock = await startMock();
  const { state } = mock;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-args-'));
  const work = path.join(tmp, 'work');
  fs.mkdirSync(work);
  process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'home-config');
  let config = testConfig({
    provider: 'portkey',
    portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock' },
    workingDirectory: work, permissionMode: 'bypass', maxTurns: 12, autoTitles: false, autoCompact: false,
    permissions: { deny: ['Write(secret.txt)'], ask: [], allow: [] },
  });
  const app = createApp({
    userData: tmp,
    appRoot: projectDir,
    loadConfig: () => config,
    saveConfig: (c) => (config = c),
    browser: () => ({ navigate: async () => '' }),
    artifacts: new ArtifactStore({ root: path.join(tmp, 'artifacts'), rendererDir: path.join(projectDir, 'dist/renderer') }),
  });
  const rt = app.runtime;
  const id = rt.foregroundId();
  const run = async (name, args) => {
    state.replies.push({ content: '', toolCalls: [{ id: `call_${Math.random()}`, name, args }] }, { content: 'Done.' });
    rt.send(id, `call ${name}`);
    await waitFor(() => !rt.isRunning(id), 15000, 'the run to end');
    return toTranscript(rt.get(id)).filter((i) => i.role === 'tool').at(-1);
  };
  const file = path.join(work, 'keep.txt');
  fs.writeFileSync(file, 'worth keeping\n');

  let row = await run('write_file', { path: 'keep.txt' });
  check('write_file without content: refused, the file is untouched', row.ok === false && /content is missing/.test(row.result) && fs.readFileSync(file, 'utf8') === 'worth keeping\n', row);
  row = await run('write_file', { content: 'x' });
  check('write_file without a path: refused, no file called undefined', row.ok === false && /path is missing/.test(row.result) && !fs.existsSync(path.join(work, 'undefined')), row);
  row = await run('Read', { file_path: 'keep.txt', limit: '5' });
  check("Claude Code's names run this app's tool, stored under its name", row.ok && row.name === 'read_file' && /worth keeping/.test(row.result), row);
  row = await run('edit_file', { path: 'keep.txt', old_string: 'worth ' });
  check('edit_file without new_string: refused, nothing deleted', row.ok === false && /new_string is missing/.test(row.result) && fs.readFileSync(file, 'utf8') === 'worth keeping\n', row);
  row = await run('edit_file', { path: 'keep.txt', old_string: 'worth ', new_string: '' });
  check('… and with an empty one the text goes', row.ok && fs.readFileSync(file, 'utf8') === 'keeping\n', row);
  row = await run('Write', { file_path: 'secret.txt', content: 'x' });
  check('a deny rule judges the call as mended', row.ok === false && !fs.existsSync(path.join(work, 'secret.txt')), row);
  const lastSent = state.requests.at(-1).payload.messages.filter((m) => m.role === 'assistant' && m.tool_calls).at(-1).tool_calls[0].function;
  check('the history holds the call that ran', lastSent.name === 'write_file' && JSON.parse(lastSent.arguments).path === 'secret.txt', lastSent);

  await mock.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
