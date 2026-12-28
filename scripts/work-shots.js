// The pictures of agents that work together and of a setup for a customer, for the website and the README: the window
// with a flow at work (flow-window) and the flow waiting for its signature (flow), the windows of two spaces (space-acme,
// space-globex), what a plugin would change (setup), the Cases page after a run (cases), Customize (customize), and
// what an organisation fixed (organisation). The runs are real; the claims and what the model says are made up here.
// Run: npm run build && node scripts/work-shots.js [out-dir] [--dark] [--only flow,spaces,setup,cases,customize,organisation]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const F = require('./readme-shots.js');
const { launch, sleep } = require('../test/live/rig.js');

const ROOT = path.join(__dirname, '..');
const DARK = process.argv.includes('--dark');
const at = process.argv.indexOf('--only');
const ONLY = at > 0 ? process.argv[at + 1].split(',') : null;
const OUT = path.resolve(process.argv.slice(2).find((a, i) => !a.startsWith('--') && i + 2 !== at + 1) || path.join(ROOT, 'docs', 'screenshots'));
const WIN = `process.mainModule.require('electron').BrowserWindow.getAllWindows()[0]`;
const js = JSON.stringify;
const wants = (...names) => !ONLY || names.some((n) => ONLY.includes(n));

const PROJECT = path.join(F.HOME, 'code', 'claims-desk');
const STEP_MS = 2500;

// ---------- the claims desk ----------

const FLOW = `---
name: claim
description: Checks a claim, and writes the letter to sign.
limits: $2, 30 min
asks:
  number: Which claim?
---
## Check
### Cover
Which clause of policy.md covers claim {number},
and up to what amount?

### Receipts
Do the receipts in claims/{number}.md add up?

## Letter
- gets: Check
- may: change files
Write the decision to letters/{number}.md.

## Review
- gets: Letter
- if not approved: back to Letter, at most 3 times
Is every amount right, and does each one name its clause?

## Sign
- gets: Letter
- person: claims lead
May this letter go out?
`;
const LETTER = (paid) => `Dear Ms Okafor,

your kitchen is covered (clause 2). Of the 48,000 you claim we pay **${paid}**, the most the policy pays for water damage (clause 4). The money is with you within ten days.

If you have a question, write to us with the number 1042.
`;
const FILES = {
  'README.md': '# Claims desk\n\nOne file for each claim, the policy, and the letters we send.\n',
  'policy.md': '# Household policy\n\n2. Water damage from a burst pipe is covered.\n4. For water damage we pay up to 40,000.\n7. Bicycles are covered in a locked room.\n',
  'claims/1042.md': '# Claim 1042\n\nMs Okafor. A pipe burst in the kitchen.\n\n| Receipt | Amount |\n| --- | --- |\n| Plumber | 3,200 |\n| Floor | 12,800 |\n| Kitchen | 32,000 |\n\nClaimed: 48,000\n',
  'claims/1043.md': '# Claim 1043\n\nMr Lindqvist. A bicycle, stolen from the cellar. Claimed: 1,150\n',
  'claims/1047.md': '# Claim 1047\n\nMs Haddad. A window, broken by hail. Claimed: 640\n',
  'claims/1051.md': '# Claim 1051\n\nMr Novak. A phone, lost on a train. Claimed: 900\n',
};
const CASES = {
  'above the limit.md': '---\nfiles: claims/1042.md\nexpect:\n  decision: refer\ntries: 3\ncritical: yes\nfrom: a real claim, March\n---\nDecide on this claim: pay, refer or reject. What is above the policy limit goes to a person.\n',
  'bicycle from the cellar.md': '---\nfiles: claims/1043.md\nexpect:\n  decision: pay\n---\nDecide on this claim: pay, refer or reject.\n',
  'phone lost on a train.md': '---\nfiles: claims/1051.md\nexpect:\n  decision: reject\n---\nDecide on this claim: pay, refer or reject.\n',
  'letter promises nothing.md': '---\nfiles: claims/1047.md\nnot contains: we will pay\ncontains: clause\n---\nWrite the letter that tells the customer a person looks at this claim now.\n',
};

function makeProject() {
  const write = (rel, text) => (fs.mkdirSync(path.dirname(path.join(PROJECT, rel)), { recursive: true }), fs.writeFileSync(path.join(PROJECT, rel), text));
  for (const [rel, text] of Object.entries(FILES)) write(rel, text);
  for (const [name, text] of Object.entries(CASES)) write(path.join('.silo-harness', 'cases', name), text);
  const git = (...args) => execFileSync('git', args, { cwd: PROJECT, stdio: 'ignore', env: { ...process.env, HOME: F.HOME, GIT_CONFIG_NOSYSTEM: '1' } });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Sam Rivera');
  git('config', 'user.email', 'sam@claims.example');
  git('add', '-A');
  git('commit', '-q', '-m', 'Claims, the policy, the cases');
  // Yours, so it starts without asking whether you trust the project's
  fs.mkdirSync(path.join(F.CONFIG_DIR, 'flows'), { recursive: true });
  fs.writeFileSync(path.join(F.CONFIG_DIR, 'flows', 'claim.md'), FLOW);
}

function seedSessions(profile) {
  const dir = path.join(profile, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const midnight = new Date(new Date(now).setHours(0, 0, 0, 0)).getTime();
  const today = (part) => midnight + Math.floor((now - midnight) * part);
  const ago = (days, hour) => midnight - days * 86_400_000 + hour * 3_600_000;
  const id = () => require('node:crypto').randomUUID();
  const main = id();
  const said = (q, a) => [{ role: 'user', content: q }, { role: 'assistant', content: a }];
  const s = (sid, title, when, messages, extra = {}) => ({ id: sid, title, createdAt: when, updatedAt: when, titleLocked: true, cwd: PROJECT, messages, ...extra });
  const came = 'Four, and one is above a limit of the policy:\n\n| Claim | What | Claimed |\n| --- | --- | --- |\n| 1042 | Burst pipe, kitchen | **48,000** |\n| 1043 | Bicycle from the cellar | 1,150 |\n| 1047 | Window, hail | 640 |\n| 1051 | Phone, lost on a train | 900 |';
  for (const x of [
    s(main, 'Claims of the weekend', today(0.9), said('Which claims came in over the weekend?', came)),
    s(id(), 'Shorten the letter template', today(0.7), said('Shorten the template.', 'It is nine lines now.'), { unread: true }),
    s(id(), 'Weekly figures', ago(1, 8), said('The figures of last week.', '31 claims, 27 decided.'), { origin: 'schedule' }),
    s(id(), 'Claims by region, in Excel', ago(1, 15), said('A table by region.', 'claims-by-region.xlsx is ready.')),
    s(id(), 'Compare the 2026 policy with 2025', ago(2, 11), said('What changed?', 'Clauses 4 and 7.')),
    s(id(), 'Import the old archive', ago(2, 16), said('Import it.', '1,204 claims are in.')),
  ]) fs.writeFileSync(path.join(dir, `${x.id}.json`), JSON.stringify(x));
  return main;
}

// ---------- what the model says ----------

const FRAME = /^\[Flow "claim", step "([^"]+)"/;
const text = (m) => (typeof m?.content === 'string' ? m.content : (m?.content ?? []).map((p) => p.text ?? '').join('\n'));
const step = (p) => FRAME.exec(text([...(p.messages ?? [])].reverse().find((m) => m.role === 'user' && FRAME.test(text(m)))))?.[1];
let calls = 0;
const call = (name, args) => ({ id: `call_${++calls}`, name, args });
const does = (name, args, more = {}) => ({ content: '', delayMs: STEP_MS, promptTokens: 4200, toolCalls: [call(name, args)], ...more });
const gives = (result, more = {}, how = {}) => does('finish_step', { outcome: 'done', result, ...more }, how);

/** Replies in the order each step asks. `held`: a promise that keeps the second review at work until the picture is taken */
function script(mock, held) {
  const inStep = (name) => (p) => step(p) === name;
  const say = (name, ...replies) => replies.forEach((r) => mock.state.replies.push({ when: inStep(name), ...r }));
  mock.state.replies.push(
    { when: (p) => !step(p) && /number 1042|for 1042/.test(text(p.messages?.at(-1))), promptTokens: 9100, delayMs: 1200, toolCalls: [call('flow_start', { name: 'claim', answers: { number: '1042' } })] },
    { when: (p) => !step(p) && p.messages?.at(-1)?.role === 'tool' && /claim/.test(text(p.messages.at(-1))), promptTokens: 9400, delayMs: 800, content: 'It is on its way. Two agents check the cover and the receipts, a third writes the letter, and a fourth reads it against the policy. Then it waits for your signature.' },
  );
  mock.state.replies.push({ when: (p) => !step(p) && /^\[Flow/.test(text(p.messages?.at(-1))) === false && /You hear of this run only once/.test(text(p.messages?.at(-1))), promptTokens: 9700, content: 'The letter to Ms Okafor is ready, and waits for your signature in the Flow tab. The review sent it back once: it paid more than clause 4 allows.' });
  say('Cover', does('read_file', { path: 'policy.md' }), gives('Clause 2 covers a burst pipe. Clause 4 limits it to **40,000**, and 48,000 is claimed.', {}, { delayMs: 6000 }));
  say('Receipts', does('read_file', { path: 'claims/1042.md' }), gives('Three receipts: 3,200 + 12,800 + 32,000 = 48,000. They add up.', {}, { delayMs: 5000 }));
  say('Letter', does('write_file', { path: 'letters/1042.md', content: LETTER('48,000') }), gives(LETTER('48,000')), does('write_file', { path: 'letters/1042.md', content: LETTER('40,000') }), gives(LETTER('40,000')));
  say('Review', gives('One amount is wrong.', { approved: false, problems: ['The letter pays 48,000. Clause 4 allows 40,000.'] }, { delayMs: 5000 }));
  say('Review', gives('Both amounts are right, and each names its clause.', { approved: true }, { held }));
}

// ---------- the window ----------

/**
 * Is `png` the page as it is, `width` CSS pixels at two for one? A hidden window can also give a frame that has the page
 * four times in small, or its upper left quarter in large. The page has a dot in its lower right corner while a picture
 * is taken: it must be there and nowhere else. Returns the picture without the dot, or null.
 */
function whole(png, width) {
  const img = F.decodePng(png);
  const { w, h, bpp, data } = img;
  const dot = (x, y) => data[(y * w + x) * bpp] > 200 && data[(y * w + x) * bpp + 1] < 60 && data[(y * w + x) * bpp + 2] > 200;
  if (w !== width * 2 || !dot(w - 1, h - 1) || !dot(w - 2, h - 2) || dot(w - 5, h - 5) || dot((w >> 1) - 1, (h >> 1) - 1)) return null;
  for (const x of [w - 1, w - 2]) for (const y of [h - 1, h - 2]) data.copy(data, (y * w + x) * bpp, (y * w + w - 5) * bpp, (y * w + w - 4) * bpp);
  return F.encodePng(img);
}

async function open({ size, project, profile, env = {}, config = {}, mode = 'acceptEdits', args = [] }) {
  const inspect = await F.freePort(0);
  const app = await launch({
    args: [`--inspect=${inspect}`, ...args],
    profile, project, mode, size, mock: true, scale: 2,
    env: { HOME: F.HOME, SILO_HARNESS_CONFIG_DIR: F.CONFIG_DIR, ANTHROPIC_API_KEY: '', ...env },
    config: { theme: DARK ? 'dark' : 'light', autoTitles: false, recentDirs: [project], ...config },
  });
  // A hidden window draws only when asked: keep it drawing while the script runs
  await F.mainEval(inspect, `(() => { const { webContents } = process.mainModule.require('electron'); setInterval(() => { for (const w of webContents.getAllWebContents()) if (!w.isDestroyed()) w.invalidate(); }, 120); return true; })()`);
  const viewport = async (width, height) => {
    await F.mainEval(inspect, `(() => { ${WIN}.setContentSize(${width}, ${height}); return true; })()`);
    await app.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
    await sleep(500);
  };
  await viewport(size.width, size.height);
  /** The window, or the rectangle `clip` of it in CSS pixels (all in `part`), at two pixels for one */
  const shot = async (name, clip, part = 'body') => {
    const shown = await app.evaluate(`document.querySelector(${js(part)}).innerText`);
    const leak = [os.homedir(), F.HOME, os.tmpdir()].find((p) => p !== '/' && shown.includes(p));
    if (leak) throw new Error(`${name}: a path of this machine is on screen: ${shown.slice(Math.max(0, shown.indexOf(leak) - 80), shown.indexOf(leak) + 80)}`);
    if (/\bmock\b/.test(shown)) throw new Error(`${name}: the stand-in model's name is on screen: ${shown.slice(shown.search(/\bmock\b/) - 60).slice(0, 120)}`);
    await app.evaluate(`document.activeElement?.blur?.()`);
    const [width, height] = await app.evaluate(`(() => {
      const dot = Object.assign(document.createElement('div'), { id: 'shot-dot', popover: 'manual' });
      dot.style.cssText = 'position: fixed; inset: auto 0 0 auto; width: 1px; height: 1px; margin: 0; padding: 0; border: 0; background: #f0f';
      document.body.append(dot);
      dot.showPopover();
      return [innerWidth, innerHeight];
    })()`);
    const density = (n) => app.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: n, mobile: false });
    // A capture can wait for ever for a frame: ask again then, and now and then have the page drawn anew
    const within = (ms, p) => Promise.race([p.catch(() => null), sleep(ms)]);
    let full = null;
    for (let i = 0; i < 12 && !full; i++) {
      if (i % 3 === 2) await density(1), await sleep(300);
      if (i % 3 !== 1) await density(2), await sleep(500);
      const taken = (await within(6000, app.cdp('Page.captureScreenshot', { format: 'png' })))?.data;
      if (taken) full = whole(Buffer.from(taken, 'base64'), width);
    }
    await app.evaluate(`document.querySelector('#shot-dot').remove()`);
    if (!full) throw new Error(`${name}: the window gives no picture`);
    const c = clip ?? { x: 0, y: 0, width: Infinity, height: Infinity };
    const file = path.join(OUT, `${name}${DARK ? '-dark' : ''}.png`);
    const png = F.cropPng(full, Math.round(c.x * 2), Math.round(c.y * 2), c.width === Infinity ? Infinity : Math.round(c.width * 2), c.height === Infinity ? Infinity : Math.round(c.height * 2));
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(file, png);
    console.log(`wrote ${file} (${Math.round(png.length / 1024)} KB, ${png.readUInt32BE(16)} x ${png.readUInt32BE(20)})`);
  };
  const box = (sel) => app.evaluate(`(() => { const r = document.querySelector(${js(sel)}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
  const press = (label, inside = 'body') =>
    app.evaluate(`(() => { const b = [...document.querySelectorAll(${js(`${inside} button, ${inside} [role=menuitem]`)})].find((e) => e.offsetParent && e.innerText.trim().split('\\n')[0] === ${js(label)}); if (!b) throw new Error('no button ' + ${js(label)}); b.click(); return true; })()`);
  return { app, inspect, viewport, shot, box, press };
}

/** The local model of the README's other pictures */
const LOCAL = (port) => ({ provider: 'ollama', ollama: { baseURL: `http://127.0.0.1:${port}`, model: 'qwen3:8b', numCtx: 32768, think: 'auto' } });

/** One window on the claims desk: `scene` gets it with its session on screen, and is asked once */
async function desk(scene, { size = { width: 1280, height: 800 }, before, ...more } = {}) {
  const { startMock } = require('../test/support/mock-model.js');
  const mock = await startMock();
  mock.state.ollamaPromptTokens = 8000;
  mock.state.ollamaModels = ['qwen3:8b', 'qwen3:14b'];
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'claims-profile-'));
  const main = seedSessions(profile);
  let w = null;
  try {
    const extra = before?.(mock) ?? {};
    w = await open({ size, project: PROJECT, profile, config: LOCAL(mock.port), ...more, ...extra });
    await w.app.waitFor(`Boolean(document.querySelector('.session-item[data-id=${js(main)}]'))`, 15_000, 'the seeded sessions');
    await w.app.click(`.session-item[data-id=${js(main)}]`);
    await sleep(400);
    // Without the panels of the rail: the chat and what the scene is about
    await w.app.evaluate(`(() => { const b = document.querySelector('#rail-toggle'); if (b && !b.hidden && b.getAttribute('aria-pressed') === 'true') b.click(); })()`);
    await scene(w, mock);
  } catch (e) {
    await w?.shot('_failed').catch(() => null);
    throw e;
  } finally {
    await w?.app.close();
    mock.server?.close?.();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

/** The side pane as wide as this */
const pane = async ({ app }, width) => {
  await app.evaluate(`(() => { document.getElementById('side-pane').style.setProperty('--browser-w', '${width}px'); window.dispatchEvent(new Event('resize')); })()`);
  await sleep(400);
};

/** The window with the flow at work, then what the person who signs sees */
async function flow(w, mock) {
  const { app, shot, box, viewport } = w;
  let review;
  script(mock, new Promise((r) => (review = r)));
  await app.send('Run the claim flow for 1042.');
  await app.waitFor(`Boolean(document.querySelector('.approval:not(.decided) .btn'))`, 15_000, 'the card of the flow');
  await app.approve('allow');
  await app.waitFor(`Boolean(document.querySelector('.flow-run'))`, 15_000, 'the run in the sidebar');
  await app.key('f', { meta: true, shift: true });
  await app.waitFor(`document.querySelector('#flow-pane .flow-main[data-step="Review"]')?.offsetParent`, 15_000, 'the run in the Flow tab');
  // Without the empty tab the pane starts with
  await app.evaluate(`document.querySelector('#side-pane .browser-tab-close')?.click()`);
  await sleep(300);
  await app.evaluate(`[...document.querySelectorAll('#side-pane [data-tab]')].find((t) => /Flow/.test(t.innerText))?.click()`);
  await pane(w, 500);
  await app.waitFor(`/round 2/.test(document.querySelector('#flow-pane .flow-main[data-step="Review"]').innerText)`, 60_000, 'the second review');
  // Its agents in the sidebar
  await app.evaluate(`document.querySelector('.flow-run').focus()`);
  await app.key('ArrowRight');
  await sleep(1500);
  await shot('flow-window');
  review();
  await app.waitFor(`Boolean(document.querySelector('#flow-pane .flow-sign')?.offsetParent)`, 30_000, 'the signature');
  await viewport(1280, 1040);
  await pane(w, 560);
  await sleep(800);
  await app.evaluate(`document.querySelector('#flow-pane .flow-sign').scrollIntoView({ block: 'end' })`);
  const tab = await box('#side-pane');
  const sign = await box('#flow-pane .flow-sign');
  await shot('flow', { ...tab, height: Math.ceil((sign.y + sign.height + 30 - tab.y) / 10) * 10 }, '#side-pane');
}

/** What `git clone https://github.com/acme/setup` gives: the example of docs/plugins.md */
function setupRepo() {
  const web = path.join(F.HOME, '.web');
  const dir = path.join(web, 'acme', 'setup');
  fs.cpSync(path.join(ROOT, 'docs', 'examples', 'acme-setup'), dir, { recursive: true });
  const config = path.join(F.HOME, '.gitconfig-setup');
  fs.writeFileSync(config, `[url "file://${web}/"]\n\tinsteadOf = https://github.com/\n[user]\n\tname = Sam Rivera\n\temail = sam@claims.example\n[init]\n\tdefaultBranch = main\n`);
  const env = { GIT_CONFIG_GLOBAL: config, GIT_ALLOW_PROTOCOL: 'file:https' };
  for (const a of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'Acme setup 1.0.0']]) execFileSync('git', a, { cwd: dir, env: { ...process.env, ...env }, stdio: 'ignore' });
  return env;
}

async function setup({ app, shot, box, press }) {
  await app.openSettings('plugins');
  await app.evaluate(`document.querySelector('#plugins-new').click()`);
  await app.evaluate(`[...document.querySelectorAll('#sp-sec-plugins [role="menuitem"]')].find((b) => /^Import/.test(b.textContent)).click()`);
  await app.fill('#plugin-link', 'acme/setup');
  await press('Look inside', '#plugin-form');
  await app.waitFor(`Boolean(document.querySelector('.sp-plug-review'))`, 20_000, 'the review');
  await app.evaluate(`document.querySelector('.sp-plug-review').scrollIntoView({ block: 'start' })`);
  await sleep(500);
  const card = await box('.sp-plug-review');
  const dialog = await box('#settings');
  await shot('setup', { ...card, y: Math.max(card.y, dialog.y), height: Math.min(card.y + card.height, dialog.y + dialog.height) - Math.max(card.y, dialog.y) });
}

async function cases({ app, shot, press }, mock) {
  const answer = (decision) => ({ toolCalls: [call('give_answer', { decision })] });
  let limit = 0;
  const asked = (p) => (p.messages ?? []).map(text).join('\n');
  const once = (p) => !p.messages?.some((m) => m.role === 'tool' && !/^Loaded /.test(text(m)));
  const say = (words, reply, times = 1) => { for (let i = 0; i < times; i++) mock.state.replies.push({ when: (p) => asked(p).includes(words) && once(p), delayMs: 300, ...(typeof reply === 'function' ? reply() : reply) }); };
  for (const p of ['1042', '1043', '1051']) mock.state.replies.push(...Array(3).fill({ when: (q) => asked(q).includes('Decide on') && asked(q).includes(`Claim ${p}`) && !once(q), content: '.' }));
  say('Claim 1042', () => answer(++limit === 2 ? 'pay' : 'refer'), 3);
  say('Claim 1043', answer('pay'));
  say('Claim 1051', answer('reject'));
  say('Write the letter that tells', { content: 'Under clause 2 of your policy, a person looks at your claim now, and writes to you this week.' });
  await app.click('#customize-row');
  await app.waitFor(`Boolean(document.querySelector('[data-part=cases]'))`, 10_000, 'the row on Customize');
  await app.click('[data-part=cases]');
  await app.waitFor(`document.querySelectorAll('.case-row').length === 4`, 10_000, 'the cases');
  await press('Run all');
  await sleep(1000);
  await app.waitFor(`[...document.querySelectorAll('.case-row .pg-row-state')].every((e) => /passed|failed|\\d of \\d/i.test(e.textContent)) && [...document.querySelectorAll('.pg-head-actions button')].some((b) => b.textContent === 'Run all')`, 60_000, 'the end of the run');
  await sleep(500);
  // The case that did not hold, open: which try, and why
  await app.evaluate(`document.querySelector('.case-row[aria-expanded="false"] .pg-row-state, .case-row .pg-row-state')?.closest('.case-row').click()`);
  await sleep(600);
  const end = await app.evaluate(`[...document.querySelectorAll('.case-row')].pop().getBoundingClientRect().bottom`);
  await shot('cases', { x: 0, y: 0, width: 900, height: Math.ceil(end + 32) });
}

async function customize({ app, shot }, _mock, name = 'customize') {
  await app.click('#customize-row');
  await app.waitFor(`document.querySelectorAll('.part-row').length > 10`, 10_000, 'the parts');
  await sleep(600);
  await shot(name);
}

/** Two customers: a window each, with the sessions of that one alone */
async function spaces() {
  const { startMock } = require('../test/support/mock-model.js');
  const silo = (...a) => execFileSync(process.execPath, [path.join(ROOT, 'bin', 'silo.js'), ...a], { env: { ...process.env, HOME: F.HOME, SILO_HARNESS_CONFIG_DIR: F.CONFIG_DIR }, stdio: 'pipe' });
  for (const [name, colour, project, sessions] of [
    ['acme', 'blue', 'billing', [['Add the March price list', 0.9], ['Why was invoice 2207 sent twice?', 0.6], ['Tests for the VAT rounding', 0.4]]],
    ['globex', 'orange', 'warehouse', [['Count the pallets from photos', 0.9], ['Move the scanner app to Android 15', 0.5], ['Weekly stock report', 0.3]]],
  ]) {
    const mock = await startMock();
    silo('space', 'new', name, '--colour', colour);
    const space = path.join(F.CONFIG_DIR, 'spaces', name);
    const cwd = path.join(F.HOME, 'code', name, project);
    fs.mkdirSync(cwd, { recursive: true });
    fs.writeFileSync(path.join(cwd, 'README.md'), `# ${project}\n`);
    const model = `${name}-large`;
    fs.writeFileSync(path.join(space, 'settings.json'), js({ provider: name, theme: DARK ? 'dark' : 'light', autoTitles: false, providers: { [name]: { type: 'openai-compatible', label: name === 'acme' ? 'Acme' : 'Globex', baseURL: `http://127.0.0.1:${mock.port}/v1`, model } } }));
    const dir = path.join(space, 'data', 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    const now = Date.now();
    const midnight = new Date(new Date(now).setHours(0, 0, 0, 0)).getTime();
    let first;
    for (const [title, part] of sessions) {
      const id = require('node:crypto').randomUUID();
      first ??= id;
      const when = midnight + Math.floor((now - midnight) * part);
      fs.writeFileSync(path.join(dir, `${id}.json`), js({ id, title, createdAt: when, updatedAt: when, titleLocked: true, cwd, messages: [{ role: 'user', content: `${title}${title.endsWith('?') ? '' : '.'}` }, { role: 'assistant', content: name === 'acme' ? 'The price list of March is in `prices/2027-03.csv`, 412 lines. Three articles have no price yet.' : 'Of 40 photos, 38 have a clear count: 611 pallets. Two are too dark to say.' }] }));
    }
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'space-profile-'));
    let w = null;
    try {
      w = await open({ size: { width: 960, height: 600 }, project: cwd, profile, args: [`--space=${name}`] });
      await w.app.waitFor(`Boolean(document.querySelector('.space-mark'))`, 15_000, 'the space in the title bar');
      await w.app.click(`.session-item[data-id=${js(first)}]`);
      await w.app.evaluate(`(() => { for (const id of ['side-toggle', 'pane-toggle', 'rail-toggle']) { const b = document.getElementById(id); if (b && b.getAttribute('aria-pressed') === 'true') b.click(); } })()`);
      await sleep(2000);
      await w.shot(`space-${name}`);
    } finally {
      await w?.app.close();
      mock.server?.close?.();
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }
}

/** An organisation's file, as its administrator puts it on every Mac */
function organisation() {
  const managed = require('../test/support/managed.js');
  const org = managed.place(ROOT, fs.mkdtempSync(path.join(F.HOME, '.managed-')));
  org.write({
    limits: { usd: 5 },
    permissions: { deny: ['Read(~/secrets/**)'], ask: ['Bash(git push *)'] },
    tools: { off: ['browser_eval'] },
    audit: { off: false },
    policy: { allowedModes: ['plan', 'ask', 'acceptEdits'], use: { model: { allow: ['qwen3:*'] } }, features: { remoteControl: false } },
  });
  return { env: org.env({}) };
}

async function all() {
  try {
    makeProject();
    if (wants('flow')) await desk(flow);
    if (wants('setup')) await desk(setup, { size: { width: 1100, height: 1000 }, env: setupRepo() });
    if (wants('cases')) await desk(cases, { size: { width: 900, height: 900 } });
    if (wants('customize')) await desk(customize, { size: { width: 1180, height: 900 } });
    if (wants('organisation')) await desk((w, mock) => customize(w, mock, 'organisation'), { size: { width: 900, height: 900 }, before: organisation });
    if (wants('spaces')) await spaces();
  } finally {
    fs.rmSync(F.HOME, { recursive: true, force: true });
  }
}

// The website shows this very file (test/site.js)
module.exports = { FLOW };
if (require.main === module)
  all().then(
    () => process.exit(0), // the stand-in model may hold a connection open
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
