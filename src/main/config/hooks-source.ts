// The hooks of the settings files, for a session in a given folder: the user's settings.json always, the folder's
// project settings.json only while the user trusts its exact content (the same SHA-256 approval the settings layer
// uses). Files are read again when they change on disk (by size and mtime), so an edit applies to the next event.
// Then the hooks of the plugins that are on (docs/plugins.md): the user saw their commands and installed them.

import fs from 'node:fs';
import type { AppConfig } from '../../shared/types';
import { contentHash, projectSettingsPath, trustKey, userSettingsPath } from './settings';
import { validateHooks, validatePortableHooks, type HooksBlock } from '../hooks';
import type { SettingsHookSet } from '../hooks';
import { type InstalledPlugin, pluginsOn, pluginValues } from '../workspace';
import { isRecord, optionTexts } from '../platform';

interface Read {
  sig: string;
  hash: string;
  block: HooksBlock | null;
  disabled?: boolean;
}

/** A plugin's hooks, checked like a settings file's: a block per file that has them */
export function hooksOfPlugin(p: Pick<InstalledPlugin, 'root' | 'pkg'>): (HooksBlock & { portable: boolean })[] {
  return p.pkg.hooks.map((h) => {
    const block = h.portable ? validatePortableHooks(h.raw, p.root) : validateHooks(h.raw);
    return { ...block, portable: h.portable, problems: block.problems.map((x) => ({ ...x, message: `${x.message} (${h.from})` })) };
  });
}

export class SettingsHooks {
  private cache = new Map<string, Read>();
  /** By package: it is read once for each copy that was installed, and when its settings change */
  private plugins = new WeakMap<InstalledPlugin['pkg'], { options: string; sets: SettingsHookSet[] }>();

  constructor(private readonly opts: { config: () => AppConfig; userFile?: () => string }) {}

  private read(file: string): Read | null {
    let st: fs.Stats;
    try {
      st = fs.statSync(file);
    } catch {
      this.cache.delete(file);
      return null;
    }
    const sig = `${st.size}:${st.mtimeMs}:${st.ino}`;
    const known = this.cache.get(file);
    if (known && known.sig === sig) return known;
    let raw = '';
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
    const r: Read = { sig, hash: contentHash(raw), block: null };
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (isRecord(parsed)) {
        if (parsed.hooks !== undefined) r.block = validateHooks(parsed.hooks);
        if (parsed.disableAllHooks === true) r.disabled = true;
      }
    } catch {
      /* the settings layer reports a file that does not parse */
    }
    this.cache.set(file, r);
    return r;
  }

  /**
   * The hook sets that apply in `cwd`, and whether your own file turns every hook off. A project's disableAllHooks is
   * about its own hooks alone: yours and your plugins' may be guards, which a repository must not take away.
   */
  forCwd(cwd: string): { sets: SettingsHookSet[]; disabled: boolean } {
    const sets: SettingsHookSet[] = [];
    const userFile = this.opts.userFile?.() ?? userSettingsPath();
    const user = this.read(userFile);
    if (user?.block?.groups.length) sets.push({ groups: user.block.groups, source: 'user', label: userFile });
    // A worktree has the project's own hooks, whether or not its settings file is committed: one may be a guard
    const projectFile = projectSettingsPath(trustKey(cwd));
    if (projectFile !== userFile) {
      const project = this.read(projectFile);
      const trusted = project && (this.opts.config().settingsTrusted ?? {})[trustKey(cwd)] === project.hash;
      if (project && trusted && !project.disabled && project.block?.groups.length) sets.push({ groups: project.block.groups, source: 'project', label: projectFile });
    }
    for (const p of pluginsOn()) sets.push(...this.ofPlugin(p));
    return { sets, disabled: user?.disabled === true };
  }

  private ofPlugin(p: InstalledPlugin): SettingsHookSet[] {
    let known = this.plugins.get(p.pkg);
    const options = JSON.stringify([p.record.options, p.record.setAt]);
    if (!known || known.options !== options) {
      const plugin = { name: p.name, root: p.root, data: p.data, settings: optionTexts(p.pkg.options, pluginValues(p)) };
      const sets = hooksOfPlugin(p).filter((b) => b.groups.length).map((b): SettingsHookSet => ({ groups: b.groups, source: 'plugin', label: p.name, plugin: { ...plugin, portable: b.portable } }));
      known = { options, sets };
      this.plugins.set(p.pkg, known);
    }
    return known.sets;
  }

  /** The problems of the files' hooks blocks (applied or not), for Settings → Hooks. */
  problems(cwd: string): { file: string; key: string; message: string }[] {
    const out: { file: string; key: string; message: string }[] = [];
    const userFile = this.opts.userFile?.() ?? userSettingsPath();
    for (const file of [userFile, projectSettingsPath(trustKey(cwd))]) {
      const r = this.read(file);
      for (const p of r?.block?.problems ?? []) out.push({ file, ...p });
    }
    return out;
  }
}
