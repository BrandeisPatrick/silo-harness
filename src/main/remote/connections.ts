// The connections to the phone page: how many there may be, and how long one may take to say what it wants. Anyone on the
// network can open one, and each holds a file of the app's. Node's own limits (headersTimeout, requestTimeout) work only for
// a server that listens itself; over HTTPS none does (server.ts sort), so the limits are here, on the socket, for both.

import type http from 'node:http';
import type net from 'node:net';

export interface Limits {
  /** Connections at a time, in all and from one address */
  all: number;
  each: number;
  /** For a whole request, the first one or the next */
  requestMs: number;
}

/** A browser opens six at a time, and one more for the live events */
export const LIMITS: Limits = { all: 128, each: 32, requestMs: 30_000 };

interface Connection {
  socket: net.Socket;
  /** It gave the token once: not the first to go when there are too many */
  known: boolean;
  /** Ends it, unless a whole request comes first */
  late: NodeJS.Timeout | null;
  /** Answers on their way */
  answering: number;
}

export class Connections {
  /** By the address and port they come from: a request over TLS has a socket of its own, but the same of these. The oldest first */
  private readonly open = new Map<string, Connection>();

  constructor(private readonly limits: Limits = LIMITS) {}

  /** A connection that was accepted. One too many is closed */
  add(socket: net.Socket): void {
    const { all, each } = this.limits;
    const from = socket.remoteAddress;
    // (this Mac's own may be a tunnel or a proxy, with many behind it)
    const same = from?.startsWith('127.') ? 0 : [...this.open.values()].filter((c) => c.socket.remoteAddress === from).length;
    const full = this.open.size >= all;
    const stranger = full ? [...this.open].find(([, c]) => !c.known) : undefined;
    if (!from || same >= each || (full && !stranger)) return void socket.destroy();
    if (stranger) {
      this.open.delete(stranger[0]);
      stranger[1].socket.destroy();
    }
    const key = keyOf(socket);
    const c: Connection = { socket, known: false, late: null, answering: 0 };
    this.open.set(key, c);
    this.expect(c);
    socket.once('close', () => {
      if (c.late) clearTimeout(c.late);
      if (this.open.get(key) === c) this.open.delete(key);
    });
  }

  /** A request on one of them: its head is here, its body may not be. While the answer lasts, as the live events' does, nothing ends it */
  request(req: http.IncomingMessage, res: http.ServerResponse): void {
    const c = this.open.get(keyOf(req.socket));
    if (!c) return;
    c.answering++;
    const whole = () => {
      if (c.late && c.answering) clearTimeout(c.late);
    };
    req.once('end', whole);
    // (one without a body is whole as soon as its head was read, though nobody asks for its end)
    setImmediate(() => req.complete && whole());
    res.once('close', () => {
      c.answering--;
      if (!c.answering && !c.socket.destroyed) this.expect(c);
    });
  }

  /** The request had the token */
  know(req: http.IncomingMessage): void {
    const c = this.open.get(keyOf(req.socket));
    if (c) c.known = true;
  }

  private expect(c: Connection): void {
    if (c.late) clearTimeout(c.late);
    c.late = setTimeout(() => c.socket.destroy(), this.limits.requestMs);
    c.late.unref();
  }

  /** Ends those that wait for a request, or all */
  close(which: 'idle' | 'all'): void {
    for (const c of [...this.open.values()]) if (which === 'all' || !c.answering) c.socket.destroy();
  }
}

const keyOf = (s: net.Socket): string => `${s.remoteAddress}|${s.remotePort}`;
