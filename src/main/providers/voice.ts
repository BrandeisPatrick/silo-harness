// Speech to text through a provider the user already has: OpenAI's POST /audio/transcriptions, which Groq, Together AI,
// OpenRouter, gateways and local servers have too. The recording goes to the one service chosen in Settings and nowhere else.

import type { AppConfig, ProviderType } from '../../shared/types';
import type { VoiceService } from '../../shared/voice';
import { clientFor, plainError, providerNames, resolveProvider, type ResolvedProvider, withModel } from './providers';

/** The usual model of each kind of service that writes speech down (the others have no such endpoint) */
const MODELS: Partial<Record<ProviderType, string>> = {
  openai: 'gpt-transcribe',
  groq: 'whisper-large-v3-turbo',
  together: 'openai/whisper-large-v3',
  openrouter: 'openai/gpt-transcribe',
  portkey: 'gpt-transcribe',
  // whisper.cpp takes any name; other local servers go by this one
  'openai-compatible': 'whisper-1',
};

/** The longest recording: a message, not a meeting. As WAV it stays well under the 25 MB these services take */
export const VOICE_SECONDS = 300;
const MAX_BYTES = 25 * 1024 * 1024;
const TIMEOUT_MS = 90_000;

function resolve(cfg: AppConfig, name: string, model?: string): ResolvedProvider | null {
  const usual = MODELS[resolveProvider(cfg, name).type];
  if (!usual) return null;
  return resolveProvider(withModel(cfg, name, model?.trim() || usual), name);
}

/** The providers that can write speech down and need nothing more (a key, an address) */
export function voiceServices(cfg: AppConfig): VoiceService[] {
  return providerNames(cfg).flatMap((name) => {
    const r = resolve(cfg, name);
    return r && !r.error ? [{ name, label: r.label, model: r.model }] : [];
  });
}

/** The service chosen for voice input, ready to use; throws in plain words when it is not */
export function voiceService(cfg: AppConfig): ResolvedProvider {
  const name = cfg.voice?.provider;
  if (!name) throw new Error('Voice input is off. Choose a service in Settings → General.');
  if (!providerNames(cfg).includes(name)) throw new Error(`There is no provider “${name}” any more. Choose another for voice input in Settings → General.`);
  const r = resolve(cfg, name, cfg.voice?.model);
  if (!r) throw new Error(`${resolveProvider(cfg, name).label} cannot write speech down. Choose another service for voice input in Settings → General.`);
  if (r.error) throw new Error(r.error);
  return r;
}

/** What was said in `wav`; '' for nothing. Throws in plain words */
export async function transcribe(cfg: AppConfig, wav: Uint8Array, signal?: AbortSignal): Promise<string> {
  const r = voiceService(cfg);
  const head = Buffer.from(wav.buffer, wav.byteOffset, Math.min(12, wav.byteLength)).toString('latin1');
  if (!/^RIFF[\s\S]{4}WAVE$/.test(head)) throw new Error('That is not a recording.');
  if (wav.byteLength > MAX_BYTES) throw new Error('The recording is too long.');
  const file = new File([new Uint8Array(wav)], 'speech.wav', { type: 'audio/wav' });
  try {
    const res = await clientFor(r).audio.transcriptions.create({ file, model: r.model, response_format: 'json' }, { signal, timeout: TIMEOUT_MS, maxRetries: 1 });
    // (a server that ignores response_format may answer with the text itself)
    return String(typeof res === 'string' ? res : (res?.text ?? '')).trim();
  } catch (err) {
    if (signal?.aborted) throw new Error('Stopped.');
    throw new Error(plainError(err, r));
  }
}
