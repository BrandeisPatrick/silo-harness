// The wire the Agent Client Protocol uses: JSON-RPC 2.0, one message per line, both ways. Either side may ask; an
// answer finds its question by id. Nothing here knows what the messages mean.

/** Codes the protocol names (agentclientprotocol.com/protocol/v1/error) */
export const PARSE = -32700;
export const INVALID_REQUEST = -32600;
export const NO_METHOD = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL = -32603;
export const SIGN_IN = -32000;
export const NOT_FOUND = -32002;

export type Params = Record<string, unknown>;

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export interface Handlers {
  request(method: string, params: Params): unknown;
  notify(method: string, params: Params): void;
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

export class Connection {
  private rest = '';
  private next = 0;
  private closed = false;
  private readonly waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  constructor(
    private readonly write: (line: string) => void,
    private readonly handlers: Handlers,
  ) {}

  /** What came in, in pieces of any size */
  data(chunk: string): void {
    const lines = (this.rest + chunk).split('\n');
    this.rest = lines.pop()!;
    for (const line of lines) if (line.trim()) this.line(line);
  }

  request(method: string, params: Params): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('The editor is gone.'));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.send({ id, method, params });
    });
  }

  notify(method: string, params: Params): void {
    this.send({ method, params });
  }

  /** The other side is gone: nobody will answer */
  close(): void {
    this.closed = true;
    for (const w of this.waiting.values()) w.reject(new Error('The editor is gone.'));
    this.waiting.clear();
  }

  private send(message: Params): void {
    if (!this.closed) this.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }

  private fail(id: unknown, err: unknown): void {
    const e = err instanceof RpcError ? err : new RpcError(INTERNAL, err instanceof Error ? err.message : String(err));
    this.send({ id: id ?? null, error: { code: e.code, message: e.message, ...(e.data === undefined ? {} : { data: e.data }) } });
  }

  private line(text: string): void {
    let m: unknown;
    try {
      m = JSON.parse(text);
    } catch {
      return this.fail(null, new RpcError(PARSE, 'That is not JSON.'));
    }
    if (!isRecord(m)) return this.fail(null, new RpcError(INVALID_REQUEST, 'That is not a request.'));
    const params = isRecord(m.params) ? m.params : {};
    if (typeof m.method === 'string') {
      if (m.id === undefined) this.handlers.notify(m.method, params);
      else void this.answer(m.id, m.method, params);
      return;
    }
    const w = typeof m.id === 'number' ? this.waiting.get(m.id) : undefined;
    if (!w) return;
    this.waiting.delete(m.id as number);
    if (isRecord(m.error)) w.reject(new RpcError(Number(m.error.code) || INTERNAL, String(m.error.message ?? 'The editor refused.')));
    else w.resolve(m.result);
  }

  private async answer(id: unknown, method: string, params: Params): Promise<void> {
    try {
      const result = await this.handlers.request(method, params);
      this.send({ id, result: result ?? {} });
    } catch (err) {
      this.fail(id, err);
    }
  }
}
