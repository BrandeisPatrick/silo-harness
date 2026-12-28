// Which version of its plugin a run goes by, and what is installed now. A run keeps the text of its flow, so its steps,
// limits and signatures stay as they were; the agents, skills and scripts of a plugin are those that are installed when a
// step begins. Whoever signs is told when the two are not the same.

import fs from 'node:fs';
import type { FlowInfo, FlowRelease } from '../../shared/flows';
import { tilde } from '../platform';
import { fillPluginText, type InstalledPlugin, installedPlugins, pluginText } from '../workspace';

export const releaseOf = ({ pkg, record }: Pick<InstalledPlugin, 'pkg' | 'record'>): FlowRelease => ({ version: pkg.version, ...(record.commit ? { commit: record.commit } : {}), hash: record.hash });

/** Where a plugin does not say its version, and where two call themselves the same: the first letters of the commit, or of the hash */
const exact = (r: FlowRelease): string => (r.commit ?? r.hash).slice(0, 7);

/** "contracts-kit 0.1.2"; a run from before this was written down has the name alone */
export const pluginOf = ({ plugin, release }: Pick<FlowInfo, 'plugin' | 'release'>): string | undefined => plugin && [plugin, release && (release.version || exact(release))].filter(Boolean).join(' ');

/** What two runs of a flow go by, in words, where that is not the same: another version, or one is of no plugin */
export function otherRelease(old: FlowInfo, flow: FlowInfo): { was: string; now: string } | undefined {
  if (old.plugin === flow.plugin && old.release?.hash === flow.release?.hash) return undefined;
  const [was, now] = [pluginOf(old), pluginOf(flow)];
  const said = (f: FlowInfo, name: string | undefined): string => (!name ? tilde(f.file) : was === now && f.release ? `${name} (${f.release.hash.slice(0, 7)})` : name);
  return { was: said(old, was), now: said(flow, now) };
}

const installed = (name: string): InstalledPlugin | undefined => installedPlugins().find((p) => p.name === name);

/** What is installed of the run's plugin now, where that is another version than the run goes by */
export function otherInstalled(flow: FlowInfo): string | undefined {
  const p = flow.plugin && flow.release ? installed(flow.plugin) : undefined;
  return p && p.record.hash !== flow.release!.hash ? pluginOf({ plugin: p.name, release: releaseOf(p) }) : undefined;
}

/** Where the plugin stands, whatever its version */
export const folderOf = (flow: FlowInfo): string | undefined => (flow.plugin ? installed(flow.plugin)?.root : undefined);

const fileNow = (file: string): string | null => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

/**
 * For whoever is to sign: that the run goes by another version than is installed, or by its flow as it was before its
 * file changed; '': it is all the same. `raw`: the text the run has.
 */
export function flowNow(flow: FlowInfo, raw: string): string {
  const { plugin: name, release: was } = flow;
  const by = `This run goes by ${pluginOf(flow) ?? 'the flow file as it was when it began'}`;
  if (!name) {
    const now = fileNow(flow.file);
    return !raw || now === raw ? '' : `${by}; the file ${now === null ? 'is not there any more' : 'has changed since'}.`;
  }
  const p = installed(name);
  if (!p) return `${by}, which is not installed any more.`;
  if (p.refused) return `${by}, which your organisation does not allow now.`;
  if (!p.record.enabled) return `${by}, which is off now.`;
  if (was && was.hash !== p.record.hash) {
    const is = releaseOf(p);
    const same = is.version === was.version && is.version !== '';
    return `${by}${same ? ` (${exact(was)})` : ''}; installed is ${same ? `another ${is.version} (${exact(is)})` : is.version || exact(is)}.`;
  }
  const now = fileNow(flow.file);
  // (a run from before versions were written down: where its file was may be gone with that version)
  if (now === null) return was ? `${by}; its flow is not there any more.` : '';
  return !raw || fillPluginText(now, pluginText(p)) === raw ? '' : `${by} as it was when it began; its flow has changed since.`;
}
