// Runs every headless suite in this folder against the built app (npm run build first). No model needed:
// each suite starts its own mock model server, and the MCP suites start a small stdio MCP server.
// Usage: npm test            (or: node test/run.js [suite-name-substring])
// The suites run a few at a time (each has a temp folder of its own and binds only free ports); the ones in ALONE time
// themselves against a bound and run after the others, one at a time. Results print in name order.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
if (!fs.existsSync(path.join(root, 'dist', 'main', 'index.js'))) {
  console.error('Build first: npm run build');
  process.exit(1);
}
/** Suites with a time bound a busy machine could break (a Stop within a second, a warm query under 100 ms, hooks in parallel, a parse budget, recording that costs next to nothing, a 30 s silence shortened to a few, a sheet of 100,000 rows) */
const ALONE = new Set(['agent-mcp-compaction.js', 'browser-passkeys.js', 'history.js', 'hooks.js', 'mods.js', 'office-cells.js', 'queue-send-now.js', 'retry.js', 'run-visibility.js', 'schedule.js', 'timing.js', 'web-html.js']);
const JOBS = Math.max(1, Math.min(4, os.availableParallelism() - 1));

const filter = process.argv[2] || '';
const suites = fs
  .readdirSync(__dirname)
  .filter((f) => f.endsWith('.js') && f !== 'run.js' && !/-\d\.js$/.test(f) && f.includes(filter))
  .sort();

function runSuite(file) {
  return new Promise((resolve) => {
    const started = Date.now();
    // Each suite gets a temp folder of its own (os.tmpdir() follows TMPDIR), removed when it ends: the suites make
    // scratch folders by the dozen and most leave them behind.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oh-test-'));
    const child = spawn(process.execPath, [path.join(__dirname, file), root], { env: { ...process.env, TMPDIR: tmp } });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), 300_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
      resolve({ ok: code === 0, out, ms: Date.now() - started });
    });
  });
}

const results = new Array(suites.length);
let printed = 0;
let failed = 0;
function print() {
  for (; printed < suites.length && results[printed]; printed++) {
    const { ok, out, ms } = results[printed];
    if (!ok) failed++;
    const summary = out.trim().split('\n').pop() || '';
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${suites[printed].padEnd(34)} ${summary}  (${(ms / 1000).toFixed(1)}s)`);
    if (!ok) console.log(out.split('\n').filter((l) => /FAIL|Error|CRASH/.test(l)).slice(0, 12).map((l) => '      ' + l).join('\n'));
  }
}
async function work(queue) {
  for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
    results[i] = await runSuite(suites[i]);
    print();
  }
}

(async () => {
  const shared = suites.map((_, i) => i).filter((i) => !ALONE.has(suites[i]));
  await Promise.all(Array.from({ length: JOBS }, () => work(shared)));
  await work(suites.map((_, i) => i).filter((i) => ALONE.has(suites[i])));
  console.log(failed ? `\n${failed} suite(s) failed` : `\nall ${suites.length} suites passed`);
  process.exit(failed ? 1 : 0);
})();
