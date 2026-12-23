// Live check of a mod that gives the agent tools, with the mock model: the offer card names the tools, the agent loads
// and calls them, one that changes something asks first and one that only reads does not, the mod's own page answers and
// shows what it was given, and Settings → Mods lists them. A hidden worker page answers the same way.
// Run: npm run build && node test/live/mod-tools.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, writeMod, modPage } = require('./rig.js');

const { check, done } = checker();
const js = (v) => JSON.stringify(v);

const NOTES = modPage(
  `<style>
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--h-space-2, 8px); }
  li { display: grid; grid-template-columns: auto 1fr; gap: 8px; align-items: baseline; }
  li::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--accent, #b4552d); transform: translateY(-2px); }
</style>
<ul id="list"></ul>`,
  `
  let notes = [];
  const show = () => {
    list.replaceChildren(...notes.map((n) => Object.assign(document.createElement('li'), { textContent: n })));
    harness.ui.setBadge(notes.length);
  };
  harness.tools.on('add_note', async ({ text }) => {
    notes.push(text);
    show();
    await harness.storage.set('notes', notes);
    return 'Added. ' + notes.length + ' notes in all.';
  });
  harness.tools.on('read_notes', () => notes);
  harness.ready.then(async () => { notes = (await harness.storage.get('notes')) || []; show(); });
`,
);
const tool = (name, description, properties = {}, more = {}) => ({ name, description, parameters: { type: 'object', properties, required: Object.keys(properties) }, ...more });

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-modtools-')));
  fs.writeFileSync(path.join(project, 'README.md'), '# Shop\n');
  const app = await launch({ mode: 'ask', mock: true, project, size: { width: 1440, height: 900 }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const ev = (x) => app.evaluate(x);
  const text = (sel) => ev(`document.querySelector(${js(sel)})?.innerText ?? null`);
  const view = (key) => ev(`window.__oc_debug.mods.views().find((v) => v.key === ${js(key)}) ?? null`);
  const userMods = path.join(app.profile, 'home-config', 'mods');
  const reply = (...list) => app.mock.state.replies.push(...list);
  const call = (id, name, args = {}) => ({ id, name, args });
  const results = () => app.mock.state.requests.at(-1).payload.messages.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, m.content]);
  try {
    // ---------- 1. The offer says what it gives ----------
    writeMod(
      userMods,
      'notes',
      {
        name: 'Notes',
        description: 'A list of notes beside the chat, which the agent can add to.',
        icon: 'list',
        permissions: ['tools'],
        contributes: {
          views: [{ id: 'main', title: 'Notes', entry: 'panel.html', seat: 'rail', order: 5 }],
          tools: [tool('add_note', "Add a line to the user's notes panel. Use it when the user asks to remember or note something.", { text: { type: 'string' } }), tool('read_notes', "Read the lines in the user's notes panel.", {}, { readOnly: true })],
        },
      },
      { 'panel.html': NOTES },
    );
    await app.waitFor(`Boolean(document.querySelector('.mod-offer[data-mod="notes"] .mod-offer-on'))`, 10_000, 'the offer card');
    const offer = await text('.mod-offer[data-mod="notes"]');
    check('the offer names the tools it would give', /Give the agent tools/.test(offer) && /add_note, read_notes/.test(offer), offer);
    await app.screenshotOf(path.join(shots, 'mod-tools-offer-light.png'), '.mod-offer[data-mod="notes"]', 12);
    await app.click('.mod-offer[data-mod="notes"] .mod-offer-on');
    await app.waitFor(`window.__oc_debug.mods.views().some((v) => v.key === 'notes/main' && v.hello && v.tools.length === 2)`, 10_000, 'the panel to answer the tools');
    check('turned on: the panel answers both', true, (await view('notes/main')).tools);

    // ---------- 2. The agent uses them ----------
    const line = (id, t) => call(id, 'mcp__mod_notes__add_note', { text: t });
    reply(
      { content: 'I will keep those in your notes.', toolCalls: [line('n1', 'Ship the coupon fix on Thursday')] },
      { content: '', toolCalls: [line('n2', 'Ask Ana about the tax rounding')] },
      { content: '', toolCalls: [call('n3', 'mcp__mod_notes__read_notes')] },
      { content: 'Both are in your notes panel.' },
    );
    await app.send('Note that the coupon fix ships on Thursday, and that I should ask Ana about the tax rounding');
    await app.waitFor(`Boolean(document.querySelector('.approval:not(.decided)'))`, 10_000, 'the card');
    await app.settle();
    const card = await text('.approval:not(.decided)');
    check('one that changes something asks, by the name of the mod', /Notes/.test(card) && /Thursday/.test(card), card);
    await app.screenshotThemes(path.join(shots, 'mod-tools-card'));
    check('… and the page has heard nothing yet', (await app.frameEval('mod://notes', `document.querySelectorAll('li').length`)) === 0);
    await ev(`document.querySelector('.approval:not(.decided) .btn.more').click()`);
    await app.waitFor(`document.querySelectorAll('[role^="menuitem"]').length > 0`, 5000, 'the wider answers');
    const wider = await ev(`[...document.querySelectorAll('[role^="menuitem"]')].map((i) => i.innerText.replace(/\\s+/g, ' ').trim()).filter((t) => /Notes/.test(t))`);
    check('… with the mod in the wider answers', wider.some((t) => t.startsWith('Allow Notes for this session')), wider);
    await app.realClick(`[...document.querySelectorAll('[role^="menuitem"]')].find((i) => i.innerText.includes('Allow Notes for this session'))`);
    await app.waitIdle();
    const got = Object.fromEntries(results());
    check('the page\'s answers are what the agent reads', got.n1 === 'Added. 1 notes in all.' && got.n2 === 'Added. 2 notes in all.' && same(got.n3, ['Ship the coupon fix on Thursday', 'Ask Ana about the tax rounding']), got);
    check('… and the read-only one asked nothing', (await app.count('.approval:not(.decided)')) === 0);
    check('the panel shows what it was given', (await app.frameEval('mod://notes', `[...document.querySelectorAll('li')].map((l) => l.textContent).join('|')`)) === 'Ship the coupon fix on Thursday|Ask Ana about the tax rounding');
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'mod-tools'));

    // ---------- 3. A hidden page, right after it was turned on ----------
    writeMod(
      userMods,
      'rates',
      { name: 'Exchange rates', permissions: ['tools'], contributes: { views: [{ id: 'main', title: 'Rates', entry: 'worker.html', seat: 'worker' }], tools: [tool('convert', 'Convert an amount.', { amount: { type: 'number' } }, { readOnly: true }), tool('broken', 'Fails.', {}, { readOnly: true }), tool('silent', 'Says nothing.', {}, { readOnly: true, timeout: 1 })] } },
      { 'worker.html': modPage('', `harness.tools.on('convert', ({ amount }) => ({ eur: amount * 2 })); harness.tools.on('broken', () => { throw new Error('no rate for today'); }); harness.tools.on('silent', () => new Promise(() => {}));`) },
    );
    await app.waitFor(`window.__oc_debug.mods.list().some((m) => m.key === 'rates')`, 10_000, 'the second mod');
    reply({ content: '', toolCalls: [call('r1', 'mcp__mod_rates__convert', { amount: 21 }), call('r2', 'mcp__mod_rates__broken'), call('r3', 'mcp__mod_rates__silent')] }, { content: '42 euros.' });
    await ev(`oc.rpc('mods.setEnabled', 'rates', true)`);
    await app.send('What is 21 in euros?');
    await app.waitIdle();
    const r = Object.fromEntries(results());
    check('a worker answers a call sent while it was still loading', /"eur": 42/.test(r.r1 ?? ''), r.r1);
    check('a handler that throws, and one that never answers, are told to the agent', r.r2 === 'Error: no rate for today' && /did not answer within 1 s/.test(r.r3 ?? ''), [r.r2, r.r3]);

    // ---------- 4. Settings ----------
    await app.openSettings('mods');
    await ev(`document.querySelector('#sp-row-mod-notes .sp-mod-expand')?.click()`);
    await ev(`document.querySelector('#sp-row-mod-notes').scrollIntoView({ block: 'start' })`);
    await app.settle();
    await app.settle();
    const page = await text('#sp-sec-mods');
    check('Settings → Mods lists the tools', /add_note, a tool for the agent: Add a line/.test(page) && /read_notes, a tool for the agent/.test(page));
    await app.screenshot(path.join(shots, 'mod-tools-settings-light.png'));
    await app.key('Escape');

    // ---------- 5. Off again ----------
    await ev(`oc.rpc('mods.setEnabled', 'notes', false)`);
    reply({ content: '', toolCalls: [call('o1', 'mcp__mod_notes__read_notes')] }, { content: 'They are gone.' });
    await app.send('Read my notes');
    await app.waitIdle();
    check('turned off: the agent has them no more', /^Error: /.test(Object.fromEntries(results()).o1 ?? ''), Object.fromEntries(results()).o1);
    check('no errors in the window', app.errors().filter((e) => !/no rate for today/.test(e)).length === 0, app.errors());
  } catch (err) {
    check('the run', false, String((err && err.stack) || err));
  } finally {
    await app.close();
  }
  console.log(`screenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});

/** Whether JSON text holds this value */
function same(textOfJson, value) {
  try {
    return JSON.stringify(JSON.parse(textOfJson)) === JSON.stringify(value);
  } catch {
    return false;
  }
}
