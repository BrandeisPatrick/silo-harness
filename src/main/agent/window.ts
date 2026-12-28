// Before a model call to a server on this machine or network: the window the model really has (providers/local-window.ts),
// and one line in the conversation when the prompt and the tools leave too little of it for the work.

import type { AppConfig } from '../../shared/types';
import { compactPoint, learnWindow, resolveProvider, servesLocally } from '../providers';
import { formatTokens } from '../sessions';

/** Below this many tokens for the conversation, a file or two and the session is shortened again and again */
const ROOM_FOR_WORK = 8000;
/** Model and window already told, so a new session does not say it again */
const said = new Set<string>();

/** Learns the window, and returns what to tell the user when it is too small (once for each model and window). `base`: what the prompt and the tools take. */
export async function smallWindow(cfg: AppConfig, base: () => number, signal: AbortSignal): Promise<string | null> {
  if (!servesLocally(cfg)) return null;
  const own = await learnWindow(cfg, signal);
  const { limit, at } = compactPoint(cfg);
  const { type, model } = resolveProvider(cfg);
  const key = `${model}|${limit}`;
  if (at >= 64_000 || said.has(key)) return null;
  const taken = base();
  if (at - taken >= ROOM_FOR_WORK) return null;
  said.add(key);
  const more = own?.max && own.max > limit ? ` It can take up to ${formatTokens(own.max)}.` : '';
  const how = type === 'ollama' ? (more || !own?.max ? 'Raise the context window in Settings → Models.' : 'Pick a model with a longer one.') : type === 'lmstudio' ? 'Load the model with a longer context in LM Studio.' : 'Start the server with a longer context.';
  return `This model's window is ${formatTokens(limit)} tokens, and the prompt and tools take ${formatTokens(taken)} of it, so long files and answers will not fit. ${how}${more}`;
}
