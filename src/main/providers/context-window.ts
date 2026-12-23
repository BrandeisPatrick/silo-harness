// The configured model's context window and what follows from the config: how many tokens a request may take, how many
// a session may reach before it is shortened, whether the optional tool families are offered at all, and whether the tool groups come up front. Facts about the
// provider and the config, read by the agent, the window's IPC, dreaming and mods alike.

import type { AppConfig } from '../../shared/types';
import { compactThreshold } from '../sessions';
import { priceStep } from './cost';
import { knownWindow } from './local-window';
import { contextSize } from './ollama';
import { ollamaOf, resolveProvider } from './providers';

/** The context window the configured model has, in tokens: as set, or less when a local server said it has less. */
export function contextLimit(cfg: AppConfig): number {
  const r = resolveProvider(cfg);
  const set = r.type === 'ollama' ? contextSize(ollamaOf(cfg).numCtx) : Math.max(4096, Number(r.contextWindow) || 128000);
  return Math.min(set, Math.max(2048, knownWindow(r)?.tokens ?? set));
}

/** How much of a price step a session may reach: the next request adds an answer and what its tools print */
const STEP_SHARE = 0.9;

export interface CompactPoint {
  limit: number;
  /** A session is shortened on its own once it takes this many tokens … */
  at: number;
  /** … to what suits a window of this size: the model's, or its price step */
  room: number;
  /** Set when the step comes first: a request over this many tokens costs more, all of it */
  step?: number;
}

/** The point the window sets (config.compactThreshold). */
export function windowPoint(cfg: AppConfig): CompactPoint {
  const limit = contextLimit(cfg);
  return { limit, at: limit * compactThreshold(cfg), room: limit };
}

/** Where a session on this model is shortened: before its window is full, or before each request costs more. */
export function compactPoint(cfg: AppConfig): CompactPoint {
  const p = windowPoint(cfg);
  const step = cfg.compactBeforePriceStep === false ? undefined : priceStep(cfg);
  return step && step * STEP_SHARE < p.at ? { limit: p.limit, at: step * STEP_SHARE, room: step, step } : p;
}

/**
 * Whether the optional tool families (scheduled tasks, sub-sessions, mod authoring) are left out altogether: only when
 * the user chose the essential tools. They used to be left out under a 32k window too, since every definition went
 * with every request; now each is a tool group a session loads only when it needs it, so a small window pays for one
 * only once it is used.
 */
export function essentialToolsOnly(cfg: AppConfig): boolean {
  return cfg.toolSet === 'essential';
}

/**
 * Whether every tool group (tools/groups.ts) is offered from a session's first request, as before groups were loaded
 * when needed: only when the user chose all tools. Otherwise a session gets a group once it needs it.
 */
export function allGroupsUpFront(cfg: AppConfig): boolean {
  return cfg.toolSet === 'all';
}
