// Live check of handing a kit over and keeping it in step, in the real app: a file of yours that an update changed too is
// marked until you look at both changes or take the plugin's; the review of an update says what holds until you agree;
// the version you have moves to another address; a flow of yours is told from the plugin's; and the page of cases says
// what a try did not reach.
// It takes about three minutes. Run: npm run build && node test/live/kit-handover.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker } = require('./rig.js');

const js = (v) => JSON.stringify(v);
const root = path.resolve(__dirname, '..', '..');

(async () => {
  const { check, done } = checker();
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-handover-'));
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-handover-work-')));
  const project = path.join(tmp, 'claims');
  const kit = path.join(tmp, 'claims-kit');
  const config = path.join(tmp, 'config');
  const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text, null, 2)));
  const env = { SILO_HARNESS_CONFIG_DIR: config };
  const silo = (...args) => {
    const r = spawnSync(process.execPath, [path.join(root, 'bin/silo.js'), ...args], { cwd: project, env: { ...process.env, ...env, HOME: tmp, SILO_HARNESS_USER_DATA: path.join(tmp, 'data') }, encoding: 'utf8' });
    if (r.status) throw new Error(`silo ${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };
  const manifest = (version) => ({ name: 'claims-kit', displayName: 'Claims kit', version, description: 'Checks a claim against the policy, and has it signed.', author: { name: 'Fjord Insurance' } });
  const claim = (extra = '') => `---\nname: claim\ndescription: Checks one claim and has it signed\nasks:\n  claim: Which claim?\n---\n## Read\nRead claim {claim} and the policy it is under.\n${extra}\n## Sign\n- person: the adjuster\n- gets: Read\nIs this right?\n`;
  write(path.join(project, 'README.md'), 'Claims.\n');
  write(path.join(kit, '.claude-plugin/plugin.json'), manifest('1.0.0'));
  write(path.join(kit, 'flows/claim.md'), claim());
  write(path.join(kit, 'INSTRUCTIONS.md'), '- Amounts are in euros.\n- Never write to the policy folder.\n');
  write(path.join(kit, 'cases/claim-1042.md'), '---\nflow: claim\nanswers:\n  claim: "1042"\nexpect:\n  Read: covered\n---\n');
  write(path.join(kit, 'settings.json'), { permissionMode: 'acceptEdits' });
  write(path.join(kit, 'skills/policy/SKILL.md'), '---\nname: policy\ndescription: Finds the clause of a policy.\n---\n\nFind it.\n');
  silo('plugin', 'install', kit, '--yes', '--agree', 'permissionMode');
  write(path.join(config, 'plugins/claims-kit/flows/claim.md'), claim().replace('- person: the adjuster', '- person: Ingrid'));
  write(path.join(config, 'plugins/claims-kit/INSTRUCTIONS.md'), '- Amounts are in kroner.\n- Never write to the policy folder.\n');
  write(path.join(kit, '.claude-plugin/plugin.json'), manifest('1.1.0'));
  write(path.join(kit, 'flows/claim.md'), claim('\n## Double-check\nLook for a clause that says the opposite.\n'));
  write(path.join(kit, 'INSTRUCTIONS.md'), '- Amounts are in euros.\n- Never write to the policy folder.\n- Name the clause you go by.\n');
  silo('plugin', 'update', 'claims-kit', '--yes');

  const app = await launch({ project, mock: true, scale: 1, size: { width: 1280, height: 900 }, env, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const ev = (x) => app.evaluate(x);
  const text = (sel) => ev(`document.querySelector(${js(sel)})?.innerText ?? ''`);
  const size = (width, height) => app.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }).then(() => app.settle());
  const press = (label, inside, n = 0) => ev(`(() => { const b = [...document.querySelectorAll('button')].filter((b) => b.offsetParent && b.closest(${js(inside)}) && b.textContent.trim() === ${js(label)})[${n}]; b?.focus(); b?.click(); return !!b; })()`);
  /** The page at both widths, light and dark; nothing in it may stick out to the side */
  const shot = async (name, sel, block = 'start') => {
    for (const [width, height] of [[1280, 900], [960, 760]]) {
      await size(width, height);
      await ev(`document.querySelector(${js(sel)}).scrollIntoView({ block: ${js(block)} })`);
      await app.settle();
      check(`${name} at ${width}: nothing sticks out`, await ev(`(() => { const c = document.querySelector('.sp-content'); return c.scrollWidth <= c.clientWidth; })()`));
      await app.screenshotThemes(path.join(shots, `${name}-${width}`));
    }
    await size(1280, 900);
  };
  const rowEl = '#sp-row-plugin-claims-kit';
  try {
    // ---------- A file of yours that the update changed too ----------
    await app.openSettings('plugins');
    await app.waitFor(`document.querySelector('${rowEl}')`, 15_000, 'the row');
    check('the row says that an update changed files you changed too', /1\.1\.0 changed 2 files you changed too/.test(await text(rowEl)) && (await app.exists(`${rowEl} .status-dot.attention`)), await text(rowEl));
    await shot('moved-row', rowEl, 'center');
    await ev(`document.querySelector('${rowEl} .sp-row-text').click()`);
    check('… and its page which, with both changes one click away', /An update changed files you changed too[\s\S]*flows\/claim\.md[\s\S]*1\.1\.0 changed it too\. Yours is used\./.test(await text(rowEl)), await text(rowEl));
    const block = `${rowEl} .sp-plug-both`;
    await ev(`document.querySelectorAll('${block} .sp-disclosure')[1].click()`);
    await app.waitFor(`/The change in 1\\.1\\.0/.test(document.querySelector('${rowEl}').innerText)`, 5000, 'both changes');
    check('both are shown: yours, and the one of the new version', /Your change[\s\S]*Ingrid[\s\S]*The change in 1\.1\.0[\s\S]*Double-check/.test(await text(rowEl)), await text(rowEl));
    await app.waitFor(`/1\\.1\\.0 changed a file you changed too/.test(document.querySelector('${rowEl}').innerText)`, 5000, 'one looked at');
    check('one you looked at is counted no longer, and stays open', /Double-check/.test(await text(rowEl)));
    await shot('moved-open', `${rowEl} .sp-plug-both.open`, 'center');
    await press('Use the plugin’s', rowEl);
    await app.waitFor(`!/INSTRUCTIONS\\.md/.test(document.querySelector('${rowEl} .trust-changes').innerText)`, 5000, 'theirs in place');
    check('theirs taken: it is in place, yours is beside the plugin, and nothing waits any more', /Name the clause/.test(fs.readFileSync(path.join(config, 'plugins/claims-kit/INSTRUCTIONS.md'), 'utf8')) && /Files of yours an update replaced/.test(await text(rowEl)) && !(await app.exists(`${rowEl} .status-dot.attention`)), await text(rowEl));
    await shot('moved-taken', rowEl);

    // ---------- What an update ends ----------
    write(path.join(kit, '.claude-plugin/plugin.json'), manifest('1.2.0'));
    write(path.join(kit, 'settings.json'), { permissionMode: 'auto' });
    await press('Look for a newer one', rowEl);
    const card = '.sp-plug-review';
    await app.waitFor(`document.querySelector('${card}')`, 15_000, 'the review');
    check('the review says what holds until you agree, by the names of the modes', /Default mode[\s\S]*Accept edits[\s\S]*Auto[\s\S]*Until you agree: Ask \(you had agreed to Accept edits\)/.test(await text(card)), await text(card));
    await shot('until-review', `${card} .sp-plug-sets`, 'center');
    await press('Update', card);
    await app.waitFor(`/Updated to 1\\.2\\.0/.test(document.querySelector('${rowEl}').innerText)`, 15_000, 'the update');
    await shot('until-row', `${rowEl} .sp-plug-sets`, 'center');
    check('… and its row, while it waits', /1 setting waits for your yes/.test(await text(rowEl)) && /Until you agree: Ask/.test(await text(rowEl)) && (await ev(`oc.getConfig().then((c) => c.permissionMode)`)) === 'ask', await text(rowEl));

    // ---------- The same version from another place ----------
    const shop = path.join(tmp, 'fjord-kits/claims-kit');
    fs.cpSync(kit, shop, { recursive: true });
    const look = async (from) => {
      await ev(`document.querySelector('#plugins-new').click(); [...document.querySelectorAll('#sp-sec-plugins [role="menuitem"]')].find((b) => /^Import/.test(b.textContent.trim())).click()`);
      await app.fill('#plugin-link', from);
      await press('Look inside', '#plugin-form');
      await app.waitFor(`document.querySelector('${card}')`, 15_000, 'the review');
    };
    await look(shop);
    check('the version that is here, from another place: only its address would change', /This version is installed, from .*claims-kit\. Its updates would come from .*fjord-kits\/claims-kit from now on\./.test(await text(card)), await text(card));
    await shot('moves-review', card);
    await press('Change the source', card);
    await app.waitFor(`/It comes from .*fjord-kits/.test(document.querySelector('${rowEl}').innerText)`, 15_000, 'the move');
    check('… and does, with your file still over it', /Yours in place of its own: flows\/claim\.md/.test(await text(rowEl)), await text(rowEl));
    await shot('moves-done', rowEl);

    // ---------- A flow of yours with the name of one of the plugin's ----------
    write(path.join(config, 'flows/claim.md'), `${claim()}\n## Result\nWrite the letter.\n`.replace('Read claim {claim}', '- gives: one of covered, refused\nRead claim {claim}'));
    await app.waitFor(`/Your flow claim is used instead of its own, which is claims-kit:claim\\./.test(document.querySelector('${rowEl}').innerText)`, 15_000, 'yours beside it');
    await shot('instead-plugin', `${rowEl} .sp-plug-detail`);
    await app.openSettings('flows');
    await app.waitFor(`/claims-kit:claim/.test(document.querySelector('.sp-content').innerText)`, 15_000, 'both flows');
    check('Settings names both, and which of them the name stands for', /Yours, instead of the one of claims-kit/.test(await text('.sp-content')), await text('.sp-content'));
    await ev(`[...document.querySelectorAll('.sp-row-text')].find((r) => /claims-kit:claim/.test(r.innerText)).click()`);
    await app.waitFor(`/Comes with the plugin/.test(document.querySelector('.sp-content').innerText)`, 5000, 'the text of the plugin\'s');
    check('… and the plugin by its own name', /Comes with the plugin claims-kit/i.test(await text('.sp-content')), await text('.sp-content'));
    await shot('instead-flows', '.sp-content .sp-row', 'center');

    // ---------- A case that ends at a signature ----------
    await ev(`document.querySelector('dialog[open]').close()`);
    app.mock.state.replies.push({ content: '', toolCalls: [{ id: 'r1', name: 'finish_step', args: { outcome: 'done', result: 'covered' } }] });
    await app.click('#customize-row');
    await app.waitFor(`document.querySelector('[data-part=cases]')`, 8000, 'Customize');
    await app.click('[data-part=cases]');
    await app.waitFor(`document.querySelector('.case-row')`, 8000, 'the cases');
    await ev(`[...document.querySelectorAll('#page-view .pg-head-actions button')].find((b) => b.textContent === 'Run all').click()`);
    await app.waitFor(`[...document.querySelectorAll('dialog[open] button')].some((b) => b.textContent === 'Run')`, 8000, 'the question').then(() => ev(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Run').click()`), () => {});
    await app.waitFor(`/Passed|Failed|Did not run/.test(document.querySelector('.case-row').innerText)`, 40_000, 'the case is over');
    await ev(`document.querySelector('.case-try') || document.querySelector('.case-row').click()`);
    await app.waitFor(`document.querySelector('.case-try')`, 5000, 'its tries');
    check('a case that ended at a signature says what was not tried', /Ended at "Sign": "Result" was not tried/.test(await text('#page-view')), await text('#page-view'));
    for (const [width, height] of [[1280, 900], [960, 760]]) {
      await size(width, height);
      await app.screenshotThemes(path.join(shots, `case-${width}`));
    }
  } catch (err) {
    check('the run went through', false, err instanceof Error ? err.message : String(err));
    await app.screenshot(path.join(shots, 'failed.png')).catch(() => undefined);
  }
  check('no errors in the page', !app.errors().length, app.errors());
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
