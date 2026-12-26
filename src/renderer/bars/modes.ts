// Permission modes: labels, descriptions, icons and chip tints (see PermissionMode in shared/types.ts).

import type { AppConfig, PermissionMode } from '../../shared/types';
import type { IconName } from '../icons.js';

export type ModeTone = 'neutral' | 'accent' | 'success' | 'danger';

export interface ModeInfo {
  /** Its one name, wherever a mode is shown (main/permissions/modes.ts has the same) */
  label: string;
  /** One line under the label in the mode menu, also the chip's tooltip */
  desc: string;
  /** Second sentence of the "Permission mode: …" notice */
  hint: string;
  icon: IconName;
  tone: ModeTone;
  /** Class on #mode-btn ('' for the plain chip) */
  chipClass: string;
}

export const MODES: Record<PermissionMode, ModeInfo> = {
  ask: {
    label: 'Ask',
    desc: 'Approve commands, writes and edits',
    hint: 'Commands and edits ask first',
    icon: 'shield-check',
    tone: 'neutral',
    chipClass: '',
  },
  acceptEdits: {
    label: 'Accept edits',
    desc: 'Edits run; commands still ask',
    hint: 'Edits in the working folder run without asking; commands still ask',
    icon: 'file-check',
    tone: 'neutral',
    chipClass: 'accept-edits',
  },
  auto: {
    label: 'Auto',
    desc: 'Runs on its own; a safety check blocks risky actions',
    hint: 'A safety check blocks risky actions; you can allow them',
    icon: 'zap',
    tone: 'accent',
    chipClass: 'auto',
  },
  plan: {
    label: 'Plan',
    desc: 'Read-only; propose a plan to approve',
    hint: 'Read-only until you approve a plan',
    icon: 'clipboard',
    tone: 'success',
    chipClass: 'plan',
  },
  bypass: {
    label: 'Bypass',
    desc: 'Runs everything without asking',
    hint: 'Everything runs without asking, risky actions too',
    icon: 'shield-off',
    tone: 'danger',
    chipClass: 'bypass',
  },
};

/** The order every list of them has */
export const MODE_ORDER = Object.keys(MODES) as PermissionMode[];
/** ⇧Tab cycles these; Bypass is only reachable from the menu. */
export const MODE_CYCLE: PermissionMode[] = ['ask', 'acceptEdits', 'auto', 'plan'];
export const MODE_CHIP_CLASSES = Object.values(MODES)
  .map((m) => m.chipClass)
  .filter(Boolean);

export function isMode(m: unknown): m is PermissionMode {
  return typeof m === 'string' && Object.prototype.hasOwnProperty.call(MODES, m);
}

/** The mode of the session on screen: its own, else what new sessions start in; unknown strings (e.g. the retired "readonly") fall back to ask. */
export function modeOf(config: Pick<AppConfig, 'permissionMode' | 'sessionMode'> | undefined): PermissionMode {
  const mode = config?.sessionMode ?? config?.permissionMode;
  return isMode(mode) ? mode : 'ask';
}

/** `refused`: the modes an organisation does not allow; they are passed over */
export function nextMode(mode: PermissionMode, refused: Partial<Record<PermissionMode, string>> = {}): PermissionMode {
  const at = MODE_CYCLE.indexOf(mode);
  const round = [...MODE_CYCLE.slice(at + 1), ...MODE_CYCLE.slice(0, at + 1)];
  return round.find((m) => !refused[m]) ?? mode;
}
