// The silo command on its own, for machines without the app (Linux, CI): release/silo-cli-<version>.tgz. It holds what
// `silo run` and `silo acp` load, with the packages they need, so one file installs it: `npm install -g <file or URL>`,
// or unpack it and run package/bin/silo.js with Node. No Electron, no native module: the same file for every system.
// Run: npm run build && node scripts/cli-package.js
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
/** The folder it goes to (default: release/) */
const out = path.resolve(process.argv[2] || path.join(root, 'release'));
const stage = path.join(out, 'silo-cli-stage');
/** What the command never loads: the terminal's native part, and what only the window has */
const NOT_NEEDED = new Set(['node-pty']);

if (!fs.existsSync(path.join(root, 'dist', 'main', 'run.js'))) {
  console.error('Build first: npm run build');
  process.exit(1);
}
fs.rmSync(stage, { recursive: true, force: true });
/** Types, source maps and sources are for whoever builds on a package */
const wanted = (src) => !/\.(map|d\.[cm]?ts|tsbuildinfo)$/.test(src) && !/node_modules\/(?:@[^/]+\/)?[^/]+\/(?:src|docs?|tests?|examples?|\.github)(?:\/|$)/.test(src.slice(root.length));
const copy = (rel, filter = () => true) => fs.cpSync(path.join(root, rel), path.join(stage, rel), { recursive: true, filter: (s) => wanted(s) && filter(s) });
for (const dir of ['dist/main', 'dist/shared', 'skills', 'bin', 'LICENSE']) copy(dir);

/** The folder Node finds `name` in, from a package's folder; null for an optional one that is not there */
function find(name, from) {
  for (let dir = from; dir.startsWith(root); dir = path.dirname(dir)) {
    const at = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(at, 'package.json'))) return at;
  }
  return null;
}
const taken = new Set();
function take(name, from, optional) {
  const at = find(name, from);
  if (!at && !optional) throw new Error(`${name} is not installed (npm ci)`);
  if (!at || taken.has(at)) return;
  taken.add(at);
  const p = JSON.parse(fs.readFileSync(path.join(at, 'package.json'), 'utf8'));
  // (a package inside it is taken when something asks for it)
  copy(path.relative(root, at), (s) => !s.slice(at.length).startsWith('/node_modules'));
  for (const dep of Object.keys(p.dependencies ?? {})) take(dep, at, false);
  for (const dep of Object.keys(p.optionalDependencies ?? {})) take(dep, at, true);
  for (const [dep, m] of Object.entries(p.peerDependencies ?? {})) if (!p.peerDependenciesMeta?.[dep]?.optional && m) take(dep, at, true);
}
const names = Object.keys(pkg.dependencies).filter((n) => !NOT_NEEDED.has(n));
for (const n of names) take(n, root, false);

const version = (n) => JSON.parse(fs.readFileSync(path.join(root, 'node_modules', n, 'package.json'), 'utf8')).version;
fs.writeFileSync(
  path.join(stage, 'package.json'),
  `${JSON.stringify(
    {
      name: 'silo-cli',
      version: pkg.version,
      description: "Silo Harness without its window: the agent from a script or CI job (silo run) and in an editor's panel (silo acp)",
      repository: pkg.repository,
      license: pkg.license,
      bin: { silo: 'bin/silo.js' },
      engines: { node: '>=20.19' },
      dependencies: Object.fromEntries(names.map((n) => [n, version(n)])),
      bundleDependencies: names,
    },
    null,
    2,
  )}\n`,
);
const made = JSON.parse(execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', out], { cwd: stage, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
const { filename, size, unpackedSize, entryCount } = Array.isArray(made) ? made[0] : Object.values(made)[0];
fs.rmSync(stage, { recursive: true, force: true });
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
console.log(`${path.join(out, filename)}: ${mb(size)}, ${mb(unpackedSize)} unpacked, ${entryCount} files, ${taken.size} packages`);
