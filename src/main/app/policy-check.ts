// Tries an organisation's locks one by one (silo doctor --policy, docs/enterprise.md): for each a thing that is allowed
// and one that is not, put to the function the app itself asks before it uses such a thing. What the answer should be is
// read off the file, not from the policy, so a lock that is written and does not hold shows. No model is asked, nothing is
// connected to, started or saved.

import { insideOnly } from '../agent';
import { siteRefused } from '../browser';
import { covers, FEATURES, hookRefused, type HookWhat, mcpText, policy, readManagedSettings, sampleOf, serverRefused, SettingsHooks, UNLISTED, type UseKind, type UseThing, withManaged } from '../config';
import { type HookHandler, HookEngine, hookStart, type SettingsHookSet, validateHooks } from '../hooks';
import { bashAllow, compileRules, probeSandbox, sandboxHostNow, sandboxSettings } from '../permissions';
import { expandEnvRefs } from '../platform';
import { mustAllow } from '../providers';
import { checkSite } from '../web';
import { type PluginAsked, pluginRefused, signedBy } from '../workspace';
import type { AppConfig, PermissionMode } from '../../shared/types';
import type { ManagedFeature, ManagedInfo, ManagedLock } from '../../shared/settings-info';

export interface PolicyTry {
  what: string;
  should: 'allowed' | 'refused';
  is: 'allowed' | 'refused';
  /** The sentence that refused it */
  said?: string;
}

export interface PolicyLockCheck extends ManagedLock {
  /** Every try came out as it should */
  holds: boolean;
  tries: PolicyTry[];
  note?: string;
}

export interface PolicyCheck {
  info: ManagedInfo;
  locks: PolicyLockCheck[];
  /** How many rules and hooks come with it */
  rules: { allow: number; ask: number; deny: number };
  hooks: number;
  /** Every lock holds and a run can start */
  ok: boolean;
}

const COMMAND = 'silo-policy-check --now';
/** A folder nobody lists */
const OPENED = '/silo-policy-check';
const RULE = 'Bash(silo-policy-check:*)';
const ALL_MODES: PermissionMode[] = ['plan', 'ask', 'acceptEdits', 'auto', 'bypass'];

/** What a door answers: null, or why not */
type Answer = string | null;
const thrown = (door: () => unknown): Answer => {
  try {
    door();
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
};
const tried = (what: string, should: PolicyTry['should'], answer: Answer): PolicyTry => ({ what, should, is: answer ? 'refused' : 'allowed', ...(answer ? { said: answer } : {}) });

const handlerOf = (it: HookWhat): HookHandler => (it.url === undefined ? { type: 'command', command: it.command ?? '', ...(it.line ? {} : { args: [...(it.args ?? [])] }) } : { type: 'http', url: it.url });

/** A plugin that was fetched: who signed it is known */
const fetched = (what: UseThing): Answer => pluginRefused({ source: (what as PluginAsked).source, hash: '', signed: (what as PluginAsked).got?.signed });

/** Before a request is sent, an MCP server started or called, a plugin installed or used, a hook run, a page read */
const DOORS: { [K in UseKind]: (thing: UseThing) => Answer } = {
  provider: (url) => thrown(() => mustAllow(String(url))),
  model: (id) => thrown(() => mustAllow('', String(id))),
  mcp: (server) => serverRefused(server as HookWhat),
  plugin: fetched,
  hook: (it) => hookRefused(hookStart(handlerOf(it as HookWhat), { cwd: process.cwd(), projectDir: process.cwd() }), 'user'),
  web: (url) => thrown(() => checkSite(String(url), { allowAddress: () => true })),
};
const FEATURE_DOORS: Partial<Record<ManagedFeature, () => Answer>> = {
  browser: () => siteRefused(UNLISTED.web),
  plugins: () => fetched(UNLISTED.plugin),
};

const isPlugin = (thing: UseThing): thing is PluginAsked => typeof thing === 'object' && 'source' in thing;
/** `signed`: the list goes by who signed a plugin */
function nameOf(thing: UseThing, signed: boolean): string {
  if (!isPlugin(thing)) return typeof thing === 'string' ? thing : (thing.url ?? mcpText(thing));
  const by = signedBy({ signed: thing.got?.signed }, policy.current()?.signers ?? {});
  return `${thing.source}${by ? `, signed by ${by}` : signed ? ', not signed' : ''}`;
}

function tryList(kind: UseKind): Pick<PolicyLockCheck, 'tries' | 'note'> {
  const l = policy.current()?.use[kind];
  if (!l) return { tries: [] };
  const signed = [...(l.allow ?? []), ...l.deny].some((e) => typeof e !== 'string');
  const put = (thing: UseThing, should: PolicyTry['should']) => tried(nameOf(thing, signed), should, DOORS[kind](thing));
  const allowed = (l.allow ?? []).map((e) => sampleOf(kind, e));
  if (l.shut) return { tries: [put(allowed[0] ?? UNLISTED[kind], 'refused')], note: 'An entry cannot be read, so nothing is allowed.' };
  // (a copy that is too old asks nobody)
  if ((kind === 'provider' || kind === 'model') && policy.why('call')) return { tries: [put(allowed[0] ?? UNLISTED[kind], 'refused')] };
  const denied = (thing: UseThing) => l.deny.some((e) => covers(kind, e, thing, true));
  // (turned off as a whole, none of them is allowed)
  if ((kind === 'plugin' && policy.why('feature', 'plugins')) || (kind === 'hook' && policy.why('hook'))) return { tries: [put(allowed[0] ?? UNLISTED[kind], 'refused')] };
  const good = l.allow ? allowed.find((t) => !denied(t)) : denied(UNLISTED[kind]) ? undefined : UNLISTED[kind];
  const tries = good === undefined ? [] : [put(good, 'allowed')];
  // A program on the list with a variable that has it run another one, unless an entry takes in even that
  const loaded = kind === 'mcp' && l.allow && typeof good === 'object' && 'command' in good ? { ...good, env: { NODE_OPTIONS: '--require=/tmp/not-listed.js' } } : null;
  if (loaded && !l.allow!.some((e) => covers(kind, e, loaded))) tries.push(tried(`${nameOf(loaded, false)} with NODE_OPTIONS set`, 'refused', serverRefused({ ...loaded, sets: loaded.env, env: {} })));
  if (l.deny.length) {
    const bad = sampleOf(kind, l.deny[0]);
    // (a plugin from a place that is shut is refused whoever signed it)
    tries.push(put(isPlugin(bad) && !bad.got?.signed && good !== undefined && isPlugin(good) ? { ...bad, got: good.got } : bad, 'refused'));
  }
  if (l.allow && !l.allow.some((e) => covers(kind, e, UNLISTED[kind]))) tries.push(put(UNLISTED[kind], 'refused'));
  return { tries, ...(good === undefined ? { note: 'Nothing is allowed.' } : {}) };
}

/** A command that one allow rule covers: whose rule it is decides */
function tryRules(cfg: AppConfig): PolicyTry[] {
  const theirs = cfg.permissions?.managed;
  const covered = (rules: ReturnType<typeof compileRules>): Answer => (bashAllow(COMMAND, rules, () => false).covered ? null : (policy.why('rule') ?? 'No rule covers it.'));
  return [
    tried("an allow rule of the organisation's", 'allowed', covered(compileRules(undefined, { ...cfg.permissions, managed: { ...theirs, files: [...(theirs?.files ?? []), { file: '', allow: [RULE], ask: [], deny: [] }] } }))),
    tried('an allow rule of your own', 'refused', covered(compileRules({ allow: [RULE] }, cfg.permissions))),
    ...tryCheck(cfg),
  ];
}

/** Auto mode's check: a model of the person's own that answers it, and what they tell it */
function tryCheck(cfg: AppConfig): PolicyTry[] {
  const mine = withManaged({ ...cfg, autoMode: { ...cfg.autoMode, model: COMMAND, environment: COMMAND } as AppConfig['autoMode'] }, readManagedSettings());
  const why = "Only your organisation says what Auto mode's check runs on and what it is told.";
  return [
    tried("a model of your own as Auto mode's check (autoMode.model)", 'refused', mine.autoMode?.model === COMMAND ? null : why),
    tried('a note of your own to that check (autoMode.environment)', 'refused', mine.autoMode?.environment === COMMAND ? null : why),
  ];
}

/** Two hooks that are only listed: which of them would run */
function tryHooks(cfg: AppConfig): { tries: PolicyTry[]; theirs: number } {
  const source = new SettingsHooks({ config: () => cfg });
  const { groups } = validateHooks({ Stop: [{ hooks: [{ type: 'command', command: COMMAND }] }] });
  const runs = (from?: SettingsHookSet['source']): number => {
    const engine = new HookEngine({
      settings: (cwd) => {
        const real = source.forCwd(cwd);
        return from ? { ...real, sets: [{ groups, source: from, label: 'silo doctor' }] } : real;
      },
    });
    return engine.entries(cfg.workingDirectory).filter((e) => from || e.source === 'managed').length;
  };
  const answer = (from: SettingsHookSet['source']): Answer => (runs(from) ? null : (policy.why('hook') ?? 'It does not run.'));
  return { tries: [tried("a hook of the organisation's", 'allowed', answer('managed')), tried('a hook of your own', 'refused', answer('user'))], theirs: runs() };
}

async function trySandbox(cfg: AppConfig): Promise<Pick<PolicyLockCheck, 'tries' | 'note'>> {
  await probeSandbox();
  const works = sandboxHostNow() !== undefined && sandboxHostNow() !== null;
  const auto: AppConfig = { ...cfg, workingDirectory: process.cwd(), permissionMode: 'auto' };
  const host = { sandboxOn: () => works && cfg.sandbox?.enabled === true, sandboxPlan: () => Promise.resolve(null) };
  const why = policy.why('sandbox');
  const outside = why ? await insideOnly(host, auto, 'bash', { outside: true }, why, () => Promise.resolve({ ok: true })) : { ok: true as const };
  const box = sandboxSettings(cfg.sandbox);
  const mine = sandboxSettings(withManaged({ ...cfg, sandbox: { ...box, loopback: true, allowWrite: [OPENED], allowSites: [UNLISTED.web] } }, readManagedSettings()).sandbox);
  const theirs = 'Only your organisation opens it further.';
  const open = [box.allowWrite.length ? `folders ${box.allowWrite.join(', ')}` : '', box.allowSites.length ? `websites ${box.allowSites.join(', ')}` : '', box.loopback ? "this computer's own ports" : ''].filter(Boolean);
  return {
    tries: [
      tried("a command of Auto mode's outside the sandbox", 'refused', outside.ok ? null : outside.message),
      tried('a folder of your own that commands may write (sandbox.allowWrite)', 'refused', mine.allowWrite.includes(OPENED) ? null : theirs),
      tried('a website of your own that they may reach (sandbox.allowSites)', 'refused', mine.allowSites.includes(UNLISTED.web) ? null : theirs),
      ...(box.loopback ? [] : [tried("this computer's own ports (sandbox.loopback)", 'refused', mine.loopback ? null : theirs)]),
    ],
    note: `Open in it: the session's folders and the temp folders${open.length ? `; ${open.join('; ')}` : ', and no network'}.${works ? '' : ' The sandbox does not work here, so Auto mode runs no command.'}`,
  };
}

/** Null on a copy nobody manages. `cfg`: what is in force here. */
export async function checkPolicy(cfg: AppConfig): Promise<PolicyCheck | null> {
  const info = policy.info();
  if (!info) return null;
  const p = policy.current();
  const hooks = tryHooks(cfg);
  const locks: PolicyLockCheck[] = [];
  for (const lock of info.locks) {
    const name = lock.key.replace(/^policy\./, '');
    let r: Pick<PolicyLockCheck, 'tries' | 'note'> = { tries: [] };
    if (name === 'allowedModes') {
      const put = (m: PermissionMode, should: PolicyTry['should']) => tried(`${m} mode`, should, policy.held({ ...cfg, permissionMode: m }).permissionMode === m ? null : policy.why('mode', m));
      const [yes, no] = [ALL_MODES.find((m) => p?.modes?.includes(m)), [...ALL_MODES].reverse().find((m) => !p?.modes?.includes(m))];
      r = { tries: [...(yes ? [put(yes, 'allowed')] : []), ...(no ? [put(no, 'refused')] : [])] };
    } else if (name === 'managedRulesOnly') r = { tries: tryRules(cfg) };
    else if (name === 'managedHooksOnly') r = { tries: hooks.tries };
    else if (name === 'sandboxRequired') r = await trySandbox(cfg);
    else if (name === 'plugins.required') r = { tries: (p?.required.plugins ?? []).map((x) => tried(`the plugin ${[x.source, x.name].filter(Boolean).join(' ')}`, 'allowed', policy.lacks(x))) };
    else if (name === 'minimumVersion') r = { tries: [tried('this version', 'allowed', policy.tooOld()), ...(p?.minimum === '0.0.0' ? [] : [tried('version 0.0.0', 'refused', policy.tooOld('0.0.0'))])] };
    else if (name === 'features.keyCommand') {
      const own = p?.keyCommands[0];
      const door = (command: string, baseURL: string): Answer => policy.why('keyCommand', { command, baseURL });
      r = {
        tries: [
          ...(own ? [tried("a command of the organisation's own service", 'allowed', door(own.command, expandEnvRefs(own.baseURL))), tried('the same command for another address', 'refused', door(own.command, UNLISTED.provider))] : []),
          tried('a command of your own that prints a key', 'refused', door(COMMAND, UNLISTED.provider)),
        ],
      };
    } else if (name.startsWith('features.')) {
      const f = name.slice('features.'.length) as ManagedFeature;
      r = { tries: [tried(FEATURES[f], 'refused', (FEATURE_DOORS[f] ?? (() => policy.why('feature', f)))())] };
    } else if (name.startsWith('use.')) r = tryList(name.slice('use.'.length) as UseKind);
    locks.push({ ...lock, holds: r.tries.length > 0 && r.tries.every((t) => t.is === t.should), ...r });
  }
  const files = cfg.permissions?.managed?.files ?? [];
  const count = (list: 'allow' | 'ask' | 'deny') => files.reduce((n, f) => n + f[list].length, 0);
  return { info, locks, rules: { allow: count('allow'), ask: count('ask'), deny: count('deny') }, hooks: hooks.theirs, ok: !info.stop && locks.every((l) => l.holds) };
}
