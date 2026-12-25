// An organisation's managed settings for a test (src/main/config/managed-file.ts). The app reads them from one fixed
// place that only an administrator writes, so a test gives it a folder of its own instead:
//
//   const managed = require('./support/managed.js');
//   const org = managed.place(root);                 // this process; the folder is a new one
//   org.write({ policy: { allowedModes: ['ask'] } });
//   org.part('20-hosts', { ... });                   // managed-settings.d/20-hosts.json
//   spawn(node, [silo, ...], { env: org.env() });    // another process, by preloading this file
//
// The app looks for this very file before it takes another place, and no copy that is given to anybody holds it. The
// variable below is read here and nowhere in the app.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIR = 'SILO_TEST_MANAGED_DIR';
const ROOT = 'SILO_TEST_MANAGED_ROOT';

const use = (root, dir) => require(path.join(root, 'dist', 'main', 'config', 'managed-file.js')).useManagedPlace(dir && { dir, owner: process.getuid() });

function place(root, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-managed-'))) {
  fs.chmodSync(dir, 0o755);
  use(root, dir);
  const put = (file, data) => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
    // (a new file each time: the app tells a change by the file's own numbers, and two writes may be in one tick)
    fs.rmSync(file, { recursive: true, force: true });
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2), { mode: 0o644 });
    fs.chmodSync(file, 0o644);
  };
  return {
    dir,
    file: path.join(dir, 'managed-settings.json'),
    write: (data) => put(path.join(dir, 'managed-settings.json'), data),
    part: (name, data) => put(path.join(dir, 'managed-settings.d', `${name}.json`), data),
    clear: () => {
      for (const name of fs.readdirSync(dir)) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    },
    /** For another process, Node's or the app's own from a checkout */
    env: (base = process.env) => ({ ...base, [DIR]: dir, [ROOT]: root, NODE_OPTIONS: [base.NODE_OPTIONS, `--require=${__filename}`].filter(Boolean).join(' ') }),
    /** The real place again */
    end: () => use(root, null),
  };
}

if (process.env[DIR] && process.env[ROOT]) use(process.env[ROOT], process.env[DIR]);

module.exports = { place };
