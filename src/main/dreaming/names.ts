// The dreaming defaults and the names both sides need (src/shared is types only: both builds compile it). The window
// has its own copy of the tool names and the id pattern in src/renderer/dreaming.ts; test/dreaming.js checks they agree.

import type { DreamingConfig } from '../../shared/dreaming';

export const DEFAULT_DREAMING: DreamingConfig = { daily: false, time: '03:00', mode: 'approve', skills: true, mods: true, memory: true };
