import { setTimeout as sleep } from 'node:timers/promises';

import WebSocket from 'ws';

import { BUYER_API } from '@gyblos/protocol/buyer-api';

import {
  BUS,
  COMMANDS,
  DIAGNOSTICS as DIAG,
  ERRORS,
  LIMITS,
  PATHS,
  STATUS,
  TOKEN_PREFIX,
  WIRE,
} from '../constants';
import { RECEIPT_RECOVERY } from '../managed-constants';
import { fault } from '../native-log';
import {
  allowedRequest,
  bridgePolicy,
  dispatchFrame,
  frame,
  type Reply,
} from '../wire';
import type { buyer } from './buyer';

type Run = Awaited<ReturnType<typeof buyer>>['run'];
export interface Connector {
  account: string;
  token: string;
  origin: string;
  capacity?: number;
  nativeCapacity?: number;
}
interface Socket {
  readyState: number;
  bufferedAmount: number;
  terminate(): void;
  send(data: string): void;
}
function refuse(id: string, inference: boolean, send: (reply: Reply) => void) {
  if (inference) void dispatchFrame(id, unsent, send);
  else send({ id, type: WIRE.FAIL });
}
async function unsent() {
  return Response.json(
    { error: { [BUYER_API.NEVER_SENT_FIELD]: true } },
    { status: STATUS.DOWN },
  );
}
export function receiver(
  peer: Socket,
  run: Run,
  {
    account,
    capacity,
    nativeCapacity,
  }: Pick<Connector, 'account' | 'capacity' | 'nativeCapacity'>,
) {
  const policy = bridgePolicy(account, capacity, nativeCapacity);
  if (!policy) throw Error(ERRORS.CONFIG);
  const active = new Map<string, AbortController>();
  const lookups = new Set<string>();
  let catalog: string | undefined;
  function send(reply: Reply) {
    if (peer.readyState !== WebSocket.OPEN) return;
    if (peer.bufferedAmount > BUS.highWater) {
      peer.terminate();
      return;
    }
    peer.send(JSON.stringify(reply));
  }
  const receive = (raw: string) => {
    const item = frame(raw);
    if (!item) return;
    const { id } = item;
    if (item.type === WIRE.CANCEL) {
      active.get(id)?.abort();
      if (policy.seller && !lookups.has(id)) active.delete(id);
      return;
    }
    if (
      item.type !== WIRE.REQUEST ||
      !allowedRequest(policy, item) ||
      active.has(id)
    )
      return refuse(id, false, send);
    const listing = policy.shared && item.command === COMMANDS.MODELS;
    const lookup = item.command === COMMANDS.RECEIPT;
    const calls = active.size - lookups.size - Number(catalog !== undefined);
    const [used, limit] = lookup
      ? [lookups.size, RECEIPT_RECOVERY.lookups]
      : [calls, policy.limit];
    if (listing ? catalog !== undefined : used >= limit)
      return refuse(id, !!policy.seller && !lookup, send);
    const abort = new AbortController();
    const signal = AbortSignal.any([
      abort.signal,
      AbortSignal.timeout(LIMITS.cliTimeout),
    ]);
    active.set(id, abort);
    if (listing) catalog = id;
    if (lookup) lookups.add(id);
    void dispatchFrame(
      id,
      async () => {
        try {
          return await run(item.command, item.body, signal, item.maskScope);
        } catch {
          if (!signal.aborted) fault(DIAG.phase.REQUEST);
          return Response.json({}, { status: STATUS.DOWN });
        }
      },
      send,
      policy.merchant && item.command === COMMANDS.CHAT,
    )
      .catch(() => fault(DIAG.phase.LINK))
      .finally(() => {
        active.delete(id);
        lookups.delete(id);
        if (catalog === id) catalog = undefined;
      });
  };
  return {
    receive,
    cancel: () => {
      for (const controller of active.values()) controller.abort();
    },
  };
}
function join(settings: Connector, run: Run, signal: AbortSignal) {
  const url = new URL(PATHS.bridge, settings.origin);
  const policy = bridgePolicy(
    settings.account,
    settings.capacity,
    settings.nativeCapacity,
  );
  if (url.origin !== settings.origin || url.protocol !== 'https:' || !policy)
    throw Error(ERRORS.CONFIG);
  url.protocol = 'wss:';
  const peer = new WebSocket(url, {
    headers: {
      authorization: TOKEN_PREFIX + settings.token,
      [BUS.ACCOUNT]: settings.account,
      ...(!policy.merchant && { [BUS.MASK_SCOPES]: BUS.maskVersion }),
      ...(policy.header !== null && {
        [BUS.CAPACITY]: policy.header,
      }),
    },
    perMessageDeflate: false,
    maxPayload: LIMITS.answer,
    handshakeTimeout: LIMITS.metadataTimeout,
    followRedirects: false,
  });
  return new Promise<void>((resolve) => {
    const pipe = receiver(peer, run, settings);
    const stop = () => peer.terminate();
    let healthy = true;
    const interval = setInterval(() => {
      if (!healthy) return stop();
      if (peer.readyState === WebSocket.OPEN) {
        healthy = false;
        peer.send(BUS.PING);
      }
    }, BUS.heartbeat);
    peer.on('message', (raw, binary) => {
      if (binary) return stop();
      const text = raw.toString();
      if (text === BUS.PONG) {
        healthy = true;
        return;
      }
      pipe.receive(text);
    });
    peer.on('error', () => fault(DIAG.phase.LINK));
    peer.once('close', () => {
      signal.removeEventListener('abort', stop);
      clearInterval(interval);
      pipe.cancel();
      resolve();
    });
    signal.addEventListener('abort', stop, { once: true });
  });
}
export async function link(settings: Connector, run: Run, signal: AbortSignal) {
  while (!signal.aborted) {
    await join(settings, run, signal);
    await sleep(BUS.reconnect, undefined, { signal }).catch(() => {});
  }
}
