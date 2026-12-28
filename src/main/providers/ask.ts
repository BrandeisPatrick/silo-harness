// One request for a piece of text outside a run's tool loop (a title, a merge report, a compaction summary): Ollama
// through its native /api/chat without thinking, Anthropic's own API through its Messages API with the least thinking the
// model accepts, any other provider through the OpenAI client. A passing fault gets another try (retry.ts). `onUsage`
// gets the call's tokens in the agent's terms, for the session's cost. Auto mode's check shares the Anthropic path.

import type Anthropic from '@anthropic-ai/sdk';
import type { AppConfig } from '../../shared/types';
import { nativeError, nativeUsage } from './anthropic';
import { contextSize, ollamaComplete, type Usage } from './ollama';
import { isOllama, makeClient, ollamaOf } from './providers';
import type { Msg } from '../sessions';
import { usageOf, type RawUsage } from './complete';
import { errorMessage } from './errors';
import { withRetries } from './retry';

/** How often one is tried: someone may be waiting for it, and what it writes can be done without */
const ASK_TRIES = 3;
/** Room for the thinking of a model that always thinks, before the text */
const THINKING_ROOM = 4000;
/** The shortest system prompt worth a cache mark (512 tokens on the Claude 5 models, about four characters each) */
export const CACHE_MIN_CHARS = 2048;

export interface AskOptions {
  maxTokens: number;
  signal: AbortSignal;
  onUsage?: (u: Usage) => void;
  tries?: number;
}

/**
 * What a request on Anthropic's own API sets to think the least its model can: off where it can be turned off, else
 * effort low, from the API's model notes. Nothing for a model of a family this does not know beyond its adaptive
 * thinking: an effort it may not take would fail every request. `always`: it thinks in any case, so it needs room.
 */
export interface LeastThinking {
  thinking?: Anthropic.ThinkingConfigParam;
  effort?: 'low';
  always?: true;
}

export function leastThinking(model: string): LeastThinking {
  const m = model.toLowerCase();
  // Claude 3 and 4 (up to 4.8): no thinking unless asked for
  if (/claude-(?:opus|sonnet|haiku)-[34](?:-|$)|claude-[34]-/.test(m)) return {};
  // Off: Haiku 5.5, Opus 5 and Sonnet 5 accept "disabled" at their default effort (high or below)
  if (/claude-haiku-5-5|claude-opus-5(?!-\d)|claude-sonnet-5(?!-\d)/.test(m)) return { thinking: { type: 'disabled' } };
  // Off on Sonnet 5.5 is "between_tools" (its default effort is high)
  if (/claude-sonnet-5-5/.test(m)) return { thinking: { type: 'between_tools' } };
  // Always thinks (Opus 5.5, Fable, Mythos): the lowest effort
  if (/claude-opus-5-5(?!\d)|claude-(?:fable|mythos)-5(?:-1)?(?!-?\d)/.test(m)) return { thinking: { type: 'adaptive' }, effort: 'low', always: true };
  return { thinking: { type: 'adaptive' }, always: true };
}

export type NativeMessage = { role: 'user' | 'assistant'; content: string | { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }[] };

/** The text of the system messages, as one */
export const systemText = (messages: Msg[]): string =>
  messages
    .filter((m) => m.role === 'system')
    .map((m) => String(m.content))
    .join('\n\n');

/**
 * One such request on Anthropic's own API. The instructions are the same each time, so they are marked for its prompt
 * cache when they are long enough to be cached. An error comes in the terms the retry loop and the messages read.
 */
export async function askNative(native: Anthropic, model: string, system: string, messages: NativeMessage[], o: { maxTokens: number; signal: AbortSignal; onUsage?: (u: Usage) => void }): Promise<string> {
  const { thinking, effort } = leastThinking(model);
  try {
    const res = await native.messages.create(
      {
        model,
        max_tokens: o.maxTokens,
        ...(system ? { system: [{ type: 'text' as const, text: system, ...(system.length >= CACHE_MIN_CHARS ? { cache_control: { type: 'ephemeral' as const } } : {}) }] } : {}),
        messages,
        ...(thinking ? { thinking } : {}),
        ...(effort ? { output_config: { effort } } : {}),
      },
      { signal: o.signal, maxRetries: 0 },
    );
    if (res.usage) o.onUsage?.(nativeUsage(res.usage));
    return res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  } catch (err) {
    throw nativeError(err);
  }
}

export async function askText(cfg: AppConfig, messages: Msg[], o: AskOptions): Promise<string> {
  return withRetries(() => askOnce(cfg, messages, o), o.signal, { onWait: (text) => console.warn('[ask]', text), onClear: () => {} }, o.tries ?? ASK_TRIES);
}

async function askOnce(cfg: AppConfig, messages: Msg[], o: AskOptions): Promise<string> {
  if (isOllama(cfg)) {
    const ol = ollamaOf(cfg);
    if (!ol.model) throw new Error('No Ollama model selected.');
    const call = (think: boolean | undefined) =>
      ollamaComplete({
        baseURL: ol.baseURL,
        model: ol.model,
        messages,
        think,
        // num_ctx as the agent's own requests, so Ollama does not reload the model for this call
        options: { num_ctx: contextSize(ol.numCtx), num_predict: o.maxTokens, temperature: 0.2 },
        signal: o.signal,
        onUsage: o.onUsage,
      });
    try {
      return await call(false);
    } catch (err) {
      // Models without a thinking switch reject the think field
      if (o.signal.aborted || !/think/i.test(errorMessage(err))) throw err;
      return await call(undefined);
    }
  }
  const { client, model, native } = makeClient(cfg);
  if (native) {
    const rest = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role as 'user' | 'assistant', content: String(m.content) }));
    return askNative(native, model, systemText(messages), rest, { ...o, maxTokens: o.maxTokens + (leastThinking(model).always ? THINKING_ROOM : 0) });
  }
  const res = await client.chat.completions.create({ model, messages, max_tokens: o.maxTokens, stream: false }, { signal: o.signal, maxRetries: 0 });
  if (res.usage) o.onUsage?.(usageOf(res.usage as RawUsage));
  return res.choices?.[0]?.message?.content ?? '';
}
