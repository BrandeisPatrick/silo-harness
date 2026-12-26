// The plugins an organisation requires (docs/enterprise.md, `plugins` in its managed settings): getting those that are
// not here, and keeping them as it says. They are fetched, copied and put in place as any other (service.ts); the class
// here is the one everybody uses, so that no caller switches one off, removes it or puts another in its place.

import fs from 'node:fs';
import path from 'node:path';
import type { PluginAnswers, PluginFetched, PluginInfo, PluginNeed, PluginReview } from '../../shared/plugins';
import { gateRequired, policy, type RequiredPlugin } from '../config';
import { isOffline, offlineWhy, siloCommand, tilde } from '../platform';
import { gateFirst, installedPlugins, PluginError, type PluginRecord, pluginRefused, pluginsDir, readRecords, signedBy } from '../workspace';
import { below, fits, type Missing, needText } from './needs';
import { NameTaken, Plugins as AnyPlugins, type PluginsOptions } from './service';
import { parseSource, type PluginSource, showSource } from './source';
import { yoursInstead } from './yours';

const required = (): readonly RequiredPlugin[] => policy.current()?.required.plugins ?? [];

const sourceOf = (r: RequiredPlugin): PluginSource => parseSource(r.ref && !/^[/~]/.test(r.source) ? `${r.source}#${r.ref}` : r.source);

/** Whether `record`, installed as `name`, is that plugin, at whichever branch or tag */
function isIt(r: RequiredPlugin, name: string, record: Pick<PluginRecord, 'source' | 'ref' | 'path' | 'pick'>): boolean {
  let at: PluginSource;
  try {
    at = sourceOf(r);
  } catch {
    return false;
  }
  const folder = at.tree ? at.tree === [record.ref, record.path].filter(Boolean).join('/') : (at.path ?? '') === (record.path ?? '');
  return record.source === at.url && folder && (!r.name || r.name === (record.pick ?? name));
}

/** … and at the branch or tag the organisation names */
const atRef = (r: RequiredPlugin, record: Pick<PluginRecord, 'ref'>): boolean => !!sourceOf(r).tree || sourceOf(r).ref === record.ref;

/** … and signed as it is to be */
const isSigned = (r: RequiredPlugin, record: Pick<PluginRecord, 'signed'>): boolean => !r.signed || signedBy(record, { [r.signed.signedBy]: r.signed.keys }) !== null;

/** As a review names where it is from */
const wanted = (r: RequiredPlugin): string => `${showSource(sourceOf(r))}${r.name ? ` · ${r.name}` : ''}`;

/** Why the last try to get one failed, by what is required */
const failed = new Map<string, string>();

/** Why it is not in use here, or null */
function lacks(r: RequiredPlugin, dir = pluginsDir()): string | null {
  const [name, record] = Object.entries(readRecords(dir)).find(([n, rec]) => isIt(r, n, rec)) ?? [];
  if (!name || !record || !atRef(r, record) || !fs.existsSync(path.join(dir, name))) return failed.get(JSON.stringify(r)) ?? `It was not fetched yet ("${siloCommand('plugin update')}" fetches it)`;
  const no = pluginRefused(record) ?? (record.enabled ? null : 'It is switched off');
  if (no) return no;
  const [short] = below(name, installedPlugins(dir)).missing;
  if (!short) return null;
  const why = barred(short, record) ?? failed.get(JSON.stringify(r));
  return why && !why.includes(short.text) ? `${short.text} ${why}` : short.text;
}

/** Why the organisation's list keeps out what a plugin of a marketplace needs from there, or null */
const barred = ({ need, gone }: Missing, { source, ref, path: at, pick }: PluginRecord): string | null => (gone && pick ? pluginRefused({ source, ref, path: at, pick: need.name }) : null);
gateRequired((r) => lacks(r));
gateFirst((name, record) => required().some((r) => isIt(r, name, record)));

/** The installed plugins, with those an organisation requires kept as it says */
export class Plugins extends AnyPlugins {
  /** What the reviews that are open would install, by token */
  private readonly looks = new Map<string, Pick<PluginReview, 'name' | 'source' | 'version'>>();
  private bringing: Promise<boolean> = Promise.resolve(false);

  /** `cwd`: the project whose files are looked at for the names of a plugin's parts (default: where the command runs) */
  constructor(private readonly at: PluginsOptions & { cwd?: () => string }) {
    super(at);
  }

  /** What requires this plugin, or null */
  private entry(name: string): RequiredPlugin | null {
    const record = readRecords(this.dir)[name] as PluginRecord | undefined;
    return (record && required().find((r) => isIt(r, name, record))) ?? null;
  }

  /** What the required ones need, by name: which one does, and in which versions */
  private needed(): Map<string, { by: string; need: PluginNeed }> {
    const out = new Map<string, { by: string; need: PluginNeed }>();
    if (!required().length) return out;
    const there = installedPlugins(this.dir);
    for (const { name: by } of there) if (this.entry(by)) for (const [name, need] of below(by, there).has) if (!out.has(name)) out.set(name, { by, need });
    return out;
  }

  override list(): PluginInfo[] {
    const needed = this.needed();
    const instead = yoursInstead(installedPlugins(this.dir), this.at.cwd?.() ?? process.cwd());
    const named = super.list().map((p) => (instead.has(p.name) ? { ...p, instead: instead.get(p.name) } : p));
    return named.map((p) => (this.entry(p.name) ? { ...this.agreed(p), required: true } : needed.has(p.name) ? { ...p, required: true, neededBy: needed.get(p.name)!.by } : p));
  }

  /** `p` with what the organisation said yes to marked as agreed: nobody here is asked about it */
  private agreed<T extends Pick<PluginInfo, 'name' | 'sets'>>(p: T): T {
    const keys = this.entry(p.name)?.agreed;
    return keys?.length ? { ...p, sets: p.sets.map((s) => (s.asks && keys.includes(s.key) ? { ...s, agreed: true, by: 'organisation' as const } : s)) } : p;
  }

  private look(r: PluginReview): PluginReview {
    this.looks.set(r.token, { name: r.name, source: r.source, version: r.version });
    return this.agreed(r);
  }

  override async fetch(source: string): Promise<PluginFetched> {
    const got = await super.fetch(source);
    return 'review' in got ? { review: this.look(got.review) } : got;
  }

  override async pick(token: string, name: string): Promise<PluginReview> {
    return this.look(await super.pick(token, name));
  }

  override async check(name: string): Promise<PluginReview> {
    const entry = this.entry(name);
    // (they name another version than the one that is here: that is the newest one here)
    return this.look(await (entry && this.isBehind(entry, name) ? this.fetched(entry) : super.check(name)));
  }

  protected override isRequired(name: string): boolean {
    return this.entry(name) !== null;
  }

  private isBehind(r: RequiredPlugin, name: string): boolean {
    const record = readRecords(this.dir)[name];
    return !!record && !(atRef(r, record) && isSigned(r, record));
  }

  /** Why the installed plugin of this name is not the one the organisation requires, or null */
  behind(name: string): string | null {
    const entry = this.entry(name);
    return entry && this.isBehind(entry, name) ? lacks(entry, this.dir) : null;
  }

  override async install(token: string, values: Record<string, unknown> = {}, answers: PluginAnswers = {}): Promise<PluginInfo> {
    const look = this.looks.get(token);
    const entry = look && this.entry(look.name);
    const now = entry && (this.isBehind(entry, look.name) ? wanted(entry) : super.list().find((p) => p.name === look.name)!.source);
    if (entry && now !== look.source) throw new PluginError(`Your organisation requires the plugin ${look.name} from ${now}, so another one does not take its place.`);
    const { by, need } = (!entry && look && this.needed().get(look.name)) || {};
    if (by && need && !fits(need, look!.version)) throw new PluginError(`The plugin ${by}, which your organisation requires, needs ${needText(need)}, so ${look!.version || 'one without a version'} does not take its place.`);
    this.looks.delete(token);
    return super.install(token, values, entry ? { ...answers, agree: { ...answers.agree, [look.name]: [...(answers.agree?.[look.name] ?? []), ...entry.agreed] } } : answers);
  }

  override async setEnabled(name: string, on: boolean): Promise<void> {
    if (!on) this.mustKeep(name);
    return super.setEnabled(name, on);
  }

  override async remove(name: string): Promise<void> {
    this.mustKeep(name);
    return super.remove(name);
  }

  override async rollback(name: string): Promise<PluginInfo> {
    const entry = this.entry(name);
    const before = readRecords(this.dir)[name]?.before;
    if (entry && before && !(isIt(entry, name, before) && atRef(entry, before))) this.mustKeep(name);
    return super.rollback(name);
  }

  override async agree(name: string, key: string, yes: boolean, shown?: string): Promise<void> {
    if (!yes && this.entry(name)?.agreed.includes(key)) throw new PluginError(`Your organisation said yes to "${key}" of ${name}.`);
    return super.agree(name, key, yes, shown);
  }

  private mustKeep(name: string): void {
    if (this.entry(name)) throw new PluginError(`Your organisation requires the plugin ${name}, so it stays, and stays on.`);
    const by = this.needed().get(name)?.by;
    if (by) throw new PluginError(`The plugin ${by}, which your organisation requires, needs ${name}, so it stays, and stays on.`);
  }

  // ---------- Getting them ----------

  /** Whether one is not here, not on, or waits for a yes the organisation gave */
  due(): boolean {
    return required().some((r) => lacks(r, this.dir) !== null || this.waits(r).length > 0);
  }

  /** The settings of an installed one that the organisation said yes to and the record does not say so yet */
  private waits(r: RequiredPlugin): { name: string; key: string }[] {
    if (!r.agreed.length) return [];
    return super.list().filter((p) => this.entry(p.name) === r).flatMap((p) => [...new Set(p.sets.filter((s) => s.asks && !s.agreed && !s.waits && r.agreed.includes(s.key)).map((s) => s.key))].map((key) => ({ name: p.name, key })));
  }

  /**
   * Gets what is required and not here, and puts right what is. `tell` hears once why one could not be had. True when
   * something changed. `asked`: somebody asked for it, so `network.offline` does not keep it from the network. `waitMs`:
   * how long whoever calls has for each. `note` hears what gave way to one, and where the person's changes to that are.
   */
  getRequired(tell: (text: string) => void, o: { asked?: boolean; waitMs?: number; note?: (text: string) => void } = {}): Promise<boolean> {
    return (this.bringing = this.bringing.catch(() => false).then(async () => {
      let changed = false;
      for (const r of required()) {
        const key = JSON.stringify(r);
        if (lacks(r, this.dir) === null && !this.waits(r).length) {
          failed.delete(key);
          continue;
        }
        const was = failed.get(key);
        try {
          await this.get(r, o);
          changed = true;
          failed.delete(key);
        } catch (err) {
          failed.set(key, err instanceof Error ? err.message : String(err));
          if (was !== failed.get(key)) tell(policy.lacks(r) ?? failed.get(key)!);
        }
      }
      return changed;
    }));
  }

  private async get(r: RequiredPlugin, { asked = false, waitMs, note }: { asked?: boolean; waitMs?: number; note?: (text: string) => void }): Promise<void> {
    const src = sourceOf(r);
    const there = () => Object.entries(readRecords(this.dir)).find(([n, rec]) => isIt(r, n, rec));
    const [name, record] = there() ?? [];
    if (!name || !record || !atRef(r, record) || !isSigned(r, record) || !fs.existsSync(path.join(this.dir, name)) || this.canBring(name, record)) {
      if (src.kind === 'git' && isOffline() && !asked) throw new PluginError(`${offlineWhy()}. "${siloCommand('plugin update')}" fetches it`);
      const fetched = () => (waitMs ? this.within(waitMs, this.fetched(r)) : this.fetched(r));
      const install = async (review: PluginReview) => {
        const was = readRecords(this.dir)[review.name] as PluginRecord | undefined;
        const edits = () => fs.readdirSync(this.dir).filter((n) => n.startsWith(`${review.name}.edits-`));
        const before = was ? edits() : [];
        await super.install(review.token, {}, { agree: { [review.name]: r.agreed } });
        if (!was || isIt(r, review.name, was)) return;
        const [kept] = edits().filter((n) => !before.includes(n));
        note?.(`Your organisation requires the plugin ${review.name} from ${wanted(r)}. It took the place of yours from ${review.replaces?.source}.${kept ? ` What you had changed in that is in ${tilde(path.join(this.dir, kept))}.` : ''}`);
      };
      try {
        await install(await fetched());
      } catch (err) {
        // One of theirs with the name in other capitals gives way as well: it has the name then that is replaced
        if (!(err instanceof NameTaken) || this.entry(err.there) || this.needed().has(err.there)) throw err;
        await this.rename(err.there, err.wanted);
        try {
          await install(await fetched());
        } catch (again) {
          await this.rename(err.wanted, err.there);
          throw again;
        }
      }
    }
    const [now, rec] = there() ?? [];
    if (!now || !rec) throw new PluginError(`What is at ${showSource(src)} was installed under another name`);
    if (!rec.enabled) await super.setEnabled(now, true);
    const under = below(now, installedPlugins(this.dir));
    for (const n of under.has.keys()) if (!readRecords(this.dir)[n]?.enabled) await super.setEnabled(n, true);
    const [short] = below(now, installedPlugins(this.dir)).missing;
    if (short) throw new PluginError(short.text);
    for (const w of this.waits(r)) await super.agree(w.name, w.key, true);
  }

  /** Whether it needs a plugin that is not here, which its marketplace may have */
  private canBring(name: string, record: PluginRecord): boolean {
    const there = installedPlugins(this.dir);
    // (what is there and off is put on, with nothing to fetch)
    return !!record.pick && below(name, there.map((p) => ({ ...p, refused: undefined, record: { ...p.record, enabled: true } }))).missing.some((m) => !barred(m, record));
  }

  private async fetched(r: RequiredPlugin): Promise<PluginReview> {
    const got = await super.fetch(r.ref ? `${r.source}#${r.ref}` : r.source);
    if ('review' in got) {
      if (!r.name || r.name === got.review.name) return got.review;
      this.cancel(got.review.token);
      throw new PluginError(`There is one plugin there, ${got.review.name}, and not "${r.name}"`);
    }
    const { token, plugins } = got.catalog;
    if (r.name) return super.pick(token, r.name);
    this.cancel(token);
    throw new PluginError(`There are ${plugins.length} plugins there (${plugins.slice(0, 5).map((p) => p.name).join(', ')}), and the managed settings do not say which: "name"`);
  }

  /** What takes longer than `ms` is given up, and what was fetched so far is dropped */
  private async within<T>(ms: number, work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new PluginError(`It could not be fetched within ${Math.round(ms / 1000)} seconds`));
        this.close();
      }, ms);
    });
    try {
      return await Promise.race([work, late]);
    } finally {
      clearTimeout(timer);
    }
  }
}
