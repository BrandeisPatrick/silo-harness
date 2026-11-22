// One request for a piece of text outside a run's tool loop (a title, a merge report, a compaction summary): Ollama
// through its native /api/chat without thinking, any other provider through the OpenAI client. `onUsage` gets the
// call's tokens in the agent's terms, for the session's cost.

import type { AppConfig } from '../../shared/types';
import { contextSize, ollamaComplete, type Usage } from '../ollama';
import { isOllama, makeClient, ollamaOf } from '../providers';
import type { Msg } from '../sessions';
import { usageOf, type RawUsage } from './complete';
import { errorMessage } from './errors';

export async function askText(cfg: AppConfig, messages: Msg[], o: { maxTokens: number; signal: AbortSignal; onUsage?: (u: Usage) => void }): Promise<string> {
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
  const { client, model } = makeClient(cfg);
  const res = await client.chat.completions.create({ model, messages, max_tokens: o.maxTokens, stream: false }, { signal: o.signal, maxRetries: 1 });
  if (res.usage) o.onUsage?.(usageOf(res.usage as RawUsage));
  return res.choices?.[0]?.message?.content ?? '';
}
