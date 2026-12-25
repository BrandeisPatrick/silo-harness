// The command that makes a new git worktree ready to work in ("npm ci"), for a project folder: what the user set with
// /worktree setup, else the project's settings.json once its exact content is trusted, else the user's own, else a
// plugin's, once the user agreed to that very command.

import fs from 'node:fs';
import type { AppConfig } from '../../shared/types';
import { isRecord } from '../platform';
import { pluginLayer } from './plugin-settings';
import { contentHash, projectSettingsPath, trustKey, userSettingsPath } from './settings';

export interface WorktreeCommand {
  command: string;
  from: 'you' | 'project' | 'settings' | 'plugin';
  /** The plugin's name */
  plugin?: string;
}

/** `worktrees.setup` of a settings file; '' when it has none, cannot be read, or is not the content that was trusted */
function setupIn(file: string, trusted?: string | null): string {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    if (trusted !== undefined && trusted !== contentHash(raw)) return '';
    const parsed = JSON.parse(raw) as unknown;
    const setup = isRecord(parsed) && isRecord(parsed.worktrees) ? parsed.worktrees.setup : '';
    return typeof setup === 'string' ? setup.trim() : '';
  } catch {
    return '';
  }
}

/** What runs in a new worktree of the project `cwd` is in, or null */
export function worktreeSetupOf(cfg: Pick<AppConfig, 'worktreeSetup' | 'settingsTrusted'>, cwd: string): WorktreeCommand | null {
  const key = trustKey(cwd);
  const own = cfg.worktreeSetup?.[key];
  if (own !== undefined) return own ? { command: own, from: 'you' } : null;
  const project = setupIn(projectSettingsPath(key), cfg.settingsTrusted?.[key] ?? null);
  if (project) return { command: project, from: 'project' };
  const user = setupIn(userSettingsPath());
  if (user) return { command: user, from: 'settings' };
  const plugin = pluginLayer()?.worktree;
  return plugin?.command ? { ...plugin, from: 'plugin' } : null;
}
