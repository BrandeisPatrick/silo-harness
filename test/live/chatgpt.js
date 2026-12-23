// Live check of "Continue with ChatGPT" in the real app, with a stand-in for OpenAI in its main process (its fetch
// and shell.openExternal; test/support/mock-openai.js): a fresh app offers the plan on the welcome screen, waits for
// the browser and can give up, says once that the plan is in use; a run with a tool call works on it, the model menu
// says so, a usage limit has its button; Settings → Models has the account, a second one, sign out and remove.
// Run: npm run build && node test/live/chatgpt.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, evalAt, sleep } = require('./rig.js');

const js = (v) => JSON.stringify(v);

(async () => {
  const { check, done } = checker();
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-chatgpt-'));
  const project = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-chatgpt-project-'))), 'notes');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'todo.md'), '# To do\n\n- [x] Pick a font\n- [ ] Write the intro\n- [ ] Send it to Kim\n');
  const inspectPort = 20000 + Math.floor(Math.random() * 20000);
  // As on a first launch: Ollama chosen, and nothing answering there
  const config = { provider: 'ollama', ollama: { baseURL: 'http://127.0.0.1:11987/v1', model: 'qwen3:8b', numCtx: 16384, think: 'auto' }, portkey: { baseURL: 'https://api.portkey.ai/v1', apiKey: '', model: '' }, autoTitles: false };
  const app = await launch({ project, mock: true, mode: 'bypass', size: { width: 1440, height: 900 }, config, env: { PORTKEY_API_KEY: '' }, args: [`--inspect=${inspectPort}`, ...(process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean)] });
  const ev = (x) => app.evaluate(x);
  const main = async (x) => evalAt((await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json())[0].webSocketDebuggerUrl, x);
  const ai = (x) => main(`(() => { const ai = global.__ai; return ${x}; })()`);
  const text = (sel) => ev(`(document.querySelector(${js(sel)})?.innerText ?? '').replace(/\\s+/g, ' ').trim()`);
  const line = (id) => text(`.setup-item[data-id="${id}"]`);
  const row = (id) => ev(`(() => { const r = document.querySelector('#sp-row-${id}'); return !r || r.hidden || !r.offsetParent ? '' : [...r.querySelectorAll('.sp-row-name, .sp-row-desc:not([hidden]), .sp-problem:not([hidden]), button:not([hidden]), .sp-status')].filter((e) => e.offsetParent).map((e) => e.innerText.trim()).filter(Boolean).join(' | '); })()`);
  const press = (sel, label) => ev(`(() => { const b = [...document.querySelectorAll(${js(`${sel} button`)})].find((x) => x.offsetParent && x.innerText.trim() === ${js(label)}); if (!b) return false; b.click(); return true; })()`);
  const idle = () => app.waitFor(`(async () => { const l = await oc.sessions.list(); return l.length > 0 && l.every((m) => !m.status?.running); })()`, 15_000, 'the run to end');
  const offer = `.setup-item[data-id="chatgpt"]`;
  try {
    // The stand-in, in the app's main process; the browser answers when `go` is called
    await main(`(() => { const load = process.mainModule.require; const ai = (global.__ai = load(${js(path.join(__dirname, '../support/mock-openai.js'))}).mockOpenAI()); global.__opened = []; load('electron').shell.openExternal = async (u) => { global.__opened.push(u); if (u.startsWith('https://auth.openai.com/')) global.__go = () => ai.browse(u); }; return true; })()`);
    await app.waitFor(`document.querySelector('${offer}')`, 15_000, 'the offer on the welcome screen');
    if ((await ev(`document.querySelector('#pane-toggle').getAttribute('aria-pressed')`)) === 'true') await app.click('#pane-toggle');

    // ---------- The welcome screen ----------
    check('a fresh app without Ollama offers the plan', (await line('chatgpt')) === 'Use your ChatGPT plan Continue with ChatGPT' && /Ollama/.test(await line('ollama')), await text('#setup-strip'));
    await app.screenshotThemes(path.join(shots, '01-welcome'));
    await press(offer, 'Continue with ChatGPT');
    await app.waitFor(`/Waiting for your browser/.test(document.querySelector('${offer}').innerText)`, 5000, 'the wait');
    check('it opens OpenAI’s page in the browser and waits', (await main('global.__opened.at(-1)')).startsWith('https://auth.openai.com/api/accounts/authorize?client_id=dynamic_agent_client&agent_name_hint=Silo+Harness'), await line('chatgpt'));
    await press(offer, 'Cancel');
    await app.waitFor(`/Continue with ChatGPT/.test(document.querySelector('${offer}').innerText)`, 5000, 'the offer again');
    check('Cancel gives it up without an error', !(await ev(`Boolean(document.querySelector('.inline-error'))`)) && (await ai('ai.tokenCalls.length')) === 0);
    await press(offer, 'Continue with ChatGPT');
    await app.waitFor(`/Waiting for your browser/.test(document.querySelector('${offer}').innerText)`, 5000, 'the wait');
    await sleep(100);
    await main('global.__go()');
    await app.waitFor(`document.querySelector('#confirm-dialog').open`, 8000, 'the first-time note');
    check('the first time it says that the plan is in use, with one button', (await text('#confirm-title')) === "You're using your ChatGPT plan" && (await ev(`[...document.querySelectorAll('#confirm-dialog button')].filter((b) => b.offsetParent).map((b) => b.innerText).join()`)) === 'Got it', await text('#confirm-dialog'));
    await app.screenshot(path.join(shots, '02-in-use.png'));
    await app.click('#confirm-ok');
    await app.waitFor(`document.querySelector('#model-btn').innerText.includes('GPT-6 Sol')`, 5000, 'the model');
    check('the plan’s first model is chosen, and nothing is missing any more', await ev(`document.querySelector('#setup-strip').hidden && !document.querySelector('#conn-banner:not([hidden])')`), await text('#model-btn'));
    const saved = () => JSON.parse(fs.readFileSync(path.join(app.profile, 'config.json'), 'utf8'));
    check('it is kept as a provider without a secret', saved().provider === 'chatgpt' && js(saved().providers.chatgpt) === js({ type: 'chatgpt', model: 'gpt-6-sol' }) && (fs.statSync(path.join(app.profile, 'chatgpt.json')).mode & 0o777) === 0o600, saved().providers);

    // ---------- A run on it ----------
    await ai(`ai.replies.push(${js({ reasoning: 'r-1', summary: 'The list is in todo.md', text: 'I will read your list.', calls: [{ id: 'c1', name: 'read_file', args: { path: 'todo.md' } }] })}, ${js({ text: 'Two things are left:\n\n1. Write the intro\n2. Send it to Kim' })})`);
    await app.send('What is left on my to-do list?');
    await app.waitFor(`/Send it to Kim/.test(document.querySelector('#messages').innerText)`, 15_000, 'the answer');
    await idle();
    const [q1, q2] = await ai('ai.requests.slice(-2)');
    check('a run with a tool call works', q1.tools[0].tools.some((t) => t.name === 'read_file') && q2.input.some((i) => i.type === 'function_call_output' && /Write the intro/.test(js(i.output))), q2.input.map((i) => i.type ?? i.role));
    check('the model gets its reasoning back with the result', q2.input.some((i) => i.type === 'reasoning' && i.encrypted_content === 'r-1'));
    check('the context meter knows the model’s window', /400|K/.test(await ev(`document.querySelector('#context-meter').dataset.tip + document.querySelector('#context-meter').innerText`)), await ev(`document.querySelector('#context-meter').dataset.tip`));
    await app.click('#model-btn');
    await app.waitFor(`/GPT-6 Luna/.test(document.querySelector('.popover')?.innerText ?? '')`, 5000, 'the models');
    check('the model menu lists the plan’s models by name and says that the plan is in use', /GPT-6 Sol[\s\S]*GPT-6 Luna[\s\S]*Using ChatGPT plan\s+Manage usage/.test(await ev(`document.querySelector('.popover').innerText`)), await text('.popover'));
    await app.screenshotThemes(path.join(shots, '03-run'));
    await ev(`[...document.querySelectorAll('.popover [role^="menuitem"]')].find((b) => /Using ChatGPT plan/.test(b.innerText)).click()`);
    check('Manage usage opens ChatGPT’s page', (await main('global.__opened.at(-1)')) === 'https://chatgpt.com/settings/usage');

    // ---------- The limit ----------
    await ai(`ai.replies.push(${js({ status: 429, error: { message: 'Limit', code: 'subscription_sharing_usage_limit_exceeded' } })})`);
    const asked = await ai('ai.requests.length');
    await app.send('Now write the intro');
    await app.waitFor(`document.querySelector('.msg.system.error .btn')`, 10_000, 'the limit');
    await idle();
    check('a usage limit is one line with its button, asked once', (await text('.msg.system.error')) === "You have reached a ChatGPT usage limit: your plan's, or the one set for Silo. Manage usage" && (await ai('ai.requests.length')) === asked + 1, await text('.msg.system.error'));
    await app.screenshotThemes(path.join(shots, '04-limit'));
    await app.send('/cost');
    await app.waitFor(`/On your ChatGPT plan/.test(document.querySelector('#messages').innerText)`, 5000, '/cost');
    check('/cost has tokens and no dollars', !/\$/.test(await ev(`[...document.querySelectorAll('.msg.system')].at(-1).innerText`)), await ev(`[...document.querySelectorAll('.msg.system')].at(-1).innerText`));

    // ---------- Settings → Models ----------
    await app.openSettings('model');
    await app.waitFor(`/Ready/.test(document.querySelector('#sp-row-provider').innerText)`, 8000, 'Ready');
    check('the account in place of a key', (await row('chatgpt-account')) === 'Account | sam@example.com | Sign out' && (await row('provider-apiKey')) === '' && (await row('chatgpt-usage')) === 'Usage | Your plan, or a limit for Silo. | Manage usage', [await row('chatgpt-account'), await row('chatgpt-usage')]);
    check('no offer while one is in use', (await row('chatgpt-offer')) === '');
    await app.screenshotThemes(path.join(shots, '05-settings'));
    await app.click('#chatgpt-account');
    await ev(`[...document.querySelectorAll("[role=option]")].find((x) => /Add another account/.test(x.innerText)).click()`);
    await app.waitFor(`/Waiting for your browser/.test(document.querySelector('#sp-row-chatgpt-account').innerText)`, 5000, 'the second sign-in');
    // Kim's plan has other models
    await ai(`(ai.who = ${js({ sub: 'user-2', email: 'kim@example.com' })}, ai.allModels = ai.models, ai.models = [{ slug: 'gpt-6-terra', display_name: 'GPT-6 Terra', visibility: 'list' }])`);
    await sleep(100);
    await main('global.__go()');
    await app.waitFor(`/kim@example.com/.test(document.querySelector('#sp-row-chatgpt-account').innerText)`, 8000, 'the second account');
    await app.waitFor(`/GPT-6 Terra/.test(document.querySelector('#sp-row-provider-model').innerText)`, 5000, 'a model of the second plan');
    check('a second account, on a model its plan has, and no second note', !(await ev(`document.querySelector('#confirm-dialog').open`)) && saved().providers.chatgpt.model === 'gpt-6-terra');
    await ai(`(ai.models = ai.allModels)`);
    await app.click('#chatgpt-account');
    await ev(`[...document.querySelectorAll("[role=option]")].find((x) => /sam@example.com/.test(x.innerText)).click()`);
    await app.waitFor(`/sam@example.com/.test(document.querySelector('#sp-row-chatgpt-account').innerText)`, 5000, 'the first account again');
    await app.waitFor(`/GPT-6 Sol/.test(document.querySelector('#sp-row-provider-model').innerText)`, 5000, 'a model of the first plan');
    check('one click goes back to the first, and to a model it has', saved().providers.chatgpt.model === 'gpt-6-sol');
    await press('#sp-row-chatgpt-account', 'Sign out');
    await app.waitFor(`/Signed out/.test(document.querySelector('#sp-row-provider').innerText)`, 8000, 'signed out');
    check('Sign out: OpenAI is told, and the row offers to sign in', (await ai('ai.revoked.length')) === 1 && (await row('chatgpt-account')) === 'Account | Continue with ChatGPT', await row('chatgpt-account'));
    await app.screenshot(path.join(shots, '06-signed-out.png'));
    await ai(`(ai.who = ${js({ sub: 'user-1', email: 'sam@example.com' })}, ai.consent = 'deny')`);
    await press('#sp-row-chatgpt-account', 'Continue with ChatGPT');
    await sleep(200);
    await main('global.__go()');
    await app.waitFor(`/did not allow/.test(document.querySelector('#sp-row-chatgpt-account').innerText)`, 8000, 'the refusal');
    check('declined: said in the row', /You did not allow Silo to use your ChatGPT plan\. Nothing was changed\./.test(await row('chatgpt-account')), await row('chatgpt-account'));
    await ai(`(ai.consent = 'allow')`);
    await press('#sp-row-chatgpt-account', 'Continue with ChatGPT');
    await sleep(200);
    await main('global.__go()');
    await app.waitFor(`/sam@example.com/.test(document.querySelector('#sp-row-chatgpt-account').innerText)`, 8000, 'signed in again');
    check('signed in again with the same registration', (await ai(`ai.authorizations.at(-1).client_id`)) === 'client-1' && !/did not allow/.test(await row('chatgpt-account')), await row('chatgpt-account'));
    await ev(`document.querySelector('.sp-connection > summary, .sp-connection button').click()`);
    await press('#sp-row-provider-remove', 'Remove…');
    await app.waitFor(`document.querySelector('#confirm-dialog').open`, 5000, 'the question');
    await app.click('#confirm-ok');
    await app.waitFor(`!document.querySelector('#sp-row-chatgpt-offer').hidden`, 8000, 'the offer');
    check('Remove signs every account out and Settings offers the plan again', (await ai('ai.refresh.size')) === 0 || !/at-|rt-/.test(fs.readFileSync(path.join(app.profile, 'chatgpt.json'), 'utf8')), await row('chatgpt-offer'));
    await app.screenshot(path.join(shots, '07-offer.png'));

    check('every request with a token went to OpenAI', await ai(`ai.seen.filter((s) => s.token).every((s) => /^https:\\/\\/(auth|api)\\.openai\\.com\\//.test(s.url))`));
    const secrets = /\b(at|rt)-[0-9a-f]{24}/;
    check('no token in the log, the settings or the page', !secrets.test(app.logs.join('\n')) && !secrets.test(js(saved())) && !secrets.test(await ev('(async () => document.documentElement.outerHTML + JSON.stringify(await oc.getConfig()))()')));
    check('no errors in the page', app.errors().length === 0, app.errors());
  } catch (err) {
    check('the script ran to its end', false, String(err?.stack ?? err));
    await app.screenshot(path.join(shots, 'failed.png')).catch(() => undefined);
  }
  console.log(`Screenshots: ${shots}`);
  await app.close();
  process.exit(done() ? 1 : 0);
})();
