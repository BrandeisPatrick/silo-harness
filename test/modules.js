// The module boundaries of src (docs/research/module-map-2026-11-22.md §5), read from the source with TypeScript's own
// scanner: main and renderer never import each other, preload imports only shared and electron, shared only shared
// (1); src/shared declares types only (2); an import into another module goes through its front door, index.ts (or its
// setup.ts, from an entry or a setup file), and a front door only re-exports by name (3); a value import points up the
// module order (4); no cycle runs through the value imports of main or of renderer (5); src/main's top level holds only
// its entries and its modules (6); no file outgrows its line budget and no budget sits 100 or more lines above its file
// (7); nothing the silo command loads reaches electron through a static value import (8); every dist path in test/,
// scripts/ and bin/ names a file src still has (9); every path.join(__dirname, …) in src/main names a file the build made
// (10); every name bin/, scripts/, test/support/ and test/live/fixtures/ read from a built module is a value its source
// exports (11: plain JavaScript the compiler never sees, where a barrel or a split that drops a name gives undefined).
// Checks 3, 4 and 6 hold for all of src/main; in src/renderer they hold for the modules in RENDERER_MOVED (each
// R-stage adds the module it moves), and 6 checks the renderer's top-level files once every module has moved.
// Run: npm run build && node test/modules.js
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done } = require('./support/check.js');

// The order of the modules (§2): each may value-import only the modules on lines above its own
const MAIN_ORDER = [['platform'], ['machines', 'office'], ['permissions'], ['tools'], ['hooks', 'workspace', 'mcp', 'outputs', 'browser'], ['config'], ['sessions'], ['providers', 'web'], ['agent'], ['remote', 'mods', 'parts'], ['app'], ['history', 'subagents', 'dreaming', 'schedules', 'editors', 'flows', 'spaces', 'records', 'cases'], ['plugins']];
/** Above the kit, below renderer.ts */
const RENDERER_ORDER = ['widgets', 'composer', 'mcp', 'tool-calls', 'transcript', 'bars', 'flows', 'side-pane', 'sessions', 'mods', 'settings', 'pages', 'palette'];
/** The renderer modules moved into their folders so far: checks 3, 4 and 6 hold for these (each R-stage adds its module) */
const RENDERER_MOVED = ['widgets', 'composer', 'mcp', 'tool-calls', 'transcript', 'bars', 'flows', 'side-pane', 'sessions', 'mods', 'settings', 'pages', 'palette'];
/** src/renderer's top level besides *.css and index.html: the kit (each file its own front door) and the two entries */
const KIT = ['dom.ts', 'icons.ts', 'highlight.ts', 'markdown.ts', 'rpc.ts', 'bus.ts', 'home.ts', 'xterm-globals.d.ts'];
const ENTRY = ['renderer.ts', 'artifact-viewer.ts'];
/** src/main's entries: the app, one run without the window (silo run), an editor's panel (silo acp), and what the last two share */
const MAIN_ENTRY = ['index.ts', 'run.ts', 'acp.ts', 'headless.ts', 'cases-run.ts', 'case-try.ts'];
/** The entry's first imports, run before anything reads config or a data folder */
const LAUNCH_SIDE_EFFECT = ['config/space-at-launch.ts', 'config/carry-over.ts', 'config/reset-at-launch.ts'];
/** One-line re-exports left at src/main's top level while a stage is half done; empty when the migration ends */
const SHIMS = [];
/** src/shared files that still import ./types: the type cycle SH1 breaks by splitting types.ts; empty after it */
const SHARED_TYPES_IMPORTERS = [];
/** Check 11: files that use a built module in a way the check cannot follow (a computed member, the module passed on), and why */
const UNFOLLOWED_READERS = { 'test/support/broken-reader.js': 'the test names the functions that are to throw; one that is not there is an error of its own' };
const BUDGET_DEFAULT = 800;
/** Lines, for the files over the default; they ratchet down as the splits land */
const BUDGETS = {
  'main/agent/agent.ts': 1350,
  'renderer/renderer.ts': 1700,
  'renderer/mods/mods-host.ts': 1750,
  'renderer/side-pane/terminal.ts': 1350,
  'main/browser/controller.ts': 1200,
  'main/mcp/manager.ts': 950,
  'renderer/mcp/mcp.ts': 850,
  'main/agent/perf.ts': 850,
  'renderer/side-pane/side-pane.ts': 850,
  'renderer/settings/mods-section.ts': 850,
  'renderer/tool-calls/tool-card.ts': 700,
};

const SRC = path.join(projectDir, 'src');
const rel = (f) => path.relative(projectDir, f);
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
/** Lines as wc -l counts them */
const lineCount = (text) => text.split('\n').length - 1;
const sideOf = (f) => (f === path.join(SRC, 'preload.ts') ? 'preload' : path.relative(SRC, f).split(path.sep)[0]);
/** One ok line for a rule that holds, or one FAIL line per problem */
function rule(label, problems) {
  if (!problems.length) check(label, true);
  for (const p of problems) check(label, false, p);
}

/** Every token of a file, comments and white space skipped; a template literal's text and a regular expression stay one token each */
function tokenize(scan, K, text) {
  const toks = [];
  const stack = []; // '{', '(' and '[' still open, and '${' for a template substitution
  let line = 1;
  let at = 0;
  scan.setText(text);
  for (let kind = scan.scan(); kind !== K.EOF; kind = scan.scan()) {
    let t = scan.getTokenText();
    const prev = toks[toks.length - 1];
    if (t === '}' && stack[stack.length - 1] === '${') {
      kind = scan.reScanTemplateToken(false);
      t = scan.getTokenText();
      if (kind === K.TAIL) stack.pop();
    } else if ((t === '/' || t === '/=') && !(prev && (prev.value || /^[\w$]/.test(prev.t) && !REGEX_AFTER.has(prev.t)))) {
      kind = scan.reScanSlashToken();
      t = scan.getTokenText();
    }
    const start = scan.getTokenStart();
    for (; at < start; at++) if (text.charCodeAt(at) === 10) line++;
    const tok = { t, k: kind, line, nl: scan.hasPrecedingLineBreak(), depth: stack.length };
    if (kind === K.STRING || kind === K.NOSUB) tok.str = scan.getTokenValue();
    // What can end an expression: a slash after it divides
    tok.value = kind === K.STRING || kind === K.NOSUB || kind === K.TAIL || kind === K.REGEX || t === ')' || t === ']' || t === '}';
    if (t === '{' || t === '(' || t === '[') stack.push(t);
    else if (t === '}' || t === ')' || t === ']') stack.pop();
    else if (kind === K.HEAD) stack.push('${');
    toks.push(tok);
  }
  return toks;
}
/** Words after which a slash starts a regular expression */
const REGEX_AFTER = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'instanceof', 'new', 'delete', 'void', 'throw', 'yield', 'await']);

/** A braced list's elements, each a list of tokens (a nested pattern stays in its element); `i` is the '{' */
function bracedNames(toks, i) {
  const names = [[]];
  const d = toks[i].depth + 1;
  for (i++; i < toks.length && !(toks[i].t === '}' && toks[i].depth === d); i++) {
    if (toks[i].t === ',' && toks[i].depth === d) names.push([]);
    else names[names.length - 1].push(toks[i]);
  }
  return { names: names.filter((n) => n.length), end: i };
}
const typeName = (n) => n[0].t === 'type' && n.length > 1 && !(n[1].t === 'as' && n.length === 3);

/** Each import and export … from: {spec, typeOnly, line, dynamic, bare (import 'x', for its side effects)} */
function importsOf(toks, K) {
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const next = toks[i + 1];
    if (!next || (t.t !== 'import' && t.t !== 'export') || toks[i - 1]?.t === '.' || next.t === '.') continue;
    if (t.t === 'import' && next.t === '(') {
      // A type: typeof import('x'), or import('x').Name (a promise's .then is not a type)
      const member = toks[i + 3]?.t === ')' && toks[i + 4]?.t === '.' && !['then', 'catch', 'finally'].includes(toks[i + 5]?.t);
      if (toks[i + 2]?.k === K.STRING) out.push({ spec: toks[i + 2].str, typeOnly: toks[i - 1]?.t === 'typeof' || member, line: t.line, dynamic: true });
      continue;
    }
    if (t.t === 'import' && next.k === K.STRING) {
      out.push({ spec: next.str, typeOnly: false, line: t.line, dynamic: false, bare: true });
      continue;
    }
    // import … from 'x' and export {…}/* from 'x': walk to the specifier
    let typeOnly = next.t === 'type' && toks[i + 2]?.t !== 'from' && toks[i + 2]?.t !== ',';
    let j = typeOnly ? i + 2 : i + 1;
    if (t.t === 'export' ? toks[j].t !== '{' && toks[j].t !== '*' : !/^[{*\w$]/.test(toks[j].t)) continue; // export const …, an object's import: key
    let names = null;
    let other = false; // a default or namespace import
    for (; j < toks.length && toks[j].t !== 'from'; j++) {
      if (toks[j].t === '{') {
        ({ names, end: j } = bracedNames(toks, j));
        if (toks[j + 1]?.t !== 'from') break; // export { a, b } of local names
      } else if (toks[j].t === ';' || toks[j].t === '=') break;
      else if (toks[j].t !== ',') other = true;
    }
    if (toks[j]?.t !== 'from' || toks[j + 1]?.k !== K.STRING) continue;
    if (!typeOnly) typeOnly = !other && !!names && names.length > 0 && names.every(typeName);
    out.push({ spec: toks[j + 1].str, typeOnly, line: t.line, dynamic: false });
    i = j + 1;
  }
  return out;
}

/** The first token of each top-level statement: after a ';' or a block's '}' at depth 0, or a declaration word opening a line */
function statementStarts(toks) {
  const starts = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const prev = toks[i - 1];
    if (t.depth !== 0 || t.t === ';') continue;
    if (!prev || (prev.t === ';' && prev.depth === 0) || (prev.t === '}' && prev.depth === 1 && t.nl && !CONTINUES.has(t.t)) || (t.nl && DECLARES.has(t.t))) starts.push(i);
  }
  return starts;
}
const CONTINUES = new Set(['|', '&', '.', '?.', ',', '=', '=>', '?', ':', '[', '(', 'as', 'extends', 'satisfies']);
const DECLARES = new Set(['import', 'export', 'const', 'let', 'var', 'function', 'class', 'enum', 'interface', 'type', 'declare', 'namespace', 'abstract', 'async']);

const isName = (t) => /^[A-Za-z_$][\w$]*$/.test(t ?? '');
/** The names a src file exports as values: declared with export, or exported by name from a value it declares or imports */
function valueExports(file, info, memo = new Map()) {
  if (memo.has(file)) return memo.get(file);
  const names = new Set();
  memo.set(file, names);
  const toks = info.get(file)?.toks ?? [];
  const values = new Map(); // a top-level value: true when declared here, [file, name] when imported (file null: a package)
  const lists = []; // export { … } [from …]: [elements, the file it names or undefined]
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i].t;
    if (toks[i].depth !== 0 || toks[i - 1]?.t === '.') continue;
    if (t === 'import' && toks[i + 1].t !== '(' && !(toks[i + 1].t === 'type' && !['from', ','].includes(toks[i + 2].t))) {
      let j = i + 1;
      const bound = [];
      for (; j < toks.length && toks[j].t !== 'from' && toks[j].str === undefined; j++) {
        if (toks[j].t === '{') {
          const b = bracedNames(toks, j);
          for (const n of b.names) if (!typeName(n)) bound.push([n[n.length - 1].t, n[0].t]);
          j = b.end;
        } else if (isName(toks[j].t) && toks[j].t !== 'as') bound.push([toks[j].t, null]);
      }
      const from = toks[j].t === 'from' ? toks[j + 1] : toks[j];
      for (const [local, name] of bound) values.set(local, name ? [resolve(file, from.str), name] : true);
      i = j;
      continue;
    }
    let k = i - 1;
    while (['async', 'abstract'].includes(toks[k]?.t)) k--;
    const exported = toks[k]?.t === 'export';
    if (toks[k]?.t === 'declare' || (exported && toks[k - 1]?.t === 'declare')) continue;
    if (['function', 'class', 'enum', 'const', 'let', 'var'].includes(t)) {
      const name = toks[i + 1].t === '*' ? toks[i + 2].t : toks[i + 1].t;
      if (!isName(name) || name === 'enum') continue;
      values.set(name, true);
      if (exported) names.add(name);
    } else if (t === 'export' && toks[i + 1].t === '{') {
      const b = bracedNames(toks, i + 1);
      const from = toks[b.end + 1]?.t === 'from' ? resolve(file, toks[b.end + 2].str) : undefined;
      lists.push([b.names.filter((n) => !typeName(n)), from]);
    }
  }
  for (const [items, from] of lists) {
    for (const n of items) {
      const [name, as] = [n[0].t, n[n.length - 1].t];
      const v = from === undefined ? values.get(name) : [from, name];
      if (v === true || (Array.isArray(v) && (v[0] === null || valueExports(v[0], info, memo).has(v[1])))) names.add(as);
    }
  }
  return names;
}

/**
 * The built modules a plain JavaScript file requires (dist/main/… or dist/renderer/…, by a literal path, a path.join,
 * a constant made with one, or a one-argument helper such as dist() or load()) and what it reads from each: the
 * names it destructures, a member on the call, and members on the variable the module was bound to. A use the
 * check cannot follow comes back as { unfollowed }.
 */
function readsOf(toks) {
  const consts = new Map();
  /** The path an expression at `i` builds, as segments: strings, '?' (unknown) and { param } (a name), and its last token */
  const segsAt = (i) => {
    const split = (s) => s.split('/').filter(Boolean);
    if (toks[i]?.str !== undefined) return { segs: split(toks[i].str), end: i };
    if (consts.has(toks[i]?.t) && toks[i - 1]?.t !== '.') return { segs: consts.get(toks[i].t), end: i };
    if (toks[i]?.t !== 'path' || toks[i + 1]?.t !== '.' || !['join', 'resolve'].includes(toks[i + 2]?.t) || toks[i + 3]?.t !== '(') return null;
    const d = toks[i + 3].depth + 1;
    const args = [[]];
    let j = i + 4;
    for (; j < toks.length && !(toks[j].t === ')' && toks[j].depth === d); j++) {
      if (toks[j].t === ',' && toks[j].depth === d) args.push([]);
      else args[args.length - 1].push(toks[j]);
    }
    const segs = args.filter((a) => a.length).flatMap((a) => (a.length !== 1 ? ['?'] : a[0].str !== undefined ? split(a[0].str) : consts.has(a[0].t) ? consts.get(a[0].t) : isName(a[0].t) ? [{ param: a[0].t }] : ['?']));
    return { segs, end: j };
  };
  /** 'main/x.js', or { base, param } for a helper's require, or null when the path is not a built module's */
  const distOf = (segs) => {
    const at = segs.findIndex((s, n) => s === 'dist' && (segs[n + 1] === 'main' || segs[n + 1] === 'renderer'));
    if (at < 0) return null;
    const rest = segs.slice(at + 1);
    const last = rest[rest.length - 1];
    if (rest.slice(0, -1).some((s) => typeof s !== 'string')) return null;
    if (typeof last === 'object' && last.param) return { base: rest.slice(0, -1).join('/'), param: last.param };
    return typeof last === 'string' && last.endsWith('.js') ? rest.join('/') : null;
  };
  // A name given a path (const DIST = path.join(…), or a parameter's default): its segments wherever it is used
  toks.forEach((t, i) => {
    if (!isName(t.t) || toks[i + 1]?.t !== '=' || toks[i - 1]?.t === '.') return;
    const p = segsAt(i + 2);
    if (p && p.segs.includes('dist')) consts.set(t.t, p.segs);
  });
  const helpers = new Map();
  const found = []; // [start, end, dist path, line]
  const out = [];
  toks.forEach((t, i) => {
    if (t.t !== 'require' || toks[i + 1]?.t !== '(' || toks[i - 1]?.t === '.') return;
    const p = segsAt(i + 2);
    const dist = p && distOf(p.segs);
    if (!dist) return;
    if (typeof dist === 'string') return found.push([i, p.end + 1, dist, t.line]);
    // A helper: const NAME = (p) => require(…p) or function NAME(p) { … require(…p) … }
    for (let j = i - 1; j >= Math.max(0, i - 30); j--) {
      const name = toks[j].t === 'function' ? toks[j + 1].t : toks[j].t === '=' ? toks[j - 1].t : null;
      const param = toks[j].t === 'function' ? toks[j + 3]?.t : toks[j + 1]?.t === '(' ? toks[j + 2]?.t : toks[j + 1]?.t;
      if (name && param === dist.param && isName(name)) return helpers.set(name, dist.base);
    }
    out.push({ line: t.line, dist: `${dist.base}/…`, unfollowed: true });
  });
  toks.forEach((t, i) => {
    if (!helpers.has(t.t) || toks[i - 1]?.t === '.' || toks[i - 1]?.t === 'function' || toks[i + 1]?.t !== '(') return;
    if (toks[i + 2]?.str !== undefined && toks[i + 3]?.t === ')') found.push([i, i + 3, `${helpers.get(t.t)}/${toks[i + 2].str}`, t.line]);
    else out.push({ line: t.line, dist: `${helpers.get(t.t)}/…`, unfollowed: true });
  });
  const member = (u) => ((toks[u + 1]?.t === '.' || toks[u + 1]?.t === '?.') && isName(toks[u + 2]?.t) ? toks[u + 2].t : null);
  for (const [s, e, dist, line] of found) {
    const read = (name, at) => out.push({ dist, name, line: at });
    const before = toks[s - 1];
    if (member(e)) read(member(e), line);
    else if (before?.t === '=' && toks[s - 2]?.t === '}') {
      const close = s - 2;
      let open = close - 1;
      while (open > 0 && !(toks[open].t === '{' && toks[open].depth === toks[close].depth - 1)) open--;
      for (const n of bracedNames(toks, open).names) n[0].t === '...' ? out.push({ dist, line, unfollowed: true }) : read(n[0].t, line);
    } else if (before?.t === '=' && isName(toks[s - 2]?.t) && toks[s - 3]?.t !== '.') {
      const name = toks[s - 2].t;
      const decl = ['const', 'let', 'var'].includes(toks[s - 3]?.t);
      let end = toks.length;
      if (decl) for (end = e + 1; end < toks.length && toks[end].depth >= toks[s - 3].depth; end++);
      for (let u = decl ? e + 1 : 0; u < end; u++) {
        if (toks[u].t !== name || u === s - 2 || toks[u - 1]?.t === '.' || toks[u - 1]?.t === '?.') continue;
        let back = u - 1;
        while (toks[back]?.t === ',' && isName(toks[back - 1]?.t)) back -= 2;
        if (member(u)) read(member(u), toks[u].line);
        else if (toks[u + 1]?.t === '=' || ['let', 'var', 'const'].includes(toks[back]?.t) || (toks[u + 1]?.t === ':' && ['{', ','].includes(toks[u - 1]?.t))) continue;
        else out.push({ dist, line: toks[u].line, unfollowed: true });
      }
    } else if (!(toks[s].nl || [';', '{', '}'].includes(before?.t)) || !(toks[e + 1] === undefined || toks[e + 1].t === ';' || toks[e + 1].nl)) out.push({ dist, line, unfollowed: true });
  }
  return out;
}

/** The src file a relative specifier names, or null */
function resolve(from, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(from), spec).replace(/\.js$/, '');
  return [`${base}.ts`, `${base}.d.ts`, path.join(base, 'index.ts')].find((f) => fs.existsSync(f)) ?? null;
}

/** A cycle in a graph (Map file → Set of files) as a path that ends where it starts, or null */
function findCycle(graph) {
  const state = new Map(); // 1 on the path, 2 done
  const trail = [];
  const visit = (f) => {
    state.set(f, 1);
    trail.push(f);
    for (const g of graph.get(f) ?? []) {
      if (state.get(g) === 1) return [...trail.slice(trail.indexOf(g)), g];
      if (!state.has(g)) {
        const c = visit(g);
        if (c) return c;
      }
    }
    trail.pop();
    state.set(f, 2);
    return null;
  };
  for (const f of graph.keys()) if (!state.has(f)) {
    const c = visit(f);
    if (c) return c;
  }
  return null;
}

(async () => {
  const { createScanner } = await import(pathToFileURL(require.resolve('typescript/unstable/ast/scanner', { paths: [projectDir] })).href);
  const scan = createScanner(true);
  // The kinds this test tells apart, read off the scanner itself (its SyntaxKind enum is not exported)
  const kindOf = (text, rescan) => {
    scan.setText(text);
    let k = scan.scan();
    while (rescan && scan.getTokenText() !== '}') k = scan.scan();
    return rescan ? scan.reScanTemplateToken(false) : k;
  };
  const K = { EOF: kindOf(''), STRING: kindOf("'x'"), NOSUB: kindOf('`x`'), HEAD: kindOf('`${'), TAIL: kindOf('`${a}`', true), REGEX: (scan.setText('/x/'), scan.scan(), scan.reScanSlashToken()) };

  const files = walk(SRC).filter((f) => f.endsWith('.ts'));
  const info = new Map();
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    const toks = tokenize(scan, K, text);
    info.set(f, { text, toks, imports: importsOf(toks, K).map((im) => ({ ...im, target: resolve(f, im.spec) })) });
  }
  check('the scanner reads every src file', files.length > 200 && [...info.values()].every((x) => x.toks.length > 0), files.length);
  const entry = info.get(path.join(SRC, 'main', 'index.ts')).imports;
  check('… and finds its imports, value and type', entry.some((im) => im.spec === './permissions' && !im.typeOnly) && entry.some((im) => im.typeOnly), entry.length);

  // 1. Sides stay apart
  const sides = [];
  for (const [f, { imports }] of info) {
    const side = sideOf(f);
    for (const im of imports) {
      const to = im.target ? sideOf(im.target) : null;
      const where = `${rel(f)}:${im.line} imports '${im.spec}'`;
      if ((side === 'main' && to === 'renderer') || (side === 'renderer' && to === 'main')) sides.push(where);
      if (side === 'preload' && to !== 'shared' && im.spec !== 'electron') sides.push(where);
      if (side === 'shared' && to !== 'shared') sides.push(where);
      if (side === 'shared' && im.target === path.join(SRC, 'shared', 'types.ts') && !SHARED_TYPES_IMPORTERS.includes(path.basename(f))) sides.push(`${where}: shared files take types from the file that declares them`);
    }
  }
  for (const name of SHARED_TYPES_IMPORTERS) {
    const own = info.get(path.join(SRC, 'shared', name));
    if (!own?.imports.some((im) => im.target === path.join(SRC, 'shared', 'types.ts'))) sides.push(`src/shared/${name} no longer imports ./types: drop it from SHARED_TYPES_IMPORTERS`);
  }
  rule('1: main and renderer never import each other; preload imports only shared and electron, shared only shared', sides);

  // 2. Shared is types only
  const values = [];
  for (const [f, { toks }] of info) {
    if (sideOf(f) !== 'shared') continue;
    for (const i of statementStarts(toks)) {
      const [a, b] = [toks[i].t, toks[i + 1]?.t];
      const ok = a === 'interface' || a === 'type' || a === 'declare' || (a === 'import' && b === 'type') || (a === 'export' && ['type', 'interface', 'declare'].includes(b));
      if (!ok) values.push(`${rel(f)}:${toks[i].line} ${toks.slice(i, i + 3).map((x) => x.t).join(' ')} …`);
    }
  }
  rule('2: every top-level statement in src/shared is import type, export type, interface, type or declare', values);

  // Where a file sits: in a module ({ side, module, file }, file the path inside the module's folder), in the
  // renderer's kit, an entry (src/main/index.ts, src/main/run.ts, renderer.ts, artifact-viewer.ts), or nowhere yet (null)
  const MAIN = path.join(SRC, 'main');
  const RENDERER = path.join(SRC, 'renderer');
  const MAIN_MODULES = MAIN_ORDER.flat();
  function placeOf(f) {
    const side = sideOf(f);
    if (side !== 'main' && side !== 'renderer') return null;
    const parts = path.relative(path.join(SRC, side), f).split(path.sep);
    if (parts.length === 1) {
      if (side === 'main') return MAIN_ENTRY.includes(parts[0]) ? { side, node: 'entry' } : null;
      return KIT.includes(parts[0]) ? { side, node: 'kit' } : ENTRY.includes(parts[0]) ? { side, node: 'entry' } : null;
    }
    if (side === 'renderer' && !RENDERER_MOVED.includes(parts[0])) return null;
    return { side, module: parts[0], file: parts.slice(1).join('/') };
  }
  /** A module's setup.ts (main only): the wiring, which only an entry and other setup files import */
  const isSetup = (p) => p?.side === 'main' && p.file === 'setup.ts';
  const nameOf = (p) => (p.module ? (isSetup(p) ? `${p.module}/setup.ts` : `${p.module}/`) : p.node);

  // 3. Front doors
  const doors = [];
  for (const [f, { imports }] of info) {
    const from = placeOf(f);
    for (const im of imports) {
      const to = im.target && placeOf(im.target);
      if (!to?.module || to.side !== sideOf(f)) continue;
      const where = `${rel(f)}:${im.line} imports '${im.spec}'`;
      if (from?.module === to.module) {
        if (to.file === 'index.ts') doors.push(`${where}: its own module's front door (a file imports its siblings directly)`);
        continue;
      }
      if (to.file === 'index.ts') continue;
      if (to.file === 'setup.ts' && to.side === 'main' && (from?.node === 'entry' || isSetup(from))) continue;
      if (from?.node === 'entry' && to.side === 'main' && im.bare && LAUNCH_SIDE_EFFECT.includes(`${to.module}/${to.file}`)) continue;
      doors.push(`${where}: into ${to.module}/ through its front door, ${to.module}/index.ts${to.side === 'main' ? ' (or its setup.ts, from an entry or a setup file)' : ''}`);
    }
  }
  for (const [f, { toks }] of info) {
    const p = placeOf(f);
    if (!p?.module || p.file !== 'index.ts') continue;
    for (const i of statementStarts(toks)) {
      const j = toks[i].t === 'export' && toks[i + 1]?.t === 'type' ? i + 2 : i + 1;
      const close = toks[i].t === 'export' && toks[j]?.t === '{' ? bracedNames(toks, j).end : -1;
      const after = toks[close + 3];
      const named = close > 0 && toks[close + 1]?.t === 'from' && toks[close + 2]?.str?.startsWith('./') && (!after || after.t === ';' || after.nl);
      if (!named) doors.push(`${rel(f)}:${toks[i].line} ${toks.slice(i, i + 3).map((x) => x.t).join(' ')} …: a front door holds only export { … } from './…' lines`);
    }
  }
  rule(`3: an import into another module goes through its front door (or setup.ts from an entry or a setup file), and a front door only re-exports by name (src/renderer: ${RENDERER_MOVED.length} of ${RENDERER_ORDER.length} modules)`, doors);

  // 4. Direction: a value import points up the order. The entries and every main setup.ts sit above all modules (setup
  // files are not ordered among themselves; check 5 keeps them free of cycles); the renderer's kit sits below them all.
  const MAIN_RANK = new Map(MAIN_ORDER.flatMap((line, n) => line.map((m) => [m, n])));
  const RENDERER_RANK = new Map(RENDERER_ORDER.map((m, n) => [m, n + 1]));
  const rankOf = (p) => {
    if (!p) return null;
    if (p.node === 'entry') return Infinity;
    if (p.node === 'kit') return 0;
    if (isSetup(p)) return Number.MAX_SAFE_INTEGER;
    return (p.side === 'main' ? MAIN_RANK : RENDERER_RANK).get(p.module) ?? null;
  };
  const direction = [];
  for (const [f, { imports }] of info) {
    const from = placeOf(f);
    const a = rankOf(from);
    if (a === null) continue;
    for (const im of imports) {
      if (im.typeOnly || !im.target) continue;
      const to = placeOf(im.target);
      const b = rankOf(to);
      if (b === null || to.side !== from.side) continue;
      if (from.module && from.module === to.module && !isSetup(from) && !isSetup(to)) continue; // inside a module: check 5
      if ((isSetup(from) && isSetup(to)) || (from.node && from.node === to.node)) continue;
      if (b >= a) direction.push(`${rel(f)}:${im.line} imports '${im.spec}': ${nameOf(to)} is not above ${nameOf(from)} in the module order`);
    }
  }
  rule(`4: every value import points up the module order (src/renderer: ${RENDERER_MOVED.length} of ${RENDERER_ORDER.length} modules)`, direction);

  // 5. No cycles through value imports
  for (const side of ['main', 'renderer']) {
    const graph = new Map();
    for (const [f, { imports }] of info) {
      if (sideOf(f) !== side) continue;
      graph.set(f, new Set(imports.filter((im) => !im.typeOnly && !im.dynamic && im.target && sideOf(im.target) === side).map((im) => im.target)));
    }
    const cycle = findCycle(graph);
    rule(`5: no cycle through the value imports of src/${side}`, cycle ? [cycle.map((f) => path.relative(path.join(SRC, side), f)).join(' → ')] : []);
  }

  // 6. The top level is closed: src/main holds its entries, SHIMS and its modules' folders; src/renderer its kit, entries,
  // CSS, index.html and its modules' folders (its files are checked once every module has moved)
  const top = [];
  for (const e of fs.readdirSync(MAIN, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!MAIN_MODULES.includes(e.name)) top.push(`src/main/${e.name}/ is not a module in MAIN_ORDER`);
    } else if (!MAIN_ENTRY.includes(e.name) && !SHIMS.includes(e.name)) top.push(`src/main/${e.name}: src/main's top level holds only ${MAIN_ENTRY.join(', ')} and SHIMS; the file belongs in a module`);
  }
  for (const m of MAIN_MODULES) if (!fs.existsSync(path.join(MAIN, m))) top.push(`MAIN_ORDER names ${m}, which has no folder in src/main`);
  for (const name of SHIMS) if (!fs.existsSync(path.join(MAIN, name))) top.push(`SHIMS names ${name}, which is not in src/main: drop it`);
  const allMoved = RENDERER_ORDER.every((m) => RENDERER_MOVED.includes(m));
  for (const e of fs.readdirSync(RENDERER, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!RENDERER_ORDER.includes(e.name)) top.push(`src/renderer/${e.name}/ is not a module in RENDERER_ORDER`);
    } else if (allMoved && !(KIT.includes(e.name) || ENTRY.includes(e.name) || e.name.endsWith('.css') || e.name === 'index.html')) top.push(`src/renderer/${e.name}: src/renderer's top level holds only the kit, the entries, the CSS and index.html`);
  }
  for (const m of RENDERER_MOVED) if (!RENDERER_ORDER.includes(m) || !fs.existsSync(path.join(RENDERER, m))) top.push(`RENDERER_MOVED names ${m}, which is not a module folder in src/renderer`);
  rule(`6: src/main's top level holds only ${MAIN_ENTRY.join(' and ')} (SHIMS: ${SHIMS.length}) and its modules${allMoved ? ', src/renderer only its kit, entries, CSS and index.html' : `; src/renderer's files once all ${RENDERER_ORDER.length} modules have moved (${RENDERER_MOVED.length} so far)`}`, top);

  // 7. Line budgets
  const budgets = [];
  for (const [f, { text }] of info) {
    const key = path.relative(SRC, f).split(path.sep).join('/');
    const lines = lineCount(text);
    const budget = BUDGETS[key] ?? BUDGET_DEFAULT;
    if (lines > budget) budgets.push(`src/${key}: ${lines} lines, over its budget of ${budget}`);
    else if (key in BUDGETS && budget - lines >= 100) budgets.push(`src/${key}: ${lines} lines, ${budget - lines} under its budget of ${budget}: lower the budget to ${Math.ceil(lines / 50) * 50}`);
  }
  for (const key of Object.keys(BUDGETS)) if (!fs.existsSync(path.join(SRC, key))) budgets.push(`src/${key} has a budget but no file`);
  rule(`7: every src file within its line budget (${BUDGET_DEFAULT} unless BUDGETS says), and no budget 100 or more above its file`, budgets);

  // 8. The silo command stays free of electron: follow the static value imports (barrels included) of every built
  // module bin/silo.js and the files beside it load; a lazy require('electron') inside a function is not an import and is not followed
  const siloReads = fs.readdirSync(path.join(projectDir, 'bin')).filter((n) => n.endsWith('.js')).flatMap((n) => readsOf(tokenize(scan, K, fs.readFileSync(path.join(projectDir, 'bin', n), 'utf8'))));
  const siloStarts = [...new Set(siloReads.filter((r) => !r.unfollowed).map((r) => r.dist))].sort();
  const electron = [];
  const reached = new Set();
  const queue = siloStarts.map((d) => [path.join(SRC, d.replace(/\.js$/, '.ts')), [`dist/${d}`]]);
  while (queue.length) {
    const [f, trail] = queue.shift();
    if (reached.has(f)) continue;
    reached.add(f);
    for (const im of info.get(f)?.imports ?? []) {
      if (im.typeOnly || im.dynamic) continue;
      if (im.spec === 'electron') electron.push(`bin/silo.js loads ${[...trail, `${rel(f)}:${im.line}`].join(' → ')}, which imports 'electron'`);
      else if (im.target) queue.push([im.target, [...trail, rel(f)]]);
    }
  }
  rule(`8: the ${siloStarts.length} modules bin/silo.js loads (${siloStarts.join(', ')}; ${reached.size} src files through their static value imports) never import electron`, siloStarts.length ? electron : ['none found: the scanner missed them']);

  // 9. No stale dist paths in test/, scripts/ and bin/
  const stale = [];
  const distToSrc = (p) => path.join(SRC, p.replace(/\.js$/, '.ts'));
  for (const f of ['test', 'scripts', 'bin'].flatMap((d) => walk(path.join(projectDir, d)))) {
    if (!/(\.c?js|\.mjs|\.sh|\/silo)$/.test(f)) continue;
    fs.readFileSync(f, 'utf8').split('\n').forEach((text, n) => {
      const found = [
        ...[...text.matchAll(/\bdist\/((?:main|renderer|shared)\/[\w./-]+?\.js|preload\.js)\b/g)].map((m) => m[1]),
        // dist('…'): every suite's and script's dist() reads from dist/main
        ...[...text.matchAll(/\bdist\(\s*(['"`])([\w./-]+\.js)\1\s*\)/g)].map((m) => `main/${m[2]}`),
        // path.join(…, 'dist', 'main', …, '….js')
        ...[...text.matchAll(/'dist',\s*'(main|renderer|shared)'((?:,\s*'[\w.-]+')+)/g)].map((m) => [m[1], ...[...m[2].matchAll(/'([\w.-]+)'/g)].map((p) => p[1])].join('/')).filter((p) => p.endsWith('.js')),
      ];
      for (const p of found) if (!p.startsWith('renderer/vendor/') && !fs.existsSync(distToSrc(p))) stale.push(`${rel(f)}:${n + 1} dist/${p}: no src/${p.replace(/\.js$/, '.ts')}`);
    });
  }
  rule('9: every dist path in test/, scripts/ and bin/ names a file in src', stale);

  // 10. path.join(__dirname, …) in src/main names a file the build made
  const dirname = [];
  let sites = 0;
  for (const [f, { toks }] of info) {
    if (sideOf(f) !== 'main') continue;
    toks.forEach((t, i) => {
      if (t.t !== '__dirname' || toks[i - 1]?.t !== '(' || !['join', 'resolve'].includes(toks[i - 2]?.t)) return;
      const parts = [];
      for (let j = i + 1; toks[j]?.t === ',' && toks[j + 1]?.k === K.STRING; j += 2) parts.push(toks[j + 1].str);
      const built = path.join(projectDir, 'dist', path.relative(SRC, path.dirname(f)), ...parts);
      sites++;
      if (!fs.existsSync(built)) dirname.push(`${rel(f)}:${t.line} path.join(__dirname, ${parts.map((p) => `'${p}'`).join(', ')}) → ${rel(built)}, not built`);
    });
  }
  rule(`10: every path.join(__dirname, …) in src/main (${sites} of them) names a file in the build`, sites ? dirname : ['none found: the scanner missed them']);

  // 11. What plain JavaScript reads from a built module is a value its source exports
  const unread = [];
  const exportsMemo = new Map();
  const readers = ['bin', 'scripts', 'test/support', 'test/live/fixtures'].flatMap((d) => walk(path.join(projectDir, d))).filter((f) => /\.[cm]?js$/.test(f));
  let reads = 0;
  for (const f of readers) {
    const unfollowed = [];
    for (const r of readsOf(tokenize(scan, K, fs.readFileSync(f, 'utf8')))) {
      const where = `${rel(f)}:${r.line} dist/${r.dist}`;
      const src = path.join(SRC, r.dist.replace(/\.js$/, '.ts'));
      if (r.unfollowed) unfollowed.push(`${where}: a use the check cannot follow; list ${rel(f)} in UNFOLLOWED_READERS with the reason`);
      else if (++reads && !valueExports(src, info, exportsMemo).has(r.name)) unread.push(`${where}.${r.name}: src/${r.dist.replace(/\.js$/, '.ts')} does not export ${r.name} as a value`);
    }
    if (!(rel(f) in UNFOLLOWED_READERS)) unread.push(...unfollowed);
    else if (!unfollowed.length) unread.push(`${rel(f)} is in UNFOLLOWED_READERS but every use is followed: drop it`);
  }
  for (const key of Object.keys(UNFOLLOWED_READERS)) if (!readers.some((f) => rel(f) === key)) unread.push(`${key} is in UNFOLLOWED_READERS but not a reader: drop it`);
  rule(`11: every name bin/, scripts/, test/support/ and test/live/fixtures/ read from a built module (${reads} of them) is a value its source exports`, reads ? unread : ['none found: the scanner missed them']);
  done();
})();
