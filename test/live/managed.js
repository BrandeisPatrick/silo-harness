// Live check of an organisation's managed settings in the real window: Settings shows what is locked, by whom and where
// the file is; the modes, models and features that are not allowed are grey with the reason; an approval card offers no
// lasting yes; the Browser pane says why a page is not opened; and a file that cannot be used stops every run and says so.
// Run: npm run build && node test/live/managed.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, match } = require('./rig.js');
const { classifierReply } = require('../support/mock-model.js');
const managed = require('../support/managed.js');

const { check, done } = checker();
const root = path.join(__dirname, '..', '..');

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const org = managed.place(root);
  const asked = [];
  const site = http.createServer((req, res) => (asked.push(req.headers.host), res.end('<title>A page</title><h1>Hello</h1><img src="http://127.0.0.1:1/x.png">')));
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const port = site.address().port;
  // The list the mock model's service gives (set below, once it runs)
  const MODELS = ['mock-model', 'mock-large'];
  const POLICY = {
    allowedModes: ['ask', 'acceptEdits', 'plan'],
    managedRulesOnly: true,
    managedHooksOnly: true,
    features: { voice: false, remoteControl: false, mods: false, plugins: false, schedules: false, flows: false },
    use: { model: { deny: ['mock-large'] }, web: { deny: [`localhost:${port}`] } },
  };
  const FILE = {
    maxTurns: 12,
    network: { proxy: 'http://org:secret-word@proxy.example.com:8080', offline: true },
    skillsOff: ['review'],
    tools: { off: ['write_file'] },
    browser: { sensitive: ['mail.example.com'] },
    permissions: { allow: ['Bash(git status)'], deny: ['Read(~/secrets/**)'] },
    hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/usr/bin/true' }] }] },
    policy: POLICY,
  };
  org.write(FILE);
  const app = await launch({ mode: 'bypass', mock: true, size: { width: 1200, height: 800 }, env: org.env({}), args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  app.mock.state.models = MODELS;
  const text = (sel) => app.evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`);
  const lockOf = (row) => app.evaluate(`document.querySelector('#sp-row-${row} .sp-lock')?.title ?? ''`);
  const page = async (name) => {
    await app.openSettings(name);
    await app.settle();
  };
  const close = async () => {
    await app.evaluate(`document.querySelector('#settings-close').click()`);
    await app.waitFor(`!document.querySelector('#settings').open`, 5000, 'Settings to close');
    await app.settle();
  };
  try {
    check('Bypass is not allowed: the session starts in a stricter mode', (await app.evaluate(`document.querySelector('#mode-btn').dataset.mode`)) === 'acceptEdits');
    await app.evaluate(`document.querySelector('#mode-btn').click()`);
    await app.settle();
    const items = await app.evaluate(`[...document.querySelectorAll('.mode-menu .pop-item')].map((b) => [b.querySelector('.pop-title').textContent, b.disabled, b.querySelector('.pop-desc').textContent])`);
    check('the mode menu: what is not allowed is grey, with the reason', items.length === 5 && items.filter((i) => i[1]).map((i) => i[0]).join() === 'Auto,Bypass' && items.filter((i) => i[1]).every((i) => /Your organisation does not allow/.test(i[2])), items);
    await app.screenshotThemes(path.join(shots, 'mode-menu'));
    await app.evaluate(`document.querySelector('.mode-menu .pop-item:not(:disabled)').click()`);
    await app.settle();

    await page('general');
    check('a value it sets: locked, and whose it is', (await lockOf('maxTurns')) === 'Set by your organisation' && (await app.evaluate(`document.querySelector('#maxTurns').disabled && document.querySelector('#maxTurns').value === '12'`)));
    check('voice input: off, with the reason', /turned off voice input/.test(await text('#sp-row-voice-provider .sp-row-desc')) && (await app.evaluate(`document.querySelector('#voice-provider').disabled`)));
    await app.evaluate(`document.querySelector('#sp-row-maxTurns').closest('.sp-advanced')?.dispatchEvent(new CustomEvent('sp-open'))`);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'general'));
    await page('permissions');
    check('Permissions: the modes not allowed are grey in the row too', (await app.evaluate(`[...document.querySelectorAll('#permissionMode label.refused')].map((l) => l.textContent + '|' + l.title + '|' + l.querySelector('input').disabled).join()`)).replace(/\|Your organisation does not allow [^|]*/g, '|no') === 'Auto|no|true,Bypass|no|true' && (await text('#sp-row-permissionMode .sp-row-desc')).startsWith('Your organisation allows no Auto or Bypass. Edits run'), await text('#sp-row-permissionMode'));
    check('… its rules are shown as its own', /Your organisation, from/.test(await text('#rules-managed-for')) && /Bash\(git status\)/.test(await text('#rules-managed')) && /Only your organisation's allow rules/.test(await text('#rules-managed-only')));
    await app.screenshotThemes(path.join(shots, 'permissions'));
    await page('developer');
    check('Developer: this copy is managed, with the file and each lock', (await text('#sp-row-file-managed')).includes('Managed by your organisation') && (await app.evaluate(`document.querySelector('#sp-row-file-managed .sp-row-desc').title`)) === org.file && /Off: voice input/.test(await text('#sp-row-file-managed .sp-managed-locks')), await text('#sp-row-file-managed'));
    check('… the way to the network it set, with its lock and without the password', /proxy\.example\.com:8080/.test(await text('#sp-row-network-proxy')) && !/secret-word/.test(await text('#sp-sec-developer')) && (await lockOf('network-proxy')) === 'Set by your organisation' && (await lockOf('network-offline')) === 'Set by your organisation' && (await app.evaluate(`!document.querySelector('#sp-row-network-offline').hidden`)), await text('#sp-row-network-proxy'));
    await app.screenshotThemes(path.join(shots, 'developer'));
    await app.evaluate(`document.querySelector('#sp-row-network-proxy').scrollIntoView({ block: 'center' })`);
    await app.settle();
    await app.screenshot(path.join(shots, 'network.png'));
    await page('hooks');
    await app.waitFor(`document.querySelector('#sp-sec-hooks .sp-hook')`, 5000, 'its hook');
    check('Hooks: its own is on and locked, no other runs, and none can be added', /Organisation/.test(await text('#sp-sec-hooks .sp-hook')) && (await app.evaluate(`(() => { const i = document.querySelector('#sp-sec-hooks .sp-hook input.switch'); return i.checked && i.disabled && i.parentElement.querySelector('.sp-lock').title; })()`)) === 'Set by your organisation' && /allows only its own hooks/.test(await text('#sp-sec-hooks')) && (await app.evaluate(`document.querySelector('#hooks-add').hidden`)), await text('#sp-sec-hooks'));
    await app.screenshotThemes(path.join(shots, 'hooks'));
    await page('tools');
    await app.waitFor(`document.querySelector('#sp-row-tool-browser_click')`, 5000, 'the tools');
    check('Tools: what it took away is off and locked, and says whose word it is', (await lockOf('tool-write_file')) === 'Set by your organisation' && /Off by your organisation/.test(await text('#sp-row-tool-write_file')) && (await app.evaluate(`document.querySelector('#sp-row-tool-write_file input.switch').disabled && !document.querySelector('#sp-row-tool-read_file input.switch').disabled`)), await text('#sp-row-tool-write_file'));
    await app.evaluate(`document.querySelector('#sp-row-tool-write_file').closest('.sp-advanced, .sp-disclosure, .sp-tools')?.dispatchEvent(new CustomEvent('sp-open'))`);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'tools'));
    const heads = await app.evaluate(`[...document.querySelectorAll('#sp-sec-tools .sp-disclosure-row')].map((r) => [r.innerText.replace(/\\s+/g, ' ').trim(), !!r.querySelector('.sp-lock'), r.querySelector('input.switch')?.disabled])`);
    check('… and a whole kind it took away has the lock on its own row', heads.some(([, lock, off]) => lock && off) && heads.every(([, lock, off]) => lock === off), heads);
    await page('remote');
    check('Remote control: grey, with the reason', /turned off remote control/.test(await text('#sp-row-remote-enabled')) && (await app.evaluate(`document.querySelector('#sp-row-remote-enabled input').disabled`)));
    await app.screenshot(path.join(shots, 'remote.png'));
    await page('plugins');
    check('Plugins: nothing can be added, with the reason', /turned off plugins/.test(await text('#sp-sec-plugins .sp-off-note')) && (await app.evaluate(`document.querySelector('#plugins-new').disabled`)));
    await app.screenshot(path.join(shots, 'plugins.png'));
    await page('mods');
    check('Mods: only those of the app', /turned off mods/.test(await text('#sp-sec-mods .sp-off-note')) && (await app.evaluate(`document.querySelector('#sp-row-mods-safe input').disabled`)));
    await app.screenshot(path.join(shots, 'mods.png'));
    await page('skills');
    check('Skills: one it turned off stays off', (await app.evaluate(`(() => { const r = [...document.querySelectorAll('#sp-sec-skills .sp-part')].find((x) => x.querySelector('.sp-row-name').textContent === 'review'); const i = r?.querySelector('input.switch'); return !!i && i.disabled && !i.checked && r.querySelector('.sp-lock').title; })()`)) === 'Set by your organisation');
    await page('model');
    check('the safety check: a model not allowed cannot be chosen', await app.evaluate(`(() => { const o = [...document.querySelectorAll('#autoMode-model option')].find((x) => /mock-large/.test(x.value)); return !!o && o.disabled && /\\(not allowed\\)/.test(o.textContent); })()`), await text('#autoMode-model'));
    await app.screenshot(path.join(shots, 'model.png'));
    await page('agents');
    check('sub-sessions: the modes not allowed cannot be chosen', (await app.evaluate(`[...document.querySelectorAll('#subagents-mode option')].filter((o) => o.disabled && /\\(not allowed\\)$/.test(o.textContent) && /does not allow/.test(o.title)).map((o) => o.value).join()`)) === 'auto,bypass', await text('#subagents-mode'));
    await close();

    // A command that asks: this time or not at all
    app.mock.state.replies.push({ toolCalls: [{ name: 'bash', args: { command: 'touch x.txt' } }] }, { content: 'Done.' });
    await app.evaluate(`void oc.sessions.current().then((s) => oc.send(s.id, 'Make a file', []))`);
    await app.waitFor(`document.querySelector('.approval')`, 10_000, 'the card');
    await app.settle();
    const card = await text('.approval');
    check('an approval: no lasting yes, and why', /Only your organisation's allow rules count here/.test(card) && !/this session|this project/i.test(card.replace(/Only your.*here\./, '')), card);
    await app.screenshotThemes(path.join(shots, 'approval'));
    await app.evaluate(`[...document.querySelectorAll('.approval button')].find((b) => /allow/i.test(b.textContent)).click()`);
    await app.waitIdle();

    // A plan: built only in a mode there is
    org.write({ ...FILE, policy: { ...POLICY, allowedModes: ['ask', 'plan'] } });
    await app.waitFor(`oc.getConfig().then((c) => !!c.managed?.modes.acceptEdits)`, 8000, 'the new file');
    app.mock.state.replies.push({ toolCalls: [{ name: 'submit_plan', args: { title: 'A plan', markdown: '1. Do it.' } }] }, { content: 'There.' });
    await app.evaluate(`oc.sessions.list().then((l) => oc.rpc('sessions.setMode', l[0].id, 'plan'))`);
    await app.evaluate(`void oc.sessions.current().then((s) => oc.send(s.id, 'Plan it', []))`);
    await app.waitFor(`document.querySelector('#plan-build-accept')`, 10_000, 'the plan');
    await app.waitFor(`oc.sessions.list().then((l) => l.every((m) => !m.status?.running))`, 10_000, 'the run to end');
    await app.settle();
    check('a plan: the build in a mode that is not allowed is grey, with the reason', await app.evaluate(`(() => { const [a, b] = ['#plan-build-accept', '#plan-build'].map((s) => document.querySelector(s)); return a.disabled && /does not allow Accept edits/.test(a.title) && !b.disabled; })()`));
    await app.screenshot(path.join(shots, 'plan.png'));

    // What Auto mode blocked: this time or not at all
    org.write({ ...FILE, policy: { ...POLICY, allowedModes: ['ask', 'auto'] } });
    await app.waitFor(`oc.getConfig().then((c) => !!c.managed?.modes.plan)`, 8000, 'the new file');
    app.mock.state.replies.length = 0; // (a submitted plan ends its run, so what came after it was not asked for)
    app.mock.state.replies.push({ content: '', toolCalls: [{ name: 'bash', args: { command: 'touch y.txt' } }], when: match.userSays('Make y.txt') }, classifierReply('block', '[User Boundary] not asked for'), { content: 'Left.', when: match.afterTool() });
    await app.evaluate(`oc.sessions.current().then((s) => oc.rpc('sessions.setMode', s.id, 'auto').then(() => void oc.send(s.id, 'Make y.txt', [])))`);
    await app.waitFor(`document.querySelector('#messages .auto-blocked')`, 15_000, 'the blocked row');
    const ways = await app.evaluate(`[...document.querySelectorAll('#messages .auto-blocked button')].map((b) => b.textContent).join()`);
    check('blocked by Auto mode: once, and nothing for good', ways === 'Allow once and retry', ways);
    await app.waitFor(`oc.sessions.list().then((l) => l.every((m) => !m.status?.running))`, 10_000, 'the run to end');
    org.write(FILE);

    // The Browser pane
    const ix = `document.querySelector('#browser-interstitial')`;
    await app.evaluate(`void oc.rpc('browser.newTab', 'http://localhost:${port}/').catch(() => {})`);
    await app.waitFor(`${ix} && !${ix}.hidden`, 15_000, 'the page that says why');
    await app.settle();
    await app.screenshot(path.join(shots, 'browser.png'));
    check('Browser: the site gets no request, and the pane says why', asked.length === 0 && /This page is not opened/.test(await text('#browser-interstitial')) && /Your organisation does not allow/.test(await text('#browser-interstitial')), await text('#browser-interstitial'));
    check('… with no way past it', await app.evaluate(`!${ix}.querySelector('.ix-proceed') || ${ix}.querySelector('.ix-proceed').hidden`));
    // A page that is allowed (a file of the project's, as a page the agent wrote) and loads a part from that site
    fs.writeFileSync(path.join(app.project, 'parts.html'), `<title>waiting</title><img src="http://localhost:${port}/a.png" onerror="document.title = 'parts done'" onload="document.title = 'parts loaded'">`);
    await app.evaluate(`void oc.rpc('browser.newTab', ${JSON.stringify(`file://${path.join(app.project, 'parts.html')}`)}).catch(() => {})`);
    await app.waitFor(`/parts (done|loaded)/.test(document.querySelector('#side-pane, #browser-pane, body').textContent)`, 15_000, 'the page with the parts');
    check('… nor is a request for a part of another page sent', asked.length === 0, asked);

    // The Scheduled page
    await app.click('#scheduled-row');
    await app.waitFor(`!!document.querySelector('#scheduled-body')`, 5000, 'the Scheduled page');
    await app.settle();
    check('Scheduled: nothing new, with the reason', (await text('#scheduled-empty h2')) === 'Turned off by your organisation' && !(await app.evaluate(`[...document.querySelectorAll('#page-view button')].some((b) => b.offsetParent && /New task|Create|templates/i.test(b.textContent))`)), await text('#page-view'));
    await app.screenshotThemes(path.join(shots, 'scheduled'));
    await app.click('#new-session-btn');
    await app.waitFor(`document.querySelector('#page-view')?.hidden !== false`, 5000, 'the chat again');
    await app.settle();

    // Customize says it row by row
    await app.click('#customize-row');
    await app.waitFor(`document.querySelectorAll('.part-row').length > 10`, 5000, 'the parts');
    await app.settle();
    const part = (id) => text(`.part-row[data-part="${id}"] .part-value`);
    const heldBy = (id) => app.evaluate(`document.querySelector('.part-row[data-part="${id}"]').innerText.replace(/\\s+/g, ' ')`);
    check('Customize: what is off says so and whose word it is', (await Promise.all(['flows', 'mods', 'plugins'].map(part))).every((t) => t === 'Off') && /Organisation/.test(await heldBy('flows')), await heldBy('flows'));
    check('… and what is limited, how', /Limited · Organisation\. /.test(await heldBy('permissions')) && /Limited · Organisation\. /.test(await heldBy('model')), [await heldBy('permissions'), await heldBy('model')]);
    await app.screenshotThemes(path.join(shots, 'customize'));
    await app.click('#new-session-btn');
    await app.waitFor(`document.querySelector('#page-view')?.hidden !== false`, 5000, 'the chat again');

    // The Flow tab
    await app.key('f', { meta: true, shift: true });
    await app.waitFor(`document.querySelector('#flow-pane .changes-empty')?.offsetParent`, 10_000, 'the empty Flow tab');
    check('the Flow tab with no flow: turned off, and no New flow', /Turned off by your organisation\./.test(await text('#flow-pane .changes-empty')) && (await app.evaluate(`[...document.querySelectorAll('#flow-pane button')].every((b) => !b.offsetParent || b.innerText.trim() !== 'New flow')`)));
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'flows-empty'));
    await app.key('f', { meta: true, shift: true });
    const flows = path.join(app.project, '.silo-harness', 'flows');
    fs.mkdirSync(flows, { recursive: true });
    fs.writeFileSync(path.join(flows, 'weekly.md'), '---\nname: weekly\ndescription: Gathers the figures of a week.\n---\n## Write\nWrite it.\n');
    const inFlow = (label) => app.evaluate(`[...document.querySelectorAll('#flow-pane button')].filter((b) => b.offsetParent && b.innerText.trim() === ${JSON.stringify(label)}).map((b) => b.disabled).join()`);
    await app.key('f', { meta: true, shift: true });
    await app.waitFor(`document.querySelector('#flow-pane .flow-row')?.offsetParent`, 10_000, 'the flow in its list');
    await app.settle();
    check('the Flow tab: flows are off, with the reason, and none is new', /turned off flows/.test(await text('#flow-pane .flow-notice')) && (await inFlow('New flow')) === '', [await text('#flow-pane'), await inFlow('New flow')]);
    await app.screenshotThemes(path.join(shots, 'flows'));
    await app.click('#flow-pane .flow-row');
    await app.settle();
    check('… and none starts', /turned off flows/.test(await text('#flow-pane .flow-notice')) && (await inFlow('Start')) === 'true', await inFlow('Start'));
    await app.screenshot(path.join(shots, 'flow.png'));
    await app.key('f', { meta: true, shift: true });
    await app.settle();

    // The model menu
    await app.evaluate(`document.querySelector('#model-btn').click()`);
    await app.waitFor(`[...document.querySelectorAll('.popover .pop-item')].some((b) => /mock-large/.test(b.textContent))`, 5000, 'the models');
    await app.settle();
    check('the model menu: one not allowed is grey, with the reason', await app.evaluate(`(() => { const b = [...document.querySelectorAll('.popover .pop-item')].find((x) => /mock-large/.test(x.querySelector('.pop-title').textContent)); return b.disabled && /Your organisation does not allow/.test(b.querySelector('.pop-desc').textContent); })()`), await text('.popover'));
    await app.screenshot(path.join(shots, 'model-menu.png'));
    await app.evaluate(`document.querySelector('#model-btn').click()`);
    // The Environment panel's switch
    const env = await app.evaluate(`oc.rpc('remote.status')`);
    check('remote control: the switch elsewhere learns the reason too', /turned off remote control/.test(env.refused ?? ''), env);

    // The file breaks while the app is open
    org.write('{ "policy": ');
    await app.waitFor(`!document.querySelector('#conn-banner').hidden`, 8000, 'the banner');
    check('a file that cannot be used: the window says why no run starts', /No run can start: .*managed-settings\.json/.test(await text('#conn-text')), await text('#conn-text'));
    const sent = await app.evaluate(`oc.sessions.current().then((s) => oc.send(s.id, 'Hello', []))`);
    check('… and none does', sent && sent.ok === false && /No run can start/.test(sent.error), sent);
    await app.screenshotThemes(path.join(shots, 'broken'));
    await page('developer');
    await app.screenshot(path.join(shots, 'developer-broken.png'));
    await close();
    org.clear();
    await app.waitFor(`document.querySelector('#conn-banner').hidden`, 8000, 'the banner to go');
    check('without the file nothing is locked', await app.evaluate(`oc.getConfig().then((c) => !c.managed)`));

    // Plugins it requires: one that is there, and one that is not yet
    const made = (name) => {
      const dir = path.join(app.project, 'plugins', name);
      fs.mkdirSync(path.join(dir, 'skills', 'house-style'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'skills', 'house-style', 'SKILL.md'), '---\nname: house-style\ndescription: How we write.\n---\nShort.\n');
      return dir;
    };
    const late = path.join(app.project, 'plugins', 'acme-late');
    org.write({ plugins: { required: [{ source: made('acme-setup') }, { source: late }] } });
    await page('plugins');
    await app.waitFor(`!!document.querySelector('#sp-row-plugin-acme-setup .sp-lock')`, 10_000, 'the plugin');
    await app.settle();
    const row = await app.evaluate(`(() => { const r = document.querySelector('#sp-row-plugin-acme-setup'); return { off: r.querySelector('.switch').disabled, on: r.querySelector('.switch').checked, why: r.querySelector('.sp-lock').title, remove: [...r.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Remove') }; })()`);
    check('a plugin it requires: installed by itself, on, with a lock and no way to remove it', row.off && row.on && !row.remove && /requires it/.test(row.why), row);
    const said = await app.evaluate(`[...document.querySelectorAll('#settings .sp-note')].filter((n) => n.offsetParent).map((n) => n.textContent)`);
    check('… one that is not there is named, with the reason', said.length === 1 && /acme-late, which your organisation requires, is not in use: .*is not a folder/.test(said[0]), said);
    await app.screenshotThemes(path.join(shots, 'plugins-required'));
    await app.evaluate(`document.querySelector('#sp-row-plugin-acme-setup .sp-open').click()`);
    const inside = await app.evaluate(`(() => { const d = document.querySelector('#sp-row-plugin-acme-setup .sp-plug-detail'); return { open: d.offsetParent !== null, buttons: [...d.querySelectorAll('button')].map((b) => b.textContent.trim()) }; })()`);
    check('… open too: a look for a newer one, and no Remove', inside.open && inside.buttons.includes('Look for a newer one') && !inside.buttons.includes('Remove'), inside);
    await app.screenshotThemes(path.join(shots, 'plugins-required-open'));
    await close();
    org.write({ plugins: { required: [{ source: made('acme-setup') }, { source: late }], failClosed: true } });
    await app.waitFor(`!document.querySelector('#conn-banner').hidden`, 8000, 'the banner');
    check('failClosed: the window says why no run starts', /No run can start\. The plugin .*acme-late/.test(await text('#conn-text')), await text('#conn-text'));
    made('acme-late');
    org.write({ plugins: { required: [{ source: made('acme-setup') }, { source: late }], failClosed: true }, maxTurns: 30 });
    await app.waitFor(`document.querySelector('#conn-banner').hidden`, 10_000, 'the banner to go');
    check('… until it is there', true);

    // One it takes only as it was signed, with a file that was changed since
    const signed = made('acme-signed');
    execFileSync(process.execPath, [path.join(root, 'bin', 'silo.js'), 'plugin', 'sign', signed, '--key-file', path.join(app.profile, 'acme.pem'), '--new-key'], { env: { ...process.env, HOME: app.profile } });
    const { key } = JSON.parse(fs.readFileSync(path.join(signed, '.silo-signature.json'), 'utf8'));
    org.write({ plugins: { keys: { Acme: key }, required: [{ source: signed, signedBy: 'Acme' }] }, policy: { use: { plugin: { allow: [{ signedBy: 'Acme' }] } } } });
    await page('plugins');
    await app.waitFor(`!!document.querySelector('#sp-row-plugin-acme-signed .sp-lock')`, 10_000, 'the signed one');
    await close();
    fs.appendFileSync(path.join(app.profile, 'home-config', 'plugins', 'acme-signed', 'skills', 'house-style', 'SKILL.md'), 'Mine.\n');
    // (a look at its files holds for a second)
    await new Promise((r) => setTimeout(r, 1200));
    await page('plugins');
    const line = await app.evaluate(`(() => { const r = document.querySelector('#sp-row-plugin-acme-signed'); const l = r.querySelector(':scope > .sp-plug-unused'); if (!l) return r.innerText; const [a, b, name] = [l.getBoundingClientRect(), r.querySelector('.sp-row-text').getBoundingClientRect(), r.querySelector('.sp-row-desc').getBoundingClientRect()]; return { text: l.innerText, below: a.top >= b.bottom, left: Math.round(a.left - name.left) }; })()`);
    check('one that is allowed only as it was signed: the row says that your change is not used, under its line', /only as it was signed, so what you changed in it is not used: skills\/house-style\/SKILL\.md/.test(line.text) && line.below && line.left === 0, line);
    const not = await app.evaluate(`(() => { const r = document.querySelector('#sp-row-plugin-acme-late'); const d = r.querySelector('.sp-row-desc'); const s = r.querySelector('.switch'); return { text: d.innerText, cut: d.scrollWidth > d.clientWidth, on: s.checked, off: s.disabled }; })()`);
    check('… and one it allows no more is off, with the whole reason', /that are not signed by Acme\.$/.test(not.text) && !not.cut && !not.on && not.off, not);
    await app.screenshotThemes(path.join(shots, 'plugins-unused'));
  } catch (err) {
    check('went through', false, err.stack);
    await app.screenshot(path.join(shots, 'crash.png')).catch(() => {});
  } finally {
    await app.close();
    site.close();
    org.end();
  }
  process.exit(done() ? 1 : 0);
})();
