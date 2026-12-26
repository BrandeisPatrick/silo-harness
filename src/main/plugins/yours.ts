// What of the user's, or of the project they are in, has the name of something a plugin brings, and so has its place: a
// copy that was made to change it, and stays behind when the plugin moves on. The plugin's row names it.

import path from 'node:path';
import type { PluginInstead } from '../../shared/plugins';
import { ownCases } from '../cases';
import { ownFlows } from '../flows';
import { agentsOfPlugin, type InstalledPlugin, loadAgents, ownSkills, skillsOfPlugin } from '../workspace';

interface Own {
  name: string;
  file: string;
  source: string;
}

/** `cwd`: the project whose files count, beside the user's own */
export function yoursInstead(plugins: readonly InstalledPlugin[], cwd: string): Map<string, PluginInstead[]> {
  const out = new Map<string, PluginInstead[]>();
  if (!plugins.some((p) => p.record.enabled && !p.refused)) return out;
  const own: Record<PluginInstead['kind'], Own[]> = {
    flow: ownFlows(cwd),
    case: ownCases(cwd),
    agent: loadAgents(cwd).flatMap((a) => (a.source === 'user' || a.source === 'project' ? [{ name: a.name, file: a.path, source: a.source }] : [])),
    skill: ownSkills(cwd).map((s) => ({ name: s.name, file: s.path, source: s.source })),
  };
  for (const p of plugins) {
    if (!p.record.enabled || p.refused) continue;
    const bare = (names: { name: string }[]): string[] => names.map(({ name }) => name.slice(p.name.length + 1));
    const its: Record<PluginInstead['kind'], string[]> = {
      flow: ownFlows(cwd, p.pkg.flows.map(({ file }) => file)).map((f) => f.name),
      case: p.pkg.cases.map(({ file }) => path.basename(file).replace(/\.md$/i, '')),
      agent: bare(agentsOfPlugin(p)),
      skill: bare(skillsOfPlugin(p)),
    };
    const found = (Object.keys(own) as PluginInstead['kind'][]).flatMap((kind) =>
      its[kind].flatMap((name): PluginInstead[] => {
        const mine = own[kind].find((o) => o.name.toLowerCase() === name.toLowerCase());
        return mine ? [{ kind, name, file: mine.file, whose: mine.source === 'project' ? 'project' : 'user', ...(kind === 'flow' && p.first ? { behind: true as const } : {}) }] : [];
      }),
    );
    if (found.length) out.set(p.name, found);
  }
  return out;
}
