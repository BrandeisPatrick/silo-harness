// How deep sub-sessions nest, how many there may be, how many sessions run at once, and the permission mode sub-sessions
// start in: the `subagents` settings.

import type { AppConfig, PermissionMode, SubagentLimits } from '../../shared/types';
import { modeNamed } from '../permissions';

/** Each limit's number when nothing is set, and the most it may be: every running session has its own requests, shell and browser tabs. */
export const SUBAGENT_LIMITS: Record<keyof SubagentLimits, { usual: number; most: number }> = {
  maxDepth: { usual: 2, most: 4 },
  maxRunning: { usual: 4, most: 12 },
  maxChildren: { usual: 12, most: 100 },
  maxTotal: { usual: 6, most: 12 },
};

/** The limits a config sets. One that is missing or no whole number above 0 is the usual one; one too high is the most. */
export function subagentLimits(cfg?: Pick<AppConfig, 'subagents'>): SubagentLimits {
  const set = (cfg?.subagents ?? {}) as Record<string, unknown>;
  const of = (key: keyof SubagentLimits): number => {
    const { usual, most } = SUBAGENT_LIMITS[key];
    const v = set[key];
    return typeof v === 'number' && Number.isInteger(v) && v > 0 ? Math.min(v, most) : usual;
  };
  return { maxDepth: of('maxDepth'), maxRunning: of('maxRunning'), maxChildren: of('maxChildren'), maxTotal: of('maxTotal') };
}

/** The permission mode the user set for sub-sessions; undefined for that of the session that starts one */
export function subagentMode(cfg?: Pick<AppConfig, 'subagents'>): PermissionMode | undefined {
  return modeNamed(cfg?.subagents?.mode);
}
