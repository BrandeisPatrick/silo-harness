// The plugins of this Mac: fetch one and show it, install exactly the copy that was shown, look for a newer one, go back
// to the one before, turn it on and off, remove it. Everything is under <config folder>/plugins: a folder for each
// plugin, .installed.json (the record), .data (what plugins keep), local (the user's own files over a plugin's),
// .versions (each plugin's copy as it was installed, and the one before), and .fetch-… for what is being looked at.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PluginAnswers, PluginCatalog, PluginFacts, PluginFetched, PluginInfo, PluginReport, PluginReview, PluginSet, PluginSetting } from '../../shared/plugins';
import { agreeTo, belowPlugin, type SettingsLayer } from '../config';
import { checkOption, dropSecret, keepSecret, keptFor, type KeptOptions, keychainName, namesKey, type OptionValues, tilde, unsetOptions } from '../platform';
import { entryBrings, type InstalledPlugin, installedPlugins, isPluginName, layLocal, LOCAL, localFiles, localLayer, looksLikePlugin, onlySigned, pluginData, PluginError, type PluginPackage, type PluginRecord, type PluginRecords, pluginRefused, pluginsDir, type PluginVersion, readInstalledFiles, readPackage, readRecords, recordsFile, recordsProblem, secretsIn, versionDir, writeInstalledFiles, writeRecords } from '../workspace';
import { asInstalled, changedIn, copyFiles, dropEmpty, editsOf, type Edits, editsShown, editsText, fileChanges, forgetFiles, keptOf, placeFor, read } from './edits';
import { copyPlugin, type Fetched, fetchSource, folderIn, SIGNATURE } from './fetch';
import { alone } from './lock';
import { type Market, type MarketPlugin, readMarket } from './market';
import { fits, needText, unmet } from './needs';
import { plain } from './plain';
import { against, pluginFacts, unsetText } from './review';
import { newlySent, sentKey } from './sent';
import { markWithdrawn, otherKey, signerOf, withdrawnText, withdrawnWhy } from './signature';
import { parseSource, type PluginSource, showSource, sourceName } from './source';

export interface PluginsOptions {
  /** <config folder>/plugins; the tests give one */
  dir?: string;
  /** Moves a folder to the Trash */
  trash: (dir: string) => Promise<void>;
  now?: () => number;
  /** Your settings, which a review is held against (default: the app's) */
  layer?: SettingsLayer;
  /** Whether a secret typed for a plugin goes to the Keychain (default: where there is one) */
  keychain?: () => boolean;
}

/** Where the silo command puts what it removes, for the app to move to the Trash */
export const REMOVED_DIR = '.removed';

/** A copy that can be installed as it is */
interface Staged {
  /** Of its review: the review's token ends in it, so what is installed is what was on screen */
  id: string;
  name: string;
  copy: string;
  pkg: PluginPackage;
  record: Omit<PluginRecord, 'installedAt' | 'updatedAt' | 'enabled' | 'options' | 'secrets' | 'setAt' | 'agreed' | 'before'>;
  /** The hash of the one it was held against ('' for none) */
  over: string;
  /** The plugins it needs that go in with it, in that order */
  brings: Staged[];
}

/** Something fetched: a folder of its own under the plugins folder, until it is installed or dropped */
interface Fetching {
  dir: string;
  got: Fetched;
  /** What the record says of where it is from: as asked, with the branch and the folder told apart */
  market: Market | null;
  /** The copy whose review was shown last */
  staged: Staged | null;
  /** How often something of it was looked at */
  looks: number;
}

const FETCH_PREFIX = '.fetch-';
const NOT_THIS_ONE = 'Another plugin was looked at since: look inside it again.';
/** A plugin may bring this many others */
const MAX_BROUGHT = 20;
/** What another run left behind is swept after this long (a command may be asking its question now) */
const STALE_MS = 60 * 60_000;

export class Plugins {
  private readonly open = new Map<string, Fetching>();
  /** Fetches wait for nothing; what writes the folders does so one at a time */
  private writing: Promise<unknown> = Promise.resolve();
  /** Where a record that could not be read was put aside, by a change made here */
  private aside: string | null = null;

  constructor(private readonly o: PluginsOptions) {}

  get dir(): string {
    return this.o.dir ?? pluginsDir();
  }

  /** What to say of the record of what is installed: that it, or a part of it, cannot be read, or that it was put aside */
  note(): string | null {
    const file = tilde(recordsFile(this.dir));
    const wrong = recordsProblem(this.dir);
    if (!wrong) return this.aside && `${file} could not be read. It is kept as ${tilde(this.aside)}, and a new one was begun: what stood in it is used again once you put it right and back, or install it again.`;
    if ('entries' in wrong) return `The entry of ${plain(wrong.entries.join(' and of '))} in ${file} cannot be read, so ${wrong.entries.length > 1 ? 'those plugins are' : 'that plugin is'} not used. Put it right, or install it again: the file as it is now is kept beside the new one.`;
    return `${file} cannot be read, so none of your plugins is used. ${plain(wrong.why).replace(/\.?$/, '.')} Put it right, or install them again: the file as it is now is kept beside the new one.`;
  }

  list(): PluginInfo[] {
    const there = installedPlugins(this.dir);
    const wants = (p: InstalledPlugin) => (p.record.enabled ? [...unmet(p.pkg.needs, there), ...unsetText(p)] : []);
    return there.map((p): PluginInfo => {
      const facts = this.facts(p, there);
      const files = localFiles(this.dir, p.name).map((f) => f.file);
      const before = p.record.before;
      // One that an update did not hand on: it is still there for the version before
      const left = (s: PluginSetting) => (s.value === undefined && !s.set && before?.options?.[s.key] !== undefined ? { ...s, says: 'What you had typed stayed with the version before. Type it again for this one.' } : s);
      return {
        ...facts,
        settings: facts.settings.map(left),
        problems: [...facts.problems, ...wants(p), ...(p.record.signed?.withdrawn === undefined ? [] : [withdrawnText(p.record.signed.withdrawn)])],
        hash: p.record.hash,
        enabled: p.record.enabled,
        ...(p.refused ? { refused: p.refused } : {}),
        installedAt: p.record.installedAt,
        updatedAt: p.record.updatedAt,
        // (its own folder, also while the copy as it came is used)
        dir: p.unused ? path.join(this.dir, p.name) : p.root,
        ...(p.unused ? { unused: p.unused.map(plain) } : {}),
        kept: keptOf(this.dir, p.name),
        ...(files.length ? { local: { dir: localLayer(this.dir, p.name), files: files.map(plain) } } : {}),
        ...(before && fs.existsSync(versionDir(this.dir, p.name, before.hash)) ? { before: { version: plain(before.version), commit: (before.commit ?? '').slice(0, 7), hash: before.hash, updatedAt: before.updatedAt } } : {}),
      };
    });
  }

  /** The list for a script: with what of each is in use, and what was changed in its folder */
  report(): Promise<PluginReport[]> {
    return Promise.all(
      this.list().map(async (p) => {
        const asks = p.sets.filter((s) => s.asks);
        return {
          ...p,
          state: p.refused ? 'refused' : p.enabled ? 'on' : 'off',
          changed: await changedIn(this.dir, p.name, p.hash),
          yes: asks.filter((s) => s.agreed).map((s) => ({ key: s.key, value: s.after, by: s.by ?? 'you' })),
          // (one for a setting that has no value yet cannot be agreed to: a problem says so)
          waits: asks.filter((s) => !s.agreed && !s.waits).map((s) => ({ key: s.key, value: s.after, asks: s.asks! })),
        };
      }),
    );
  }

  private facts(p: Parameters<typeof pluginFacts>[0], there = installedPlugins(this.dir), now = there): ReturnType<typeof pluginFacts> {
    const [on, here] = [there, now].map((l) => l.filter((x) => x.record.enabled));
    return pluginFacts(p, { layer: this.o.layer, on, here });
  }

  /** Fetches a link or a folder: one plugin's review, or the list to pick from. */
  async fetch(source: string): Promise<PluginFetched> {
    const src = parseSource(source);
    const { token, f } = await this.start(src);
    try {
      const only = f.market?.plugins.length === 1 ? f.market.plugins[0] : null;
      if (f.market && !only) {
        if (!f.market.plugins.length) throw new PluginError(`The marketplace at ${showSource(f.got.src)} lists no plugins.`);
        return { catalog: this.catalog(token, f) };
      }
      return { review: await this.stage(token, f, only) };
    } catch (err) {
      this.cancel(token);
      throw said(err);
    }
  }

  /** One plugin of a fetched marketplace. The others can still be picked after it. */
  async pick(token: string, name: string): Promise<PluginReview> {
    const f = this.must(token);
    const p = f.market?.plugins.find((x) => x.name === name);
    if (!p) throw new PluginError(`There is no plugin "${name}" there.`);
    try {
      return await this.stage(token, f, p);
    } catch (err) {
      throw said(err);
    }
  }

  /**
   * Installs the copy that was reviewed, in the place of the one there was, after the plugins it brings. A new plugin is
   * on; an updated one stays as it was. `values`: for its settings; those it has stay. `answers`: which of the settings
   * it brings the user said yes to, and which files they changed are to be the new version's.
   */
  install(token: string, values: Record<string, unknown> = {}, answers: PluginAnswers = {}): Promise<PluginInfo> {
    return this.write(async () => {
      const f = this.must(token);
      const s = f.staged;
      if (!s || token !== tokenOf(token, s)) throw new PluginError(NOT_THIS_ONE);
      for (const x of [s, ...s.brings]) {
        mustAllow(x.record);
        const now = this.installedAs(x.name)?.hash ?? '';
        if (now !== x.over && now !== x.record.hash) throw new PluginError(`${x.name} was changed since. Look at it again.`);
        const no = this.otherKey(x);
        if (no) throw new PluginError(no);
      }
      const { given, held } = this.handed(s, answers);
      const options = withValues(s.pkg, given, values);
      const unset = unsetOptions(s.pkg.options, options);
      for (const o of unset) if (held[o.key]) throw new PluginError(`Your saved "${plain(o.title)}" would go to ${held[o.key]}, which it does not now. Say yes to that, or type it again.`);
      if (unset.length) throw new PluginError(`${unset.map((o) => `"${plain(o.title)}"`).join(' and ')} must be filled in first.`);
      for (const b of s.brings.splice(0)) await this.place(f, b, withValues(b.pkg, this.handed(b, answers).given, {}), answers);
      await this.place(f, s, options, answers);
      if (f.staged === s) f.staged = null;
      if (!f.market || f.market.plugins.length === 1) this.cancel(token);
      return this.info(s.name);
    });
  }

  /** Puts a copy in its folder and in the record, with what the user changed in the old one kept over it */
  private async place(f: Pick<Fetching, 'dir'>, s: Staged, options: OptionValues, answers: PluginAnswers, agreed?: PluginRecord['agreed']): Promise<void> {
    const old = this.installedAs(s.name);
    const root = path.join(this.dir, s.name);
    const aside = path.join(f.dir, 'old', s.name);
    // Another source under the same name is another plugin: what the old one's mods were granted is not its, nor are
    // its settings, and nor is what the user changed in it
    const same = !!old && sameOrigin(old, s.record);
    const now = (this.o.now ?? Date.now)();
    // What the user changed goes to its place first: when that fails, nothing has been replaced
    const edits = old && (await editsOf(this.dir, s.name, old.hash, s.copy));
    const away = placeFor(this.dir, s.name, now);
    if (!old && fs.existsSync(root) && !answers.over?.includes(s.name)) throw new PluginError(inTheWay(root));
    let record: PluginRecord;
    // (read before it is in place: from then on the user's files may be laid over it at any moment)
    const { files } = await read(s.copy);
    const undo = await this.keep(s.name, edits, same ? new Set(answers.take?.[s.name]) : null, away);
    try {
      if (old) await this.keepVersion(s.name, old.hash, edits || readInstalledFiles(this.dir, s.name)?.laid ? null : root);
      await this.keepVersion(s.name, s.record.hash, s.copy);
      fs.mkdirSync(path.dirname(aside), { recursive: true });
      if (fs.existsSync(root)) fs.renameSync(root, aside);
      try {
        fs.renameSync(s.copy, root);
        const pkg = { ...readPackage(root, { entry: s.record.entry, fallback: s.name }), name: s.name };
        const before = !same ? undefined : old.hash === s.record.hash ? old.before : this.versionOf(s.name, old);
        const yes = agreeTo({ root, data: pluginData(s.name, this.dir), pkg, local: this.over(s.name, s.record), record: { options, hash: s.record.hash, agreed: agreed ?? (same ? old.agreed : undefined) } }, belowPlugin({ name: s.name, pkg }, this.on()), answers.agree?.[s.name] ?? []);
        record = {
          ...s.record,
          installedAt: same ? old.installedAt : now,
          updatedAt: now,
          enabled: old?.enabled ?? true,
          ...this.kept(s.name, s.pkg, options, now, before),
          ...(Object.keys(yes).length ? { agreed: yes } : {}),
          ...(before ? { before } : {}),
        };
        this.put(s.name, record);
      } catch (err) {
        fs.rmSync(root, { recursive: true, force: true });
        if (fs.existsSync(aside)) fs.renameSync(aside, root);
        throw err;
      }
    } catch (err) {
      undo();
      throw err;
    }
    this.pruneVersions(s.name, record);
    dropUnused(old, record);
    try {
      writeInstalledFiles(this.dir, s.name, { hash: s.record.hash, files });
    } catch (err) {
      // The next update still sees that something was changed, by the hash
      console.warn('[plugins] its files were not written down:', err);
    }
    layLocal(this.dir, s.name, `${record.hash}:${record.updatedAt}`);
    if (edits?.files === 'all') fs.renameSync(aside, away);
    if (fs.existsSync(aside)) await this.o.trash(aside).catch((err: unknown) => console.warn('[plugins] the old copy was not moved to the Trash:', err));
  }

  /**
   * Moves what the user changed out of the way of a new copy: over it, in their layer, or to `away` when they take the
   * new version's (`take`; null: all of it, as this is another plugin). Gives what puts everything back.
   */
  private async keep(name: string, edits: Edits | null, take: ReadonlySet<string> | null, away: string): Promise<() => void> {
    const root = path.join(this.dir, name);
    const layer = localLayer(this.dir, name);
    const all = edits && edits.files !== 'all' ? edits.files : [];
    const drop = (m: Edits['files'][number]) => typeof m === 'object' && (!take || take.has(m.file) || (!m.kept && fs.lstatSync(path.join(root, m.file)).isSymbolicLink()));
    const mine = all.filter((m) => !m.kept);
    const undoLayer = await copyFiles(root, mine.filter((m) => !drop(m)).map((m) => m.file), layer);
    try {
      const gone = take ? all.filter((m) => m.kept && drop(m)).map((m) => m.file) : localFiles(this.dir, name).map((x) => x.file);
      const undoRoot = await copyFiles(root, mine.filter(drop).map((m) => m.file), away);
      const undoGone = await copyFiles(layer, gone, away);
      for (const file of gone) fs.rmSync(path.join(layer, file), { force: true });
      dropEmpty(layer);
      return () => {
        if (gone.length) for (const file of gone) (fs.mkdirSync(path.dirname(path.join(layer, file)), { recursive: true }), fs.copyFileSync(path.join(away, file), path.join(layer, file)));
        undoGone();
        undoRoot();
        undoLayer();
      };
    } catch (err) {
      undoLayer();
      throw err;
    }
  }

  /** Keeps a plugin's copy as it was installed, to compare an update with and to go back to. `from`: null when there is only a changed one. */
  private async keepVersion(name: string, hash: string, from: string | null): Promise<void> {
    const to = versionDir(this.dir, name, hash);
    if (!from || fs.existsSync(to) || fs.lstatSync(from, { throwIfNoEntry: false })?.isSymbolicLink()) return;
    const tmp = `${to}.part`;
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
    // (on a Mac's disk the copy shares the first one's blocks)
    await fs.promises.cp(from, tmp, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
    fs.renameSync(tmp, to);
  }

  /** Keeps what is installed as it was installed, where that was not done yet (by an older version of the app) and nothing was changed in it */
  async seed(): Promise<void> {
    if (!Object.keys(readRecords(this.dir)).length) return;
    await this.write(async () => {
      for (const [name, r] of Object.entries(readRecords(this.dir))) {
        const root = path.join(this.dir, name);
        if (fs.existsSync(versionDir(this.dir, name, r.hash)) || !fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) continue;
        if ((await read(root)).hash === r.hash) await this.keepVersion(name, r.hash, root);
      }
    });
  }

  /** Only the version in use and the one before it are kept */
  private pruneVersions(name: string, record: PluginRecord): void {
    const at = path.dirname(versionDir(this.dir, name, record.hash));
    const keep = [record.hash, record.before?.hash].flatMap((h) => (h ? [path.basename(versionDir(this.dir, name, h))] : []));
    for (const n of fs.existsSync(at) ? fs.readdirSync(at) : []) if (!keep.includes(n)) fs.rmSync(path.join(at, n), { recursive: true, force: true });
  }

  /** What a record keeps of the version it had, to go back to; undefined when there is no copy of that one */
  private versionOf(name: string, r: PluginRecord): PluginVersion | undefined {
    const copy = this.keptCopy(name, r);
    if (!copy) return undefined;
    return { version: copy.pkg.version, source: r.source, ref: r.ref, path: r.path, pick: r.pick, entry: r.entry, commit: r.commit, hash: r.hash, ...(r.signed ? { signed: r.signed } : {}), agreed: r.agreed, updatedAt: r.updatedAt, options: r.options, secrets: secretsIn(copy.pkg.options, r) };
  }

  /** The copy kept of a version, to read; null when there is none */
  private keptCopy<R extends Pick<PluginVersion, 'hash' | 'entry' | 'options'>>(name: string, record: R | undefined) {
    const root = versionDir(this.dir, name, record?.hash ?? '');
    if (!record?.hash || !fs.existsSync(root)) return null;
    try {
      return { name, root, data: pluginData(name, this.dir), pkg: { ...readPackage(root, { entry: record.entry, fallback: name }), name }, record };
    } catch {
      return null;
    }
  }

  /** The user's own files that will lie over a plugin; undefined where they do not count */
  private over(name: string, record: Staged['record']): string | undefined {
    return onlySigned(record) ? undefined : localLayer(this.dir, name);
  }

  private on(): InstalledPlugin[] {
    return installedPlugins(this.dir).filter((p) => p.record.enabled);
  }

  /** The values the installed copy has that this one gets too: none when it is from somewhere else */
  private given(s: Pick<Staged, 'name' | 'pkg' | 'record'>): OptionValues | undefined {
    const old = this.installedAs(s.name) && installedPlugins(this.dir).find((p) => p.name === s.name)?.record;
    return old && sameOrigin(old, s.record) ? keptFor(s.pkg.options, old) : undefined;
  }

  /** The saved secrets that this copy would send where the installed one does not (newlySent) */
  private sent(s: Pick<Staged, 'name' | 'copy' | 'pkg' | 'record'>): PluginSet[] {
    const old = installedPlugins(this.dir).find((p) => p.name === s.name);
    return old && sameOrigin(old.record, s.record) ? newlySent({ name: s.name, root: s.copy, data: pluginData(s.name, this.dir), pkg: s.pkg, record: { options: this.given(s) } }, old) : [];
  }

  /** The values it has and gets, without the secrets that need a yes to go with it; `held`: those, and where they would go */
  private handed(s: Staged, answers: PluginAnswers): { given: OptionValues; held: Record<string, string> } {
    const waits = this.sent(s).filter((x) => !answers.agree?.[s.name]?.includes(x.key));
    const held = Object.fromEntries(s.pkg.options.flatMap((o) => waits.filter((x) => x.key === sentKey(o.key)).map((x) => [o.key, x.after.split('\n').join(', ')])));
    return { given: Object.fromEntries(Object.entries(this.given(s) ?? {}).filter(([key]) => !(key in held))), held };
  }

  /** The values as the record holds them: a secret goes to the Keychain, and its name there takes its place. `before`: the version kept beside it, whose secret of that name stays. */
  private kept(name: string, pkg: PluginPackage, values: OptionValues, now: number, before?: KeptOptions): KeptOptions & Pick<PluginRecord, 'setAt'> {
    if (!Object.keys(values).length) return {};
    const secrets = pkg.options.filter((o) => o.secret && Object.hasOwn(values, o.key));
    const options = { ...values };
    for (const { key, type } of this.o.keychain?.() === false ? [] : secrets) {
      const v = values[key];
      if (type === 'string' && typeof v === 'string' && !keychainName(v)) options[key] = keepSecret(secretName(name, key, before?.options?.[key]), v);
    }
    return { options, ...(secrets.length ? { secrets: secrets.map((o) => o.key) } : {}), setAt: now };
  }

  /** Puts the version before back, as it was installed, with the user's own files over it */
  rollback(name: string): Promise<PluginInfo> {
    return this.write(async () => {
      const r = this.mustRecord(name);
      const from = r.before && versionDir(this.dir, name, r.before.hash);
      if (!r.before || !from || !fs.existsSync(from)) throw new PluginError(`There is no version of ${name} from before to go back to.`);
      const { version: _v, updatedAt: _u, agreed, options, secrets, ...record } = r.before;
      mustAllow(record);
      if (record.signed?.withdrawn !== undefined) throw new PluginError(withdrawnWhy(name, record.signed.withdrawn));
      const dir = path.join(this.dir, `${FETCH_PREFIX}${randomBytes(8).toString('hex')}`);
      try {
        const copy = path.join(dir, 'copy');
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        await fs.promises.cp(from, copy, { recursive: true, verbatimSymlinks: true });
        if ((await read(copy)).hash !== record.hash) throw new PluginError(`The copy kept of the version before is not as it was installed, so it was not put back. Install it again from ${showSource({ url: record.source, ref: record.commit ?? record.ref, path: record.path })}.`);
        const pkg = { ...readPackage(copy, { entry: record.entry, fallback: name }), name };
        const s: Staged = { id: '', name, copy, pkg, record, over: r.hash, brings: [] };
        // Its own values, and for what it had none those typed since
        const values = { ...this.handed(s, {}).given, ...keptFor(pkg.options, { options, secrets }) };
        await this.place({ dir }, s, withValues(pkg, values, {}), {}, agreed ?? {});
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      return this.info(name);
    });
  }

  /** Says yes to a value of its settings.json, or takes that back. `shown`: what was read when it was said, which it must still be */
  agree(name: string, key: string, yes: boolean, shown?: string): Promise<void> {
    return this.write(async () => {
      const record = this.mustRecord(name);
      const p = installedPlugins(this.dir).find((x) => x.name === name)!;
      const agreed = { ...record.agreed };
      if (yes) {
        const asked = this.facts(p).sets.filter((s) => s.key === key && s.asks && !s.agreed && !s.waits);
        if (!asked.length) throw new PluginError(`${name} asks for no yes to "${key}".`);
        if (shown !== undefined && !asked.some((s) => s.after === shown)) throw new PluginError('It says something else now. Look at it again.');
        Object.assign(agreed, agreeTo(p, belowPlugin(p, this.on()), [key]));
      } else delete agreed[key];
      // (a yes that is taken back is not there again after a rollback)
      const { [key]: _no, ...others } = record.before?.agreed ?? {};
      this.put(name, { ...record, agreed: Object.keys(agreed).length ? agreed : undefined, ...(record.before && !yes ? { before: { ...record.before, agreed: others } } : {}) });
    });
  }

  /** Drops what was fetched */
  cancel(token: string): void {
    const f = this.open.get(fetchOf(token));
    if (!f) return;
    this.open.delete(fetchOf(token));
    fs.rmSync(f.dir, { recursive: true, force: true });
  }

  /** Fetches an installed plugin again from where it came, for its review: `same` when there is nothing new */
  async check(name: string): Promise<PluginReview> {
    const r = this.mustRecord(name);
    const src: PluginSource = { kind: path.isAbsolute(r.source) ? 'folder' : 'git', url: r.source, ...(r.ref ? { ref: r.ref } : {}), ...(r.path ? { path: r.path } : {}) };
    const { token, f } = await this.start(src);
    try {
      const p = r.pick ? f.market?.plugins.find((x) => x.name === r.pick) : null;
      if (r.pick && !p) throw new PluginError(`The marketplace at ${showSource(src)} no longer has ${r.pick}.`);
      const review = await this.stage(token, f, p ?? null);
      if (review.name !== name) throw new PluginError(`What is at ${showSource(src)} now is another plugin, ${review.name}.`);
      return review;
    } catch (err) {
      this.cancel(token);
      throw said(err);
    }
  }

  setEnabled(name: string, on: boolean): Promise<void> {
    return this.write(async () => {
      const record = this.mustRecord(name);
      if (on) mustAllow(record);
      this.put(name, { ...record, enabled: on });
    });
  }

  /** Changes values of its settings; an empty one goes back to the default */
  setOptions(name: string, values: Record<string, unknown>): Promise<void> {
    return this.write(async () => {
      const old = this.mustRecord(name);
      const { options: _had, secrets: _was, before: _before, ...rest } = old;
      const p = installedPlugins(this.dir).find((x) => x.name === name)!;
      const now = (this.o.now ?? Date.now)();
      const options = withValues(p.pkg, p.record.options, values);
      const { before, ...kept } = this.withBefore(p, old.before, Object.keys(values), options, now);
      // What you agreed to with the old value of a setting holds with the one you typed
      const agreed = agreeTo({ ...p, record: { ...p.record, options: kept.options } }, belowPlugin(p, this.on()), [], p);
      const record: PluginRecord = { ...rest, ...kept, setAt: now, agreed: Object.keys(agreed).length ? agreed : undefined, ...(before ? { before } : {}) };
      this.put(name, record);
      dropUnused(old, record);
    });
  }

  /**
   * The values as a record holds them, and with them the version kept beside it: what you type or clear holds for that
   * one too. But a secret typed for this one's address does not go where only the other sends it.
   */
  private withBefore(p: InstalledPlugin, before: PluginVersion | undefined, typed: string[], options: OptionValues, now: number): KeptOptions & Pick<PluginRecord, 'setAt' | 'before'> {
    if (!before) return this.kept(p.name, p.pkg, options, now);
    const was = this.keptCopy(p.name, before);
    const apart = was ? newlySent({ ...was, record: { options } }, p).map((x) => x.key) : [];
    const both = typed.filter((key) => options[key] === undefined || !apart.includes(sentKey(key)));
    const own = Object.fromEntries(Object.entries(before.options ?? {}).filter(([key]) => !both.includes(key)));
    const kept = this.kept(p.name, p.pkg, options, now, { options: own });
    const shared = both.filter((key) => kept.options?.[key] !== undefined);
    const next: PluginVersion = {
      ...before,
      options: { ...own, ...Object.fromEntries(shared.map((key) => [key, kept.options![key]])) },
      secrets: [...(before.secrets ?? []).filter((key) => key in own), ...shared.filter((key) => kept.secrets?.includes(key))],
    };
    if (was) next.agreed = agreeTo({ ...was, record: next }, belowPlugin(was, this.on()), [], was);
    return { ...kept, before: next };
  }

  /** Its folder, what it kept and the user's files over it go to the Trash. Also a folder there is no record of. */
  remove(name: string): Promise<void> {
    return this.write(async () => {
      const known = [LOCAL, ...Object.keys(readRecords(this.dir))].some((n) => n.toLowerCase() === String(name).toLowerCase());
      const left = isPluginName(name) && !known && fs.existsSync(path.join(this.dir, name));
      const r = left ? null : this.mustRecord(name);
      // Out of the record first: whatever happens next, nothing of it is used any more
      if (r) this.put(name, null);
      forgetFiles(this.dir, name);
      if (r) dropUnused(r);
      fs.rmSync(path.dirname(versionDir(this.dir, name, '')), { recursive: true, force: true });
      for (const dir of [path.join(this.dir, name), pluginData(name, this.dir), localLayer(this.dir, name)]) if (fs.existsSync(dir)) await this.o.trash(dir);
    });
  }

  /** Drops what is being looked at, and what another run left behind long ago */
  close(): void {
    for (const token of [...this.open.keys()]) this.cancel(token);
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return;
    }
    for (const n of names) {
      const at = path.join(this.dir, n);
      const st = n.startsWith(FETCH_PREFIX) ? fs.statSync(at, { throwIfNoEntry: false }) : undefined;
      if (st && Date.now() - st.mtimeMs > STALE_MS) fs.rmSync(at, { recursive: true, force: true });
    }
  }

  // ---------- Inside ----------

  /** One change at a time, in this process and among all of them */
  private write<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writing.then(() => alone(this.dir, fn));
    this.writing = run.catch(() => undefined);
    return run;
  }

  /** Writes one plugin's record, and leaves the others as they are now; null takes it out */
  private put(name: string, record: PluginRecord | null): void {
    const { [name]: _was, ...others } = readRecords(this.dir);
    this.putAll(record ? { ...others, [name]: record } : others);
  }

  private putAll(records: PluginRecords): void {
    this.aside = writeRecords(records, this.dir) ?? this.aside;
  }

  private must(token: string): Fetching {
    const f = this.open.get(fetchOf(String(token)));
    if (!f) throw new PluginError('That is no longer here: fetch it again.');
    return f;
  }

  private mustRecord(name: string): PluginRecord {
    const records = readRecords(this.dir);
    if (!isPluginName(name) || !Object.hasOwn(records, name)) throw new PluginError(`There is no plugin "${String(name)}".`);
    return records[name];
  }

  private info(name: string): PluginInfo {
    return this.list().find((p) => p.name === name)!;
  }

  /** The record of the plugin with this name. One whose name differs only in capitals would share its folder. */
  private installedAs(name: string, records = readRecords(this.dir)): PluginRecord | null {
    if (Object.hasOwn(records, name)) return records[name];
    const near = Object.keys(records).find((n) => n.toLowerCase() === name.toLowerCase());
    if (near) throw new PluginError(`A plugin ${near} is installed: remove it first to install ${name}.`);
    return null;
  }

  private async start(src: PluginSource): Promise<{ token: string; f: Fetching }> {
    mustAllow({ source: src.url });
    const token = randomBytes(8).toString('hex');
    const dir = path.join(this.dir, `${FETCH_PREFIX}${token}`);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const f: Fetching = { dir, got: { root: '', commit: '', src }, market: null, staged: null, looks: 0 };
    this.open.set(token, f);
    try {
      f.got = await fetchSource(src, path.join(dir, 'repo'));
      if (!this.open.has(token)) throw new PluginError('Cancelled.');
      f.market = readMarket(folderIn(f.got.root, f.got.src.path));
      const { withdrawn } = f.market ?? {};
      if (withdrawn && markWithdrawn(readRecords(this.dir), f.got.src.url, withdrawn)) {
        await this.write(async () => this.putAll(markWithdrawn(readRecords(this.dir), f.got.src.url, withdrawn) ?? readRecords(this.dir)));
      }
      return { token, f };
    } catch (err) {
      this.cancel(token);
      throw said(err);
    }
  }

  private catalog(token: string, f: Fetching): PluginCatalog {
    const records = readRecords(this.dir);
    const { name, description, plugins } = f.market!;
    // From this marketplace, or straight from the repository it points to
    const here = (p: MarketPlugin) => {
      const r = Object.hasOwn(records, p.name) ? records[p.name] : null;
      if (!r) return false;
      return r.pick ? r.pick === p.name && r.source === f.got.src.url : !!p.at && 'git' in p.at && r.source === p.at.git.url;
    };
    const from = (p: MarketPlugin) => asked(f, p);
    const why = (p: MarketPlugin) => p.problem ?? pluginRefused(from(p));
    // What of it goes by who signed it is not known yet
    const signed = [...new Set(plugins.flatMap((p) => (why(p) ? [] : (pluginRefused({ ...from(p), hash: '' }) ?? []))))];
    const note = signed.length > 1 ? 'Your organisation allows these only signed with a key it knows.' : signed[0];
    return {
      token,
      name: plain(name),
      description: plain(description),
      source: showSource(f.got.src),
      ...(note ? { note: `${plain(note)} Whether one is, is seen once it is fetched.` } : {}),
      plugins: plugins.map((p) => ({ name: p.name, description: plain(p.description), version: plain(p.version), installed: here(p), ...(why(p) ? { problem: plain(why(p)!) } : {}) })),
    };
  }

  /** Copies the plugin out of what was fetched (or fetches the repository its marketplace names), and reads the copy */
  private async stage(token: string, f: Fetching, pick: MarketPlugin | null): Promise<PluginReview> {
    const look = ++f.looks;
    const s = await this.copyOf(f, pick);
    mustAllow(s.record);
    await this.bring(f, s);
    const review = this.review(tokenOf(token, s), s);
    if (!review.same) Object.assign(review, await this.edited(s, true));
    for (const [i, b] of s.brings.entries()) Object.assign(review.brings[i], await this.edited(b));
    // One that took longer than a later look is not what the user is looking at
    if (look !== f.looks) throw new PluginError(NOT_THIS_ONE);
    f.staged = s;
    return review;
  }

  /**
   * Gets the plugins `s` needs, and those they need, that are not installed: from the marketplace `s` is in alone, as
   * another is a stranger the user has not looked at. What cannot be had stays unmet, and the review says so.
   */
  private async bring(f: Fetching, s: Staged): Promise<void> {
    const there = installedPlugins(this.dir);
    const seen = new Set([s.name]);
    const get = async (from: Staged): Promise<void> => {
      for (const n of from.pkg.needs) {
        if (seen.has(n.name) || (n.marketplace && n.marketplace !== f.market?.name)) continue;
        seen.add(n.name);
        const has = there.find((p) => p.name === n.name);
        const pick = f.market?.plugins.find((p) => p.name === n.name && p.at);
        // One from elsewhere keeps its place: it is another plugin of that name
        if (!pick || pluginRefused(asked(f, pick)) || (has && (fits(n, has.pkg.version) || has.record.source !== f.got.src.url))) continue;
        if (s.brings.length >= MAX_BROUGHT) throw new PluginError(`${s.name} needs more than ${MAX_BROUGHT} other plugins.`);
        const b = await this.copyOf(f, pick);
        if (!fits(n, b.pkg.version) || pluginRefused(b.record)) continue;
        await get(b);
        s.brings.push(b);
      }
    };
    await get(s);
  }

  /** What it would replace that the user changed: the files they are asked about, and the rest in words. `all`: with every file that is another in it */
  private async edited(s: Staged, all = false): Promise<Pick<PluginReview, 'mine' | 'edited' | 'changes' | 'inWay'>> {
    const old = this.installedAs(s.name);
    const root = path.join(this.dir, s.name);
    if (!old) return fs.existsSync(root) ? { inWay: inTheWay(root) } : {};
    const was = asInstalled(this.dir, s.name, old.hash);
    const edits = await editsOf(this.dir, s.name, old.hash, s.copy);
    const away = placeFor(this.dir, s.name, (this.o.now ?? Date.now)());
    const changes = all && !edits?.link && edits?.files !== 'all' ? { changes: await fileChanges(was, s.copy) } : {};
    if (!edits) return changes;
    if (!sameOrigin(old, s.record)) return { ...changes, edited: `What you changed in the plugin that is here goes to ${tilde(away)}: this one is from somewhere else.` };
    const text = editsText(edits, away);
    return { ...changes, ...(edits.files !== 'all' && edits.files.length ? { mine: editsShown(edits.files, this.dir, s.name, was, s.copy) } : {}), ...(text ? { edited: text } : {}) };
  }

  private async copyOf(f: Fetching, pick: MarketPlugin | null): Promise<Staged> {
    let from = f.got;
    let folder = f.got.src.path;
    if (pick) {
      if (!pick.at) throw new PluginError(`${pick.name} can't be installed: ${pick.problem ?? 'its marketplace does not say where it is'}`);
      mustAllow(asked(f, pick));
      if ('git' in pick.at) {
        from = await fetchSource(pick.at.git, fs.mkdtempSync(path.join(f.dir, 'repo-')));
        folder = from.src.path;
      } else folder = path.join(f.got.src.path ?? '', pick.at.folder);
    }
    const root = folderIn(from.root, folder);
    if (!pick && !looksLikePlugin(root)) throw new PluginError(notOne(root, showSource(f.got.src)));
    const copy = fs.mkdtempSync(path.join(f.dir, 'copy-'));
    const { hash, signable, left } = await copyPlugin(root, copy, from.root);
    const pkg = readPackage(copy, { ...(pick ? { entry: pick.entry } : {}), fallback: pick?.name ?? sourceName(f.got.src) });
    if (left.length) pkg.problems.push(`Left out, as links that lead out of it: ${left.slice(0, 5).join(', ')}${left.length > 5 ? ` and ${left.length - 5} more` : ''}`);
    // In a marketplace it goes by the marketplace's name for it
    const name = pick?.name ?? pkg.name;
    if (name.toLowerCase() === LOCAL) throw new PluginError(`A plugin cannot be named "${LOCAL}": your own files over plugins are in the folder of that name.`);
    const { key, problem } = signerOf(copy, signable);
    const back = key === undefined ? undefined : f.market?.withdrawn[key];
    if (back !== undefined) throw new PluginError(withdrawnWhy(name, back));
    const adds = !!key && entryBrings(copy, pick?.entry);
    if (problem || adds) pkg.problems.push(problem ?? `${SIGNATURE}: its marketplace adds parts that are not in the signed files. The plugin counts as not signed`);
    const by = Object.entries(f.market?.keys ?? {}).find(([, k]) => k === key)?.[0];
    const { url: source, ref, path: at } = f.got.src;
    const record: Staged['record'] = { source, ...(ref ? { ref } : {}), ...(at ? { path: at } : {}), ...(pick ? { pick: pick.name, entry: pick.entry } : {}), ...(from.commit ? { commit: from.commit } : {}), hash, ...(key && !adds ? { signed: { key, ...(by ? { by } : {}) } } : {}) };
    return { id: randomBytes(8).toString('hex'), name, copy, pkg, record, over: this.installedAs(name)?.hash ?? '', brings: [] };
  }

  /** Whether an organisation requires the installed plugin of this name, so that nobody here removes it (required.ts) */
  protected isRequired(_name: string): boolean {
    return false;
  }

  private otherKey(s: Staged): string {
    const old = this.installedAs(s.name);
    return old && sameOrigin(old, s.record) ? otherKey(old, s.record, plain([s.name, s.pkg.version].filter(Boolean).join(' ')), this.isRequired(s.name)) : '';
  }

  private review(token: string, s: Staged): PluginReview {
    const old = this.installedAs(s.name);
    const installed = installedPlugins(this.dir);
    // As each will be there once this is installed. It is held against those that will be there with it: the one it
    // builds on may come along, and what loosens that one is a question of this card
    const will = (x: Staged): InstalledPlugin => {
      const had = this.installedAs(x.name);
      return { name: x.name, root: x.copy, data: pluginData(x.name, this.dir), pkg: x.pkg, record: { installedAt: 0, updatedAt: 0, ...x.record, enabled: had?.enabled ?? true, ...(had && sameOrigin(had, x.record) ? { options: this.given(x), agreed: had.agreed } : {}) } };
    };
    const after = [...installed.filter((p) => !s.brings.some((b) => b.name === p.name)), ...s.brings.map(will)];
    const shown = (p: InstalledPlugin, there = installed) => this.facts({ ...p, local: this.over(p.name, p.record) }, there, installed);
    const asks = <T extends Pick<PluginFacts, 'sets'>>(x: Staged, of: T): T => ({ ...of, sets: [...this.sent(x), ...of.sets] });
    const facts = shown(will(s), after);
    const now = installed.find((p) => p.name === s.name);
    facts.problems.push(...unmet(s.pkg.needs, after));
    const brings = s.brings.map((b) => asks(b, shown(will(b), after)));
    if (!old || !now) return { ...facts, token, brings, gone: [] };
    const was = shown(now);
    const no = this.otherKey(s);
    if (no) facts.problems.push(no);
    return { ...facts, ...asks(s, against(facts, was)), token, brings, replaces: { version: was.version, commit: was.commit, source: was.source }, ...(!s.brings.length && old.hash === s.record.hash && JSON.stringify(old.entry) === JSON.stringify(s.record.entry) ? { same: true } : {}) };
  }
}


/** What the organisation is asked about a plugin of the marketplace that was fetched (pluginRefused) */
const asked = ({ got: { src } }: Fetching, p: MarketPlugin) => ({ source: src.url, ref: src.ref, path: src.path, pick: p.name, entry: p.entry });

/** Throws why the organisation does not allow a plugin from there (pluginRefused) */
function mustAllow(r: Parameters<typeof pluginRefused>[0]): void {
  const no = pluginRefused(r);
  if (no) throw new PluginError(no);
}


/** A review's token: that of what was fetched, and the id of the copy it shows */
const fetchOf = (token: string): string => token.split('.')[0];
const tokenOf = (token: string, s: Staged): string => `${fetchOf(token)}.${s.id}`;

/** The name of a plugin's secret in the Keychain: another than that of the version kept beside it (`taken`) */
function secretName(plugin: string, key: string, taken?: unknown): string {
  const name = `plugin.${plugin}.${key}`;
  return keychainName(taken) === name ? `${name}.2` : name;
}

/** Drops the secrets of a record that neither the new one nor the version kept beside it has */
function dropUnused(old: PluginRecord | null, now?: PluginRecord): void {
  const of = (r: PluginRecord | null | undefined) => [r?.options, r?.before?.options].flatMap((o) => Object.values(o ?? {}));
  for (const v of new Set(of(old))) if (!of(now).includes(v)) dropSecret(v);
}

/** The same plugin, whichever version: from the same place under the same name there */
const sameOrigin = (a: Staged['record'], b: Staged['record']): boolean => a.source === b.source && a.pick === b.pick && a.path === b.path;

/** The values a plugin has with `next` over them, those it no longer asks for left out. Throws on one that does not fit. */
function withValues(pkg: PluginPackage, had: OptionValues | undefined, next: Record<string, unknown>): OptionValues {
  const out: OptionValues = {};
  for (const key of Object.keys(next)) if (!pkg.options.some((o) => o.key === key)) throw new PluginError(`The plugin has no setting "${key}"${pkg.options.length ? `: it has ${pkg.options.map((o) => o.key).join(', ')}` : ''}.`);
  for (const o of pkg.options) {
    const given = Object.hasOwn(next, o.key);
    // (what stands for one in the Keychain is the app's to write: typed, it could name a key of another service)
    if (given && namesKey(next[o.key])) throw new PluginError(`"${plain(o.title)}" cannot be a name of the Keychain: type the value itself.`);
    const r = checkOption(o, given ? next[o.key] : had && Object.hasOwn(had, o.key) ? had[o.key] : undefined);
    if ('problem' in r) {
      // One it had may not fit a newer version's setting: the default then
      if (given) throw new PluginError(`${r.problem}.`);
    } else if (r.value !== undefined) out[o.key] = r.value;
  }
  return out;
}

/** An error that may quote what was fetched, fit to show */
const said = (err: unknown): PluginError => new PluginError(plain(err instanceof Error ? err.message : String(err)));

/** What a folder with a plugin's name is that there is no record of */
function inTheWay(root: string): string {
  const count = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;
  const pkg = looksLikePlugin(root) ? readPackage(root, { fallback: path.basename(root) }) : null;
  return `${tilde(root)} is in the way. Silo has no record of that folder: ${[pkg && plain([pkg.name, pkg.version].filter(Boolean).join(' ')), `${count} file${count === 1 ? '' : 's'}`].filter(Boolean).join(', ')}.`;
}

/** Why a folder is no plugin, and what it is instead when that is plain */
function notOne(root: string, where: string): string {
  if (fs.existsSync(path.join(root, 'mod.json'))) return `${where} is a mod: add it in Settings → Mods.`;
  return `There is no plugin at ${where}: no plugin.json, no marketplace.json, and no skills, commands, agents, hooks or MCP servers in the usual places.`;
}
