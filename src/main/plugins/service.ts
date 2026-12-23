// The plugins of this Mac: fetch one and show it, install exactly the copy that was shown, look for a newer one, turn
// it on and off, remove it. Everything is under <config folder>/plugins: a folder for each plugin, .installed.json (the
// record), .data (what plugins keep), and .fetch-… for what is being looked at.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PluginCatalog, PluginFetched, PluginInfo, PluginReview } from '../../shared/plugins';
import { type InstalledPlugin, installedPlugins, isPluginName, looksLikePlugin, pluginData, PluginError, type PluginPackage, type PluginRecord, pluginsDir, readPackage, readRecords, writeRecords } from '../workspace';
import { copyPlugin, type Fetched, fetchSource, folderIn } from './fetch';
import { type Market, type MarketPlugin, readMarket } from './market';
import { plain } from './plain';
import { against, pluginFacts } from './review';
import { parseSource, type PluginSource, showSource, sourceName } from './source';

export interface PluginsOptions {
  /** <config folder>/plugins; the tests give one */
  dir?: string;
  /** Moves a folder to the Trash */
  trash: (dir: string) => Promise<void>;
  now?: () => number;
}

/** Where the silo command puts what it removes, for the app to move to the Trash */
export const REMOVED_DIR = '.removed';

/** A copy that can be installed as it is */
interface Staged {
  name: string;
  copy: string;
  pkg: PluginPackage;
  record: Omit<PluginRecord, 'installedAt' | 'updatedAt' | 'enabled'>;
}

/** Something fetched: a folder of its own under the plugins folder, until it is installed or dropped */
interface Fetching {
  dir: string;
  got: Fetched;
  /** What the record says of where it is from: as asked, with the branch and the folder told apart */
  market: Market | null;
  staged: Staged | null;
}

const FETCH_PREFIX = '.fetch-';
/** What another run left behind is swept after this long (a command may be asking its question now) */
const STALE_MS = 60 * 60_000;

export class Plugins {
  private readonly open = new Map<string, Fetching>();
  /** Fetches wait for nothing; what writes the folders does so one at a time */
  private writing: Promise<unknown> = Promise.resolve();

  constructor(private readonly o: PluginsOptions) {}

  get dir(): string {
    return this.o.dir ?? pluginsDir();
  }

  list(): PluginInfo[] {
    return installedPlugins(this.dir).map((p) => ({ ...pluginFacts(p), enabled: p.record.enabled, installedAt: p.record.installedAt, updatedAt: p.record.updatedAt, dir: p.root }));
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

  /** Installs the copy that was reviewed, in the place of the one there was. A new plugin is on; an updated one stays as it was. */
  install(token: string): Promise<PluginInfo> {
    return this.write(async () => {
      const f = this.must(token);
      const s = f.staged;
      if (!s) throw new PluginError('Pick a plugin first.');
      const records = readRecords(this.dir);
      const old = this.installedAs(s.name, records);
      const root = path.join(this.dir, s.name);
      const aside = path.join(f.dir, 'old', s.name);
      if (old) {
        fs.mkdirSync(path.dirname(aside), { recursive: true });
        if (fs.existsSync(root)) fs.renameSync(root, aside);
      } else if (fs.existsSync(root)) throw new PluginError(`${root} is in the way: it is not a plugin installed here. Move it, then try again.`);
      try {
        fs.renameSync(s.copy, root);
        const now = (this.o.now ?? Date.now)();
        // Another source under the same name is another plugin: what the old one's mods were granted is not its
        const same = old && old.source === s.record.source && old.pick === s.record.pick && old.path === s.record.path;
        records[s.name] = { ...s.record, installedAt: same ? old.installedAt : now, updatedAt: now, enabled: old?.enabled ?? true };
        writeRecords(records, this.dir);
      } catch (err) {
        fs.rmSync(root, { recursive: true, force: true });
        if (fs.existsSync(aside)) fs.renameSync(aside, root);
        throw err;
      }
      if (fs.existsSync(aside)) await this.o.trash(aside).catch((err: unknown) => console.warn('[plugins] the old copy was not moved to the Trash:', err));
      f.staged = null;
      if (!f.market || f.market.plugins.length === 1) this.cancel(token);
      return this.info(s.name);
    });
  }

  /** Drops what was fetched */
  cancel(token: string): void {
    const f = this.open.get(token);
    if (!f) return;
    this.open.delete(token);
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
      this.mustRecord(name);
      const records = readRecords(this.dir);
      records[name].enabled = on;
      writeRecords(records, this.dir);
    });
  }

  /** Its folder and what it kept go to the Trash */
  remove(name: string): Promise<void> {
    return this.write(async () => {
      this.mustRecord(name);
      // Out of the record first: whatever happens next, nothing of it is used any more
      const records = readRecords(this.dir);
      delete records[name];
      writeRecords(records, this.dir);
      for (const dir of [path.join(this.dir, name), pluginData(name, this.dir)]) if (fs.existsSync(dir)) await this.o.trash(dir);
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

  private write<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writing.then(fn);
    this.writing = run.catch(() => undefined);
    return run;
  }

  private must(token: string): Fetching {
    const f = this.open.get(String(token));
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
    const token = randomBytes(8).toString('hex');
    const dir = path.join(this.dir, `${FETCH_PREFIX}${token}`);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const f: Fetching = { dir, got: { root: '', commit: '', src }, market: null, staged: null };
    this.open.set(token, f);
    try {
      f.got = await fetchSource(src, path.join(dir, 'repo'));
      if (!this.open.has(token)) throw new PluginError('Cancelled.');
      f.market = readMarket(folderIn(f.got.root, f.got.src.path));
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
    return {
      token,
      name: plain(name),
      description: plain(description),
      source: showSource(f.got.src),
      plugins: plugins.map((p) => ({ name: p.name, description: plain(p.description), version: plain(p.version), installed: here(p), ...(p.problem ? { problem: plain(p.problem) } : {}) })),
    };
  }

  /** Copies the plugin out of what was fetched (or fetches the repository its marketplace names), and reads the copy */
  private async stage(token: string, f: Fetching, pick: MarketPlugin | null): Promise<PluginReview> {
    let from = f.got;
    let folder = f.got.src.path;
    if (pick) {
      if (!pick.at) throw new PluginError(`${pick.name} can't be installed: ${pick.problem ?? 'its marketplace does not say where it is'}`);
      if ('git' in pick.at) {
        from = await fetchSource(pick.at.git, fs.mkdtempSync(path.join(f.dir, 'repo-')));
        folder = from.src.path;
      } else folder = path.join(f.got.src.path ?? '', pick.at.folder);
    }
    const root = folderIn(from.root, folder);
    if (!pick && !looksLikePlugin(root)) throw new PluginError(notOne(root, showSource(f.got.src)));
    const copy = fs.mkdtempSync(path.join(f.dir, 'copy-'));
    const { hash, left } = await copyPlugin(root, copy, from.root);
    const pkg = readPackage(copy, { ...(pick ? { entry: pick.entry } : {}), fallback: pick?.name ?? sourceName(f.got.src) });
    if (left.length) pkg.problems.push(`Left out, as links that lead out of it: ${left.slice(0, 5).join(', ')}${left.length > 5 ? ` and ${left.length - 5} more` : ''}`);
    // In a marketplace it goes by the marketplace's name for it
    const name = pick?.name ?? pkg.name;
    const { url: source, ref, path: at } = f.got.src;
    const record: Staged['record'] = { source, ...(ref ? { ref } : {}), ...(at ? { path: at } : {}), ...(pick ? { pick: pick.name, entry: pick.entry } : {}), ...(from.commit ? { commit: from.commit } : {}), hash };
    f.staged = { name, copy, pkg, record };
    return this.review(token, f.staged);
  }

  private review(token: string, s: Staged): PluginReview {
    const old = this.installedAs(s.name);
    const shown = (root: string, pkg: PluginPackage, record: Staged['record']) => pluginFacts({ name: s.name, root, data: pluginData(s.name, this.dir), pkg, record });
    const facts = shown(s.copy, s.pkg, s.record);
    const now: InstalledPlugin | undefined = old ? installedPlugins(this.dir).find((p) => p.name === s.name) : undefined;
    if (!old || !now) return { ...facts, token, gone: [] };
    const was = shown(now.root, now.pkg, now.record);
    return { ...facts, ...against(facts, was), token, replaces: { version: was.version, commit: was.commit, source: was.source }, ...(old.hash === s.record.hash && JSON.stringify(old.entry) === JSON.stringify(s.record.entry) ? { same: true } : {}) };
  }
}

/** An error that may quote what was fetched, fit to show */
const said = (err: unknown): PluginError => new PluginError(plain(err instanceof Error ? err.message : String(err)));

/** Why a folder is no plugin, and what it is instead when that is plain */
function notOne(root: string, where: string): string {
  if (fs.existsSync(path.join(root, 'mod.json'))) return `${where} is a mod: add it in Settings → Mods.`;
  return `There is no plugin at ${where}: no plugin.json, no marketplace.json, and no skills, commands, agents, hooks or MCP servers in the usual places.`;
}
