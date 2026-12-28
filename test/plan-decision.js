// Deciding a plan when its build cannot start, headless with the real App: with every run slot taken, or while the session
// compacts, "Build" is refused and changes nothing (the plan stays proposed, the mode stays Plan, the session still waits),
// so it works a moment later. "Keep planning" and a plan a feature takes for itself start no run and are never refused.
// Run: node test/plan-decision.js <projectDir>
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same, waitFor } = require('./support/check.js');
const { gate } = require('./support/mock-model.js');
const { runApp } = require('./support/run-app.js');

(async () => {
  const r = await runApp(projectDir, 'plan-decision', { permissionMode: 'plan' });
  const { app, rt, state, of, idle, call, sent } = r;
  const MAX_RUNNING = r.dist('config/index.js').subagentLimits(r.app.config()).maxTotal;
  const { PLAN_APPROVED_TEXT } = r.dist('agent/agent.js');
  const mode = () => app.config().permissionMode;
  /** (a plan's answer changes the mode of its own session only) */
  const modeOf = (id) => app.configFor(id).permissionMode;
  const planned = async (markdown = '1. Do it.') => {
    const S = rt.create({ foreground: false }).id;
    state.replies.push({ toolCalls: [call('submit_plan', { title: 'The plan', markdown })] });
    rt.send(S, 'plan it');
    await idle(S);
    return { S, plan: Object.values(rt.get(S).plans)[0] };
  };
  const decide = (S, plan, decision) => {
    try {
      rt.respondPlan(S, plan.id, decision);
      return 'ok';
    } catch (err) {
      return err.message;
    }
  };
  const fill = () => {
    const held = gate();
    const ids = Array.from({ length: MAX_RUNNING }, (_, i) => {
      const id = rt.create({ foreground: false }).id;
      state.replies.push({ content: 'done', held });
      rt.send(id, `busy ${i}`);
      return id;
    });
    return { held, ids };
  };

  // ---- 1: every slot is taken ----
  const a = await planned();
  const b = await planned();
  const c = await planned();
  check('1: the plan waits, in Plan mode', a.plan.status === 'proposed' && rt.status(a.S).attention === 'plan' && mode() === 'plan');
  let busy = fill();
  check('1: every slot is taken', rt.running().length === MAX_RUNNING);
  r.events.length = 0;
  const refused = decide(a.S, a.plan, 'build-ask');
  check('1: Build is refused, and says why', refused === `${MAX_RUNNING} sessions are already running. Stop or wait for one, then try again.`, refused);
  check('1: … and nothing changed', a.plan.status === 'proposed' && rt.status(a.S).attention === 'plan' && mode() === 'plan' && !of(a.S).length, { plan: a.plan.status, mode: mode(), events: of(a.S) });
  check('1: "Keep planning" is not refused', decide(b.S, b.plan, 'keep') === 'ok' && b.plan.status === 'rejected' && !rt.status(b.S).attention);
  const claimed = [];
  const off = rt.claimPlans((id, plan, decision) => id === c.S && claimed.push([plan.id, decision]) > 0);
  c.plan.kind = 'dream';
  check('1: nor is a plan a feature takes for itself', decide(c.S, c.plan, 'build-ask') === 'ok' && same(claimed, [[c.plan.id, 'build-ask']]) && c.plan.status === 'approved' && mode() === 'plan', claimed);
  off();
  busy.held.open();
  await waitFor(() => rt.running().length === 0, 5000, 'the others to end');
  state.replies.push({ content: 'built' });
  check('1: when there is room again it is approved', decide(a.S, a.plan, 'build-acceptEdits') === 'ok' && a.plan.status === 'approved' && modeOf(a.S) === 'acceptEdits' && mode() === 'plan', [modeOf(a.S), mode()]);
  await idle(a.S);
  check('1: … and built', of(a.S, 'assistant_message').at(-1)?.text === 'built' && sent(-1).some((t) => t.includes(PLAN_APPROVED_TEXT)));
  check('1: a decided plan cannot be decided again', decide(a.S, a.plan, 'build-ask') === 'This plan was already decided.');

  // ---- 2: the session compacts ----
  app.updateConfig({ permissionMode: 'plan' });
  const d = await planned();
  rt.agentFor(d.S).compacting = true;
  check('2: refused while the session compacts, with nothing changed', /^Compacting the context\. Try again in a moment\.$/.test(decide(d.S, d.plan, 'build-ask')) && d.plan.status === 'proposed' && mode() === 'plan');
  rt.agentFor(d.S).compacting = false;
  state.replies.push({ content: 'built too' });
  check('2: and approved after it', decide(d.S, d.plan, 'build-ask') === 'ok' && modeOf(d.S) === 'ask', modeOf(d.S));
  await idle(d.S);

  r.mock.close();
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
