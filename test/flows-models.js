// The models of a flow's steps, looked at before it starts: a limit in dollars that cannot hold is said before the money
// is spent, and a model its provider does not have is a mistake in the file.
// Run: npm run build && node test/flows-models.js
const path = require('node:path');
const { flowApp, gives } = require('./support/flow-app.js');
const { check, done, same, sleep } = require('./support/check.js');

async function soon(fn, tries = 100) {
  for (let i = 0; i < tries && !(await fn()); i++) await sleep(20);
}

(async () => {
  const t = await flowApp('flows-models', { cfg: {} });
  const gateway = (port, more = {}) => ({ type: 'openai-compatible', label: 'Gateway', baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'k', model: 'acme-large', models: ['acme-large', 'acme-small'], ...more });
  t.open();
  t.app.updateConfig({ providers: { gateway: gateway(t.port) }, prices: { mock: { input: 1, output: 1 }, 'acme-small': { input: 1, output: 1 } } });
  t.state.models = ['acme-large', 'acme-small', 'acme-extra'];
  const session = t.app.runtime.foregroundId();
  const flow = (name, steps, top = '') => t.flow(name, `---\nname: ${name}\ndescription: A test.\n${top}---\n${steps}`);
  const limits = (name) => t.rpc('flows.limits', session, name);

  // ---------- A limit in dollars ----------
  t.script.Write = gives('Written.');
  flow('dear', '## Write\nWrite.', 'limits: $2, 15 min\nmodel: gateway:acme-large\n');
  let l = await limits('dear');
  check('without a price the limit in dollars is not named as one that holds, and why is said', same(l.limits, { minutes: 15 }) && l.unheld === 'The price of acme-large is not known, so the limit of $2 cannot hold: the run stops only at 15 min. Set its price under "prices" in settings.json, or a limit in tokens.', l);
  flow('priced', '## Write\nWrite.', 'limits: $2, 15 min\nmodel: gateway:acme-small\n');
  l = await limits('priced');
  check('with one it holds, and nothing is said', same(l, { limits: { usd: 2, minutes: 15 } }), l);
  flow('some', '## Write\n- model: gateway:acme-large\nWrite.\n\n## Again\n- model: gateway:acme-small\nWrite.', 'limits: $2, 500k tokens\n');
  l = await limits('some');
  check('where only some of its models have a price, those do not count toward it that have none', same(l.limits, { usd: 2, minutes: 60, tokens: 500_000 }) && l.unheld === 'The price of acme-large is not known, so what it costs does not count toward the limit of $2. Set its price under "prices" in settings.json.', l);
  flow('mine', '## Write\nWrite.\n\n## Look\n- person: you\nGood?');
  l = await limits('mine');
  check("a step without a model of its own goes by the session's, and the limits are those that would hold", same(l, { limits: { usd: 5, minutes: 60 } }), l);
  t.app.updateConfig({ prices: {} });
  l = await limits('mine');
  check('… also when that has no price', same(l.limits, { minutes: 60 }) && /^The price of mock is not known, so the limit of \$5 cannot hold/.test(l.unheld), l);
  flow('local', '## Write\nWrite.', 'model: ollama:qwen3\n');
  l = await limits('local');
  check("a model on this Mac costs nothing: the limit holds", l.unheld === undefined && l.limits.usd === 5, l);
  flow('signs', '## Look\n- person: you\nGood?');
  l = await limits('signs');
  check('nor is anything said of a flow no model works in', l.unheld === undefined, l);
  t.app.updateConfig({ prices: { mock: { input: 1, output: 1 }, 'acme-small': { input: 1, output: 1 } } });
  const { notice } = await t.rpc('commands.run', 'flow', 'dear');
  check('/flow says it as it starts', /^Started the flow "dear"\. The price of acme-large is not known, so the limit of \$2 cannot hold/.test(notice), notice);
  t.flow('theirs', '---\nname: theirs\ndescription: A test.\nlimits: $2, 15 min\nmodel: gateway:acme-large\n---\n## Write\nWrite.', path.join(t.project, '.silo-harness', 'flows'));
  const { consent } = await t.rpc('flows.start', session, 'theirs', {});
  check('what one agrees to names the limits that hold, and why the other does not', consent.runs.includes('Stops and asks at: 15 min') && consent.runs.some((x) => /cannot hold/.test(x)), consent);

  // ---------- A model its provider does not have ----------
  const problems = (name) => t.rpc('flows.list', session).then((all) => all.find((f) => f.name === name)?.problems ?? null);
  flow('typo', '## Write\nWrite.\n\n## Again\n- model: gateway:acme-smal\nWrite.');
  let p;
  await soon(async () => (p = await problems('typo'))?.length);
  check('a model the provider does not list is a mistake, with its line and the one that was meant', same(p, [{ line: 9, text: 'model: Gateway has no model "acme-smal". Did you mean "acme-small"?' }]), p);
  check('… and the window hears that there is one now', t.pushes.some((x) => x.channel === 'flows:changed'));
  const no = await t.flows.start({ name: 'typo', cwd: t.project, sessionId: session, answers: {} });
  check('it does not start', !no.ok && /acme-smal/.test(no.error), no);
  flow('extra', '## Write\nWrite.', 'model: gateway:acme-extra\n');
  check('one that only the service lists is there', same(await problems('extra'), []));
  flow('nobody', '## Write\nWrite.', 'model: gatewy:acme-large\n');
  p = await problems('nobody');
  check('a provider that is not there is a mistake too', p.length === 1 && p[0].line === 4 && /^model: there is no provider "gatewy" here\. Did you mean "gateway"\?/.test(p[0].text), p);
  flow('far', '## Write\nWrite.', 'model: gateway:something-else\n');
  p = await problems('far');
  check('without one like it, it says what to do when the provider has it', p.length === 1 && /has no model "something-else"\. .*"models" of that provider/.test(p[0].text), p);
  for (const model of ['acme-large-latest', 'team/acme-large', 'acme-large:free']) flow(model.replace(/\W/g, '-'), '## Write\nWrite.', `model: gateway:${model}\n`);
  const named = await Promise.all(['acme-large-latest', 'team-acme-large', 'acme-large-free'].map(problems));
  check('names a service takes and does not list as such are no mistakes', same(named, [[], [], []]), named);

  // One that cannot say which it has is believed
  t.app.updateConfig((c) => ({ ...c, providers: { ...c.providers, away: gateway(1), keyless: gateway(t.port, { type: 'anthropic', apiKey: '', keyEnv: 'NO_SUCH_KEY_HERE' }) } }));
  flow('away', '## Write\nWrite.', 'model: away:whatever\n');
  flow('keyless', '## Write\nWrite.', 'model: keyless:whatever\n');
  await problems('away');
  await sleep(600);
  check('a provider that does not answer, or has no key, is not said to lack it', same([await problems('away'), await problems('keyless')], [[], []]), [await problems('away'), await problems('keyless')]);
  t.state.modelsStatus = 404;
  t.app.updateConfig((c) => ({ ...c, providers: { ...c.providers, plain: gateway(t.port, { label: 'Plain', models: ['one-model'], model: 'one-model' }) } }));
  flow('plain', '## Write\nWrite.', 'model: plain:one-modle\n');
  await soon(async () => (p = await problems('plain'))?.length);
  check('one that has no list: what the settings name is worth a warning, and it can start', p?.length === 1 && p[0].warning && /^model: "one-modle" is not among the "models" of Plain in settings\.json, and .* Did you mean "one-model"\?$/.test(p[0].text), p);
  t.app.updateConfig((c) => ({ ...c, providers: { ...c.providers, plain: gateway(t.port, { label: 'Bare', models: [], model: 'one-model' }) } }));
  await problems('plain');
  await sleep(300);
  check('… and nothing is said when they name none', same(await problems('plain'), []), await problems('plain'));
  await t.end();
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
