// Model calls on a ChatGPT plan (provider type chatgpt). They go only to OpenAI's Responses API, streamed and with
// nothing stored there, while the rest of the app speaks chat completions. So the OpenAI client of this provider gets
// a fetch of its own: a chat request goes out as a Responses request, and its events come back as chat chunks. The
// agent's turns, titles, summaries, the checks and mods' calls all work through it unchanged.
//
// What OpenAI asks of a plan's requests (developers.openai.com/siwc/token-sharing-open-source/preview-limitations):
// store false, stream true, no system messages (instructions, then developer messages), functions grouped in a
// namespace, and no max_output_tokens, temperature or user.

import crypto from 'node:crypto';
import { mustAllow } from './allowed';
import type { ToolSpec } from './ollama';
import type { Msg } from '../sessions';
import { isRecord, netFetch } from '../platform';
import { CHATGPT_API, CHATGPT_USAGE_URL, ChatGptSignInNeeded, type ChatGptModel, type ChatGptToken, chatGptToken, keepChatGptModels } from './chatgpt';

/** The group the app's functions are sent in */
const NAMESPACE = 'silo';
/** Fields a model may turn down; the request goes again without the one it named, and later ones without it too */
const OPTIONAL = ['prompt_cache_key', 'reasoning.summary', 'include'] as const;

type Item = Record<string, unknown>;
type Chat = { model: string; messages: Msg[]; tools?: ToolSpec[]; stream?: boolean; prompt_cache_key?: string; reasoning_effort?: string };

// ---------- The model's reasoning, kept between the calls of a turn ----------

/**
 * Nothing is stored at OpenAI, so the reasoning before a tool call goes back with the call's result, encrypted as it
 * came: without it the model starts its thinking over after each result. Kept in memory by the call's id; it means
 * something only to the model and the account it came from.
 */
const reasoning = new Map<string, { owner: string; items: Item[] }>();
const KEPT_CALLS = 2000;

function keepReasoning(callId: string, owner: string, items: Item[]): void {
  reasoning.set(callId, { owner, items });
  if (reasoning.size > KEPT_CALLS) reasoning.delete(reasoning.keys().next().value as string);
}

// ---------- The request ----------

const textOf = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (isRecord(p) && typeof p.text === 'string' ? p.text : '')).join('') : '');

/** A message's content as input parts: text and pictures. */
function parts(c: unknown): string | Item[] {
  if (!Array.isArray(c)) return textOf(c);
  return c.flatMap((p): Item[] => {
    if (isRecord(p) && isRecord(p.image_url)) return [{ type: 'input_image', image_url: p.image_url.url, detail: p.image_url.detail ?? 'auto' }];
    return isRecord(p) && typeof p.text === 'string' ? [{ type: 'input_text', text: p.text }] : [];
  });
}

/** A call's id as OpenAI takes it, at most 64 characters: one another service made earlier in the session can be longer. */
const callId = (id: string): string => (id.length > 64 ? `call_${crypto.createHash('sha256').update(id).digest('hex').slice(0, 40)}` : id);

/** A chat request as a Responses request. `owner`: whose reasoning may go with it. */
export function responsesRequest(chat: Chat, owner: string, without: ReadonlySet<string> = new Set()): Item {
  const input: Item[] = [];
  const instructions: string[] = [];
  for (const m of chat.messages) {
    if (m.role === 'system' || m.role === 'developer') {
      if (input.length) input.push({ role: 'developer', content: textOf(m.content) });
      else instructions.push(textOf(m.content));
    } else if (m.role === 'user') input.push({ role: 'user', content: parts(m.content) });
    else if (m.role === 'tool') input.push({ type: 'function_call_output', call_id: callId(m.tool_call_id), output: parts(m.content) });
    else if (m.role === 'assistant') {
      const calls = (m.tool_calls ?? []).filter((c) => c.type === 'function');
      if (!without.has('include')) for (const c of calls) {
        const kept = reasoning.get(c.id);
        if (kept?.owner === owner) input.push(...kept.items);
      }
      const text = textOf(m.content);
      if (text) input.push({ role: 'assistant', content: text });
      for (const c of calls) input.push({ type: 'function_call', call_id: callId(c.id), namespace: NAMESPACE, name: c.function.name, arguments: c.function.arguments || '{}' });
    }
  }
  const tools = (chat.tools ?? []).flatMap((t) => (t.type === 'function' ? [t.function] : [])).map((f) => ({ type: 'function', name: f.name, description: f.description ?? '', parameters: f.parameters ?? { type: 'object', properties: {} }, strict: false }));
  const thinking = { ...(chat.reasoning_effort ? { effort: chat.reasoning_effort } : {}), ...(without.has('reasoning.summary') ? {} : { summary: 'auto' }) };
  return {
    model: chat.model,
    ...(instructions.length ? { instructions: instructions.join('\n\n') } : {}),
    input,
    ...(tools.length ? { tools: [{ type: 'namespace', name: NAMESPACE, description: 'What you can do on this computer.', tools }] } : {}),
    ...(Object.keys(thinking).length ? { reasoning: thinking } : {}),
    ...(without.has('include') ? {} : { include: ['reasoning.encrypted_content'] }),
    ...(chat.prompt_cache_key && !without.has('prompt_cache_key') ? { prompt_cache_key: chat.prompt_cache_key } : {}),
    store: false,
    stream: true,
  };
}

// ---------- The answer ----------

interface Failure {
  message: string;
  code: string;
  type: string;
  param?: string;
}

/** The code of the app's own refusal: the user has to sign in first, as the message says */
const SIGN_IN = 'chatgpt_sign_in';
/** Codes for a fault that passes, as the retry loop knows it by type (retry.ts) */
const PASSING = /^(server_error|rate_limit_exceeded|subscription_sharing_(usage|user)_unavailable)$/;

/** An error object, or the {"detail": …} the service sends before a request starts, in chat completions' shape. */
function failureOf(v: unknown, status?: number): Failure {
  const e = isRecord(v) && isRecord(v.error) ? v.error : isRecord(v) ? v : {};
  const code = typeof e.code === 'string' ? e.code : '';
  const said = [e.message, isRecord(v) ? v.detail : undefined].find((m) => typeof m === 'string' && m) as string | undefined;
  const message = said ?? (code || (status ? `HTTP ${status}` : 'the model stopped with an error'));
  return {
    message: typeof e.param === 'string' && !message.includes(e.param) ? `${message} (${e.param})` : message,
    code,
    type: PASSING.test(code) ? 'server_error' : typeof e.type === 'string' && e.type !== 'error' ? e.type : 'invalid_request_error',
    ...(typeof e.param === 'string' ? { param: e.param } : {}),
  };
}

type Chunk = { choices: { index: 0; delta: Item; finish_reason: string | null }[]; usage?: Item } | { error: Failure };

/** Turns the events of one response into chat chunks. */
export class ResponseReader {
  /** The response ended, well or not: nothing after counts */
  ended = false;
  /** Call index by the event's output index */
  private calls = new Map<number, { index: number; id: string; args: number }>();
  private pending: Item[] = [];
  private wroteText = false;
  private refused = false;

  constructor(private readonly owner: string) {}

  read(ev: Item): Chunk {
    const at = Number(ev.output_index ?? 0);
    const item = isRecord(ev.item) ? ev.item : {};
    switch (ev.type) {
      case 'response.output_item.added':
        if (item.type === 'function_call') {
          const call = { index: this.calls.size, id: String(item.call_id ?? ''), args: 0 };
          this.calls.set(at, call);
          return this.call(call.index, { id: call.id, type: 'function', function: { name: String(item.name ?? ''), arguments: '' } });
        }
        // A second message in one reply (a word before the work, then the answer) is a paragraph of its own
        return item.type === 'message' && this.wroteText ? this.delta({ content: '\n\n' }) : this.delta({});
      case 'response.function_call_arguments.delta': {
        const call = this.calls.get(at);
        const text = String(ev.delta ?? '');
        if (!call) return this.delta({});
        call.args += text.length;
        return this.call(call.index, { function: { arguments: text } });
      }
      case 'response.output_item.done':
        return this.itemDone(at, item);
      case 'response.output_text.delta':
        return this.text(ev.delta);
      case 'response.refusal.delta':
        this.refused = true;
        return this.text(ev.delta);
      case 'response.reasoning_summary_part.added':
        return this.delta(Number(ev.summary_index) > 0 ? { reasoning_content: '\n\n' } : {});
      case 'response.reasoning_summary_text.delta':
        return this.delta({ reasoning_content: String(ev.delta ?? '') });
      case 'response.completed':
      case 'response.incomplete':
        return this.end(isRecord(ev.response) ? ev.response : {});
      case 'response.failed':
        this.ended = true;
        return { error: failureOf(ev.response) };
      case 'error':
        this.ended = true;
        return { error: failureOf(ev) };
      default:
        // Still an event: it tells the agent that the connection lives
        return this.delta({});
    }
  }

  private itemDone(at: number, item: Item): Chunk {
    if (item.type === 'reasoning' && typeof item.encrypted_content === 'string') this.pending.push({ type: 'reasoning', id: item.id, summary: item.summary ?? [], encrypted_content: item.encrypted_content });
    const call = item.type === 'function_call' ? this.calls.get(at) : undefined;
    if (!call) return this.delta({});
    // (the calls of one reply share what came before the first of them)
    if (this.pending.length) keepReasoning(call.id, this.owner, this.pending.splice(0));
    // Arguments that came whole instead of piece by piece
    return call.args ? this.delta({}) : this.call(call.index, { function: { arguments: String(item.arguments ?? '') } });
  }

  private end(r: Item): Chunk {
    this.ended = true;
    const why = isRecord(r.incomplete_details) ? r.incomplete_details.reason : undefined;
    const finish = this.refused || why === 'content_filter' ? 'content_filter' : r.status === 'incomplete' || why ? 'length' : this.calls.size ? 'tool_calls' : 'stop';
    const u = isRecord(r.usage) ? r.usage : null;
    const usage = u ? { prompt_tokens: u.input_tokens, completion_tokens: u.output_tokens, total_tokens: u.total_tokens, prompt_tokens_details: u.input_tokens_details ?? null } : undefined;
    return { choices: [{ index: 0, delta: {}, finish_reason: finish }], ...(usage ? { usage } : {}) };
  }

  private delta(delta: Item): Chunk {
    return { choices: [{ index: 0, delta, finish_reason: null }] };
  }
  private call(index: number, call: Item): Chunk {
    return this.delta({ tool_calls: [{ index, ...call }] });
  }
  private text(v: unknown): Chunk {
    this.wroteText = true;
    return this.delta({ content: String(v ?? '') });
  }
}

/** The events of a stream, as they come. A stream that stops before the response ended is a dropped connection. */
async function* chunksOf(body: ReadableStream<Uint8Array>, owner: string): AsyncGenerator<Chunk> {
  const reader = new ResponseReader(owner);
  const decoder = new TextDecoder();
  let rest = '';
  for await (const bytes of body) {
    rest += decoder.decode(bytes, { stream: true });
    const events = rest.split(/\r?\n\r?\n/);
    rest = events.pop() ?? '';
    for (const event of events) {
      const data = event
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('\n');
      if (!data || data === '[DONE]') continue;
      yield reader.read(JSON.parse(data) as Item);
      if (reader.ended) return;
    }
  }
  throw new Error('terminated');
}

const base = (model: string) => ({ id: 'chatgpt', created: 0, model });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function streamed(chunks: AsyncGenerator<Chunk>, model: string): Response {
  const bytes = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(out) {
      const { value, done } = await chunks.next();
      if (!done) return out.enqueue(bytes.encode(`data: ${JSON.stringify({ ...base(model), object: 'chat.completion.chunk', ...value })}\n\n`));
      out.enqueue(bytes.encode('data: [DONE]\n\n'));
      out.close();
    },
    cancel: () => void chunks.return(undefined),
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** The whole answer of a request that did not ask for a stream. */
async function whole(chunks: AsyncGenerator<Chunk>, model: string): Promise<Response> {
  let content = '';
  let finish: string | null = null;
  let usage: Item | undefined;
  const calls: { id: string; type: 'function'; function: { name: string; arguments: string } }[] = [];
  for await (const c of chunks) {
    if ('error' in c) return json({ error: c.error }, PASSING.test(c.error.code) ? 503 : /usage_limit/.test(c.error.code) ? 429 : 400);
    const { delta, finish_reason } = c.choices[0];
    if (typeof delta.content === 'string') content += delta.content;
    for (const t of (delta.tool_calls ?? []) as { index: number; id?: string; function: { name?: string; arguments: string } }[]) {
      const call = (calls[t.index] ??= { id: t.id ?? '', type: 'function', function: { name: t.function.name ?? '', arguments: '' } });
      call.function.arguments += t.function.arguments;
    }
    finish = finish_reason ?? finish;
    usage = c.usage ?? usage;
  }
  return json({ ...base(model), object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content, ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: finish }], ...(usage ? { usage } : {}) });
}

// ---------- The client's fetch ----------

/** The token, or the end of the wait when the request is given up: the renewal itself goes on. */
function tokenFor(signal: AbortSignal | null | undefined, refused?: string): Promise<ChatGptToken> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new DOMException('This operation was aborted', 'AbortError'));
    if (signal?.aborted) return stop();
    signal?.addEventListener('abort', stop, { once: true });
    void chatGptToken(refused).then(resolve, reject);
  });
}

/** Sends one request with the account's token; a token that was turned down is renewed and the request sent once more. */
async function sendWithToken(path: string, signal: AbortSignal | null | undefined, init: (t: ChatGptToken) => RequestInit): Promise<{ res: Response; owner: ChatGptToken }> {
  mustAllow(CHATGPT_API);
  let owner = await tokenFor(signal);
  const go = () => netFetch(`${CHATGPT_API}${path}`, { ...init(owner), signal, headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'application/json' }, redirect: 'error' });
  let res = await go();
  if (res.status === 401) {
    void res.body?.cancel();
    owner = await tokenFor(signal, owner.token);
    res = await go();
  }
  return { res, owner };
}

/** What `OPTIONAL` fields each model turned down, for the life of the process */
const refusedFields = new Map<string, Set<string>>();

/** The fetch of the OpenAI client for a ChatGPT plan: it takes chat completions and answers in them. */
export const responsesFetch: typeof fetch = async (input, init) => {
  const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
  if (!path.endsWith('/chat/completions')) throw new Error('A ChatGPT plan answers model calls only.');
  const chat = JSON.parse(String(init?.body)) as Chat;
  const without = refusedFields.get(chat.model) ?? new Set<string>();
  for (;;) {
    const who = (t: ChatGptToken) => `${t.clientId}|${chat.model}`;
    const sent = await sendWithToken('/responses', init?.signal, (t) => ({ method: 'POST', body: JSON.stringify(responsesRequest(chat, who(t), without)) })).catch((err) => {
      // An answer, not a thrown error, which the client would take for a lost connection and the agent would try again
      if (err instanceof ChatGptSignInNeeded) return json({ error: { message: err.message, code: SIGN_IN, type: 'authentication_error' } }, 401);
      throw err;
    });
    if (sent instanceof Response) return sent;
    const { res, owner } = sent;
    if (res.ok && res.body) {
      const chunks = chunksOf(res.body, who(owner));
      return chat.stream ? streamed(chunks, chat.model) : whole(chunks, chat.model);
    }
    const error = failureOf(await res.json().catch(() => null), res.status);
    // Reasoning this account's models cannot read any more: once more without it
    if (error.code === 'invalid_encrypted_content' && reasoning.size) {
      reasoning.clear();
      continue;
    }
    const field = res.status === 400 && OPTIONAL.find((f) => error.param?.startsWith(f) && !without.has(f));
    if (field) {
      refusedFields.set(chat.model, without.add(field));
      continue;
    }
    const headers = new Headers({ 'content-type': 'application/json' });
    for (const h of ['x-request-id', 'retry-after']) if (res.headers.get(h)) headers.set(h, res.headers.get(h)!);
    return new Response(JSON.stringify({ error }), { status: res.status, headers });
  }
};

/** The models the account's plan has, in OpenAI's order; kept with the account, whose context windows the app reads. */
export async function listChatGptModels(signal: AbortSignal): Promise<ChatGptModel[]> {
  const { res } = await sendWithToken('/models', signal, () => ({}));
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(failureOf(body, res.status).message), { status: res.status, code: failureOf(body).code });
  const models = (isRecord(body) && Array.isArray(body.models) ? body.models : [])
    .filter((m): m is Item => isRecord(m) && m.visibility === 'list' && typeof m.slug === 'string')
    .map((m) => ({ id: String(m.slug), name: typeof m.display_name === 'string' && m.display_name ? m.display_name : String(m.slug), ...(Number(m.context_window) > 0 ? { contextWindow: Number(m.context_window) } : {}) }));
  keepChatGptModels(models);
  return models;
}

// ---------- Its errors in words ----------

const WORDS: [RegExp, string][] = [
  [/^subscription_sharing_usage_limit_exceeded$/, `You have reached a ChatGPT usage limit: your plan's, or the one set for Silo. See ${CHATGPT_USAGE_URL}`],
  [/^subscription_sharing_user_not_eligible$/, 'ChatGPT does not let this account or workspace use its plan here. Choose another account or provider in Settings → Models.'],
  [/^subscription_sharing_(usage|user)_unavailable$/, 'OpenAI could not check your ChatGPT plan just now. Try again in a moment.'],
  [/^(subscription_sharing_invalid_user|chatpass_v2_)/, 'OpenAI did not accept the ChatGPT sign-in for this. Sign out and in again in Settings → Models.'],
];

/** What a failed call on a ChatGPT plan says, when its code has words of its own. */
export function chatGptWords(err: unknown): string | undefined {
  const e = err as { code?: unknown; error?: { code?: unknown; message?: unknown } };
  const code = String(e?.code ?? e?.error?.code ?? '');
  if (code === SIGN_IN) return String(e.error?.message ?? 'Sign in with ChatGPT in Settings → Models.');
  return WORDS.find(([re]) => re.test(code))?.[1];
}
