// Live: what only a packaged app has. Release step 3 runs it against the app it built (docs/releasing.md):
//   SILO_HARNESS_LIVE_APP='<…>/Silo Harness.app/Contents/MacOS/Silo Harness' node test/live/run.js --packaged
//   - the app runs from its asar: the bundled skills it lists are read from inside Contents/Resources/app.asar
//   - node-pty, its one native module, is unpacked beside the asar, with its compiled binary
//   - the version it reports is its own package.json's, the one the shipped silo command prints, and this checkout's
//   - Contents/Resources/bin/silo is there, executable, and runs on the app's own Electron
//   - the Info.plist carries every usage string package.json declares, and the bundle passes codesign --verify
// The update check itself is not seen here: SILO_HARNESS_LIVE_TEST, which keeps the window hidden, also switches it
// off (src/main/app/updates.ts). What turns it on outside tests is checked: the app is packaged (its root is the asar).
// In development (no SILO_HARNESS_LIVE_APP) there is nothing to check, and it fails rather than pass empty.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { launch, checker, packagedApp } = require('./rig.js');

const ROOT = path.join(__dirname, '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

(async () => {
  const { check, done } = checker();
  const bundle = packagedApp();
  const res = path.join(bundle, 'Contents', 'Resources');
  if (!bundle || !fs.existsSync(path.join(res, 'app.asar'))) {
    check('SILO_HARNESS_LIVE_APP names the executable inside a packaged app', false, process.env.SILO_HARNESS_LIVE_APP || 'not set');
    process.exit(done() ? 1 : 0);
  }

  // The shipped command, on a throwaway config folder (--version reads nothing, but a slip would land there)
  const silo = path.join(res, 'bin', 'silo');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-packaged-'));
  const env = { ...process.env, SILO_HARNESS_CONFIG_DIR: scratch, SILO_HARNESS_USER_DATA: scratch };
  delete env.ELECTRON_RUN_AS_NODE;
  const executable = fs.existsSync(silo) && (fs.statSync(silo).mode & 0o111) !== 0;
  check('Contents/Resources/bin/silo is there and executable', executable, silo);
  const ran = executable ? spawnSync(silo, ['--version'], { env, encoding: 'utf8', timeout: 30_000 }) : null;
  const printed = ran?.stdout.trim();
  check('… and runs on the app’s Electron: silo --version prints this checkout’s version', ran?.status === 0 && printed === pkg.version, { status: ran?.status, printed, err: ran?.stderr.slice(0, 300), expected: pkg.version });

  const unpacked = path.join(res, 'app.asar.unpacked', 'node_modules', 'node-pty');
  const binaries = fs.existsSync(unpacked) ? fs.readdirSync(unpacked, { recursive: true }).filter((f) => String(f).endsWith('.node')) : [];
  check('node-pty is unpacked beside the asar, with its compiled binary', binaries.length > 0, unpacked);

  const plist = spawnSync('plutil', ['-convert', 'json', '-o', '-', path.join(bundle, 'Contents', 'Info.plist')], { encoding: 'utf8' });
  const info = plist.status === 0 ? JSON.parse(plist.stdout) : {};
  const wanted = Object.entries(pkg.build?.mac?.extendInfo || {}).filter(([k]) => k.endsWith('UsageDescription'));
  const missing = wanted.filter(([k, v]) => info[k] !== v).map(([k]) => k);
  check('the Info.plist carries every usage string package.json declares', wanted.length > 0 && missing.length === 0, { declared: wanted.length, missing });

  const signed = spawnSync('codesign', ['--verify', '--deep', '--strict', bundle], { encoding: 'utf8' });
  check('codesign --verify --deep --strict passes', signed.status === 0, signed.stderr.trim().slice(0, 300));

  let app;
  try {
    app = await launch({ mock: true });
    const about = await app.evaluate(`oc.rpc('app.info')`);
    check('the app reports its package.json version, the same the command printed', about?.version === pkg.version && about.version === printed, about);
    const skills = await app.evaluate(`oc.skills.list()`);
    const bundled = (skills || []).filter((s) => s.source === 'bundled');
    const asar = path.join(res, 'app.asar') + path.sep;
    check('the app runs from its asar: the bundled skills are read from inside app.asar', bundled.length > 0 && bundled.every((s) => s.path.startsWith(asar)), bundled.map((s) => s.path));
    const errors = app.errors();
    check('no renderer errors', errors.length === 0, errors.slice(0, 3));
  } catch (err) {
    check(`the run finished without an error: ${err.message}`, false, app?.logs.slice(-6));
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})();
