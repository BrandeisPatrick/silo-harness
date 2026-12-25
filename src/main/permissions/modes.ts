// The permission modes in order, and what they are called. A session may start another one (a sub-session), and what
// it may give that one is decided by this order: never more than it has itself, unless the user said so.

import type { PermissionMode } from '../../shared/types';

/** Every mode, from the one that lets the least run without a question to the one that lets everything run */
const TIGHT_TO_LOOSE: readonly PermissionMode[] = ['plan', 'ask', 'acceptEdits', 'auto', 'bypass'];

const WORDS: Record<PermissionMode, { name: string; description: string }> = {
  ask: { name: 'Ask', description: 'Commands and edits ask first' },
  acceptEdits: { name: 'Accept edits', description: 'Edits in the folder run; commands still ask' },
  auto: { name: 'Auto', description: 'Runs on its own; a safety check blocks risky actions' },
  plan: { name: 'Plan', description: 'Only looks, then proposes a plan' },
  bypass: { name: 'Bypass', description: 'Runs everything without asking' },
};

/** The names agent files use for the modes that have another one in Claude Code */
const OTHER_NAMES: Record<string, PermissionMode> = { default: 'ask', bypassPermissions: 'bypass' };

/** What a mode is called and what it does, in the words a card or a menu shows */
export function modeWords(mode: PermissionMode): { name: string; description: string } {
  return WORDS[mode];
}

export function isPermissionMode(v: unknown): v is PermissionMode {
  return (TIGHT_TO_LOOSE as readonly unknown[]).includes(v);
}

/** The mode a text names, in this app's words or Claude Code's (`default`, `bypassPermissions`); undefined for any other */
export function modeNamed(v: unknown): PermissionMode | undefined {
  const text = typeof v === 'string' ? v.trim() : '';
  return isPermissionMode(text) ? text : Object.hasOwn(OTHER_NAMES, text) ? OTHER_NAMES[text] : undefined;
}

/** Whether `a` lets more run without a question than `b` does */
export function looser(a: PermissionMode, b: PermissionMode): boolean {
  return TIGHT_TO_LOOSE.indexOf(a) > TIGHT_TO_LOOSE.indexOf(b);
}

/** The one of two modes that lets less run without a question */
export function narrower(a: PermissionMode, b: PermissionMode): PermissionMode {
  return looser(a, b) ? b : a;
}
