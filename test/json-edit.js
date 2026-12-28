// A JSON file somebody writes by hand, changed by the app (src/main/platform/json-edit.ts, json-file.ts): only the lines of
// what changed differ, whatever the indent, the line ends, a byte order mark, a long number or a member named twice; and
// what is refused, with nothing written.
// Run: npm run build && node test/json-edit.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { changeJson } = require(path.join(projectDir, 'dist/main/platform/json-edit.js'));
const { editJsonFile, parseJson } = require(path.join(projectDir, 'dist/main/platform/json-file.js'));
const { check, done } = require('./support/check.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-json-edit-')));
const raw = `{
    "maxTurns": 5,
    "permissions": { "deny": ["Read(./.env)", "Bash(rm:*)"] },

    "note": "K\\u00fcche",
    "big": 12345678901234567890,
    "hooks": {
        "PreToolUse": [
            {
                "matcher": "Bash",
                "owner": "security",
                "hooks": [{ "type": "command", "command": "./a.sh" }]
            }
        ]
    },
    "off": {}
}
`;
/** The lines of `b` that are not in `a`, and those of `a` that are not in `b` */
const diff = (a, b) => {
  const [x, y] = [a.split('\n'), b.split('\n')];
  return { new: y.filter((l) => !x.includes(l)), gone: x.filter((l) => !y.includes(l)) };
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------- 1. The text ----------
check('1: nothing changed, nothing written', changeJson(raw, () => {}) === raw && changeJson(raw, (d) => (d.maxTurns = 5)) === raw);
let out = changeJson(raw, (d) => (d.maxTurns = 6));
check('1: one value is one line', same(diff(raw, out), { new: ['    "maxTurns": 6,'], gone: ['    "maxTurns": 5,'] }), diff(raw, out));
out = changeJson(raw, (d) => d.hooks.PreToolUse[0].hooks.push({ type: 'command', command: './b.sh' }));
check('1: one more in a list on one line is that line', diff(raw, out).new.length === 1 && /^ {16}"hooks": \[\{ "type".*, \{"type":"command","command":".\/b.sh"\}\]$/.test(diff(raw, out).new[0]) && parseJson(out).hooks.PreToolUse[0].hooks.length === 2, diff(raw, out));
out = changeJson(raw, (d) => (d.hooks.Stop = [{ hooks: [] }]));
check('1: one more in an object comes last in it, with the indent of the file', out.includes('        ],\n        "Stop": [\n            {\n                "hooks": []\n            }\n        ]\n    },'), out);
out = changeJson(raw, (d) => (d.off.x = 1));
check('1: … in an empty one too', out.includes('    "off": {\n        "x": 1\n    }\n}\n'), out);
out = changeJson(raw, (d) => (delete d.off, delete d.maxTurns));
check('1: the last and the first go with their commas', same(diff(raw, out), { new: ['    }'], gone: ['    "maxTurns": 5,', '    },', '    "off": {}'] }) && out.startsWith('{\n    "permissions"') && parseJson(out).big, diff(raw, out));
out = changeJson(raw, (d) => (d.permissions.deny = ['Bash(rm:*)', 'WebFetch']));
check('1: a list set anew keeps what it still says', out.includes('{ "deny": ["Bash(rm:*)", "WebFetch"] }'), out);
out = changeJson(raw, (d) => (delete d.permissions, delete d.note, delete d.hooks, delete d.off));
check('1: a number of twenty digits stays', out.includes('12345678901234567890'), out);
check('1: tabs, Windows line ends and a byte order mark stay', changeJson('\uFEFF{\r\n\t"a": 1\r\n}\r\n', (d) => (d.b = { c: 2 })) === '\uFEFF{\r\n\t"a": 1,\r\n\t"b": {\r\n\t\t"c": 2\r\n\t}\r\n}\r\n');
check('1: a file in one line stays one, with no newline it did not have', changeJson('{"a":1}', (d) => (d.b = [1])) === '{"a":1,"b":[1]}' && changeJson('{ "a": 1, "b": 2 }\n', (d) => delete d.a) === '{ "b": 2 }\n');
check('1: an empty file and {} become a file with lines', changeJson('', (d) => (d.a = 1)) === '{\n  "a": 1\n}\n' && changeJson('{}\n', (d) => (d.a = 1)) === '{\n  "a": 1\n}\n');
check('1: of a member named twice the last counts, and one of them is left', changeJson('{"a":1,"a":2,"b":3}', (d) => (d.a = 4)) === '{"a":4,"b":3}');
check('1: a name like __proto__ is a name', same(Object.keys(parseJson(changeJson('{"__proto__": {"a": 1}}', (d) => (d.b = 2)))), ['__proto__', 'b']));

// ---------- 2. Any change to any file says what it has to, and leaves the rest ----------
let seed = 7;
const some = (n) => (seed = (seed * 48271) % 2147483647) % n;
const value = (deep) => [() => some(100), () => `s"\\\n${some(9)}`, () => null, () => true, () => Array.from({ length: some(4) }, () => value(deep + 1)), () => Object.fromEntries(Array.from({ length: some(4) }, () => [`k${some(6)}`, value(deep + 1)]))][some(deep > 3 ? 4 : 6)]();
const change = (v, deep) => {
  if (Array.isArray(v)) {
    const k = some(4);
    if (k < 2) v.splice(some(v.length + 1), k, value(deep));
    for (const x of v) if (some(2)) change(x, deep + 1);
  } else if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) [() => delete v[k], () => (v[k] = value(deep))][some(6)]?.() ?? change(v[k], deep + 1);
    if (!some(3)) v[`n${some(9)}`] = value(deep);
  }
};
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const wrong = [];
for (let i = 0; i < 4000; i++) {
  const from = JSON.stringify({ keep: 1e21, a: value(0), b: value(0), c: value(0) }, null, [undefined, 2, '\t', 4][some(4)]).replace('1e+21', '1000000000000000000000');
  let want;
  const to = changeJson(from, (d) => {
    for (const k of ['a', 'b', 'c']) change((d[k] = d[k] ?? {}), 0);
    want = JSON.stringify(sorted(d));
  });
  if (JSON.stringify(sorted(JSON.parse(to))) !== want || !to.includes('1000000000000000000000')) wrong.push({ from, to, want });
}
check('2: 4000 changes', wrong.length === 0, wrong[0]);

// ---------- 3. The file ----------
const write = (name, data, mode) => {
  const file = path.join(tmp, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  if (mode) fs.chmodSync(file, mode);
  return file;
};
const modeOf = (f) => (fs.statSync(f).mode & 0o777).toString(8);
const refusal = (file, o = {}) => {
  try {
    editJsonFile(file, (d) => (d.a = 1), { what: 'It', ...o });
    return '';
  } catch (err) {
    return err.message;
  }
};
const own = write('p/own.json', raw, 0o664);
const got = editJsonFile(own, (d) => (d.maxTurns = 9), { what: 'It' });
check('3: its mode stays, and the text before and after comes back', modeOf(own) === '664' && got.was === raw && got.now === fs.readFileSync(own, 'utf8') && got.now.includes('"maxTurns": 9'), modeOf(own));
editJsonFile(own, (d) => (d.maxTurns = 9), { what: 'It', mode: 0o600 });
check('3: … or becomes the one it has to have', modeOf(own) === '600');
const outside = write('else/x.json', '{"name": "somebody else"}');
const link = path.join(tmp, 'p/link.json');
fs.symlinkSync(outside, link);
check('3: a link out of the project is refused, what it leads to stays', /link to a file outside this project/.test(refusal(link, { within: path.join(tmp, 'p') })) && fs.readFileSync(outside, 'utf8') === '{"name": "somebody else"}');
fs.symlinkSync(path.dirname(outside), path.join(tmp, 'p/folder'));
check('3: … a folder that is a link out of it too, and for a file that is not there yet', /outside this project/.test(refusal(path.join(tmp, 'p/folder/new.json'), { within: path.join(tmp, 'p') })) && !fs.existsSync(path.join(tmp, 'else/new.json')));
fs.symlinkSync(own, path.join(tmp, 'p/inside.json'));
check('3: a link within it is followed and stays one', refusal(path.join(tmp, 'p/inside.json'), { within: path.join(tmp, 'p') }) === '' && fs.lstatSync(path.join(tmp, 'p/inside.json')).isSymbolicLink() && parseJson(fs.readFileSync(own, 'utf8')).a === 1);
const old = write('p/old.json', Buffer.from('{"note": "Gr\u00fc\u00dfe"}', 'latin1'));
check('3: one that is not UTF-8 is left alone, and it is said', /^It is not saved as UTF-8/.test(refusal(old)) && fs.readFileSync(old).equals(Buffer.from('{"note": "Gr\u00fc\u00dfe"}', 'latin1')), refusal(old));
check('3: … as is one with comments, and a list', /not valid JSON/.test(refusal(write('p/c.json', '{\n  // mine\n  "a": 2\n}'))) && /must hold a JSON object/.test(refusal(write('p/l.json', '[1]'))));

// ---------- 4. A project's .mcp.json, and a form of another project ----------
const { writeProjectServers } = require(path.join(projectDir, 'dist/main/mcp/config.js'));
const { mustBeHere } = require(path.join(projectDir, 'dist/main/platform/worktree-path.js'));
const servers = '{\n\t"mcpServers": {\n\t\t"docs": { "command": "npx", "args": ["-y", "docs"] }\n\t},\n\t"note": "ours"\n}\n';
const theirs = path.dirname(write('customer/.mcp.json', servers));
writeProjectServers(theirs, (map) => (map.git = { command: 'uvx' }));
check("4: a server added to a project's .mcp.json adds its lines", same(diff(servers, fs.readFileSync(path.join(theirs, '.mcp.json'), 'utf8')), { new: ['\t\t"docs": { "command": "npx", "args": ["-y", "docs"] },', '\t\t"git": {', '\t\t\t"command": "uvx"', '\t\t}'], gone: ['\t\t"docs": { "command": "npx", "args": ["-y", "docs"] }'] }), diff(servers, fs.readFileSync(path.join(theirs, '.mcp.json'), 'utf8')));
const refused = (named, here) => {
  try {
    mustBeHere(named, here);
    return '';
  } catch (err) {
    return err.message;
  }
};
fs.mkdirSync(path.join(theirs, '.claude/worktrees/fix'), { recursive: true });
check('4: what is only written for the project on screen is refused for another, by its name', /^This form is for customer, .* Nothing was written/.test(refused(theirs, tmp)) && refused(theirs, theirs) === '' && refused(undefined, tmp) === '' && refused(path.join(theirs, '.claude/worktrees/fix'), theirs) === '');

fs.rmSync(tmp, { recursive: true, force: true });
done();
