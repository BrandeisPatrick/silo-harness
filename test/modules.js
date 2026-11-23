// The module boundaries of src (docs/research/module-map-2026-11-22.md §5), read from the source with TypeScript's own
// scanner: main and renderer never import each other, preload imports only shared and electron, shared only shared
// (1); src/shared declares types only (2); no cycle runs through the value imports of main or of renderer (5); no file
// outgrows its line budget and no budget sits 100 or more lines above its file (7); every dist path in test/, scripts/
// and bin/ names a file src still has (9); every path.join(__dirname, …) in src/main names a file the build made (10).
// Checks 3, 4, 6 and 8 (front doors, direction, a closed top level, an electron-free silo command) join at S29.
// Run: npm run build && node test/modules.js
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done } = require('./support/check.js');

// The order of the modules (§2): each may value-import only the modules on lines above its own
const MAIN_ORDER = [['platform'], ['permissions'], ['hooks', 'workspace', 'tools', 'mcp', 'outputs', 'browser'], ['config'], ['sessions'], ['providers', 'web'], ['agent'], ['remote', 'mods'], ['app'], ['history', 'subagents', 'dreaming', 'schedules']];
/** Above the kit, below renderer.ts */
const RENDERER_ORDER = ['widgets', 'composer', 'mcp', 'tool-calls', 'transcript', 'bars', 'side-pane', 'sessions', 'mods', 'settings', 'pages'];
/** src/renderer's top level besides *.css and index.html: the kit (each file its own front door) and the two entries */
const KIT = ['dom.ts', 'icons.ts', 'highlight.ts', 'markdown.ts', 'rpc.ts', 'bus.ts', 'home.ts', 'xterm-globals.d.ts'];
const ENTRY = ['renderer.ts', 'artifact-viewer.ts'];
/** The entry's first imports, run before anything reads config or a data folder */
const LAUNCH_SIDE_EFFECT = ['config/carry-over.ts', 'config/reset-at-launch.ts'];
/** One-line re-exports left at src/main's top level while a stage is half done; empty when the migration ends */
const SHIMS = [];
/** src/shared files that still import ./types: the type cycle SH1 breaks by splitting types.ts; empty after it */
const SHARED_TYPES_IMPORTERS = ['history.ts', 'mods.ts', 'providers.ts', 'rpc.ts', 'subagents.ts'];
const BUDGET_DEFAULT = 800;
/** Lines, for the files over the default; they ratchet down as the splits land */
const BUDGETS = {
  'main/agent.ts': 2850,
  'renderer/renderer.ts': 2500,
  'main/permissions/guard.ts': 1950,
  'renderer/mods-host.ts': 1750,
  'main/mcp.ts': 1550,
  'renderer/terminal.ts': 1350,
  'main/browser/controller.ts': 1200,
  'renderer/tools.ts': 1200,
  'shared/types.ts': 1150,
  'main/subagents/service.ts': 900,
  'renderer/mcp.ts': 900,
  'main/agent/perf.ts': 850,
  'renderer/side-pane.ts': 850,
  'renderer/sidebar.ts': 850,
  'renderer/settings/mods-section.ts': 850,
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

/** A braced name list's elements, each a list of tokens; `i` is the '{' */
function bracedNames(toks, i) {
  const names = [[]];
  for (i++; i < toks.length && toks[i].t !== '}'; i++) {
    if (toks[i].t === ',') names.push([]);
    else names[names.length - 1].push(toks[i]);
  }
  return { names: names.filter((n) => n.length), end: i };
}
const typeName = (n) => n[0].t === 'type' && n.length > 1 && !(n[1].t === 'as' && n.length === 3);

/** Each import and export … from: {spec, typeOnly, line, dynamic} */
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
      out.push({ spec: next.str, typeOnly: false, line: t.line, dynamic: false });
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
  done();
})();
