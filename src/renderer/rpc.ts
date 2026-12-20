// Typed helpers over window.oc's two generic bridges (see src/shared/rpc.ts for the contract).

import type { RpcEvents, RpcMethods } from '../shared/rpc';
import type { SiloHarnessApi } from '../shared/types';

const oc = (): SiloHarnessApi => (window as unknown as { oc: SiloHarnessApi }).oc;

/** Calls a main-process method registered with app.rpc.handle. */
export function rpc<K extends keyof RpcMethods>(method: K, ...args: Parameters<RpcMethods[K]>): Promise<Awaited<ReturnType<RpcMethods[K]>>> {
  return oc().rpc(method, ...args);
}

/** Follows a push channel the main process sends with app.push; returns the unsubscribe function. */
export function onPush<K extends keyof RpcEvents>(channel: K, cb: (payload: RpcEvents[K]) => void): () => void {
  return oc().onPush(channel, cb);
}
