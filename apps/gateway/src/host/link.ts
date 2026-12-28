import { setTimeout as sleep } from 'node:timers/promises';

import WebSocket from 'ws';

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
}
interface Socket {
  readyState: number;
  bufferedAmount: number;
  terminate(): void;
  send(data: string): void;
}
export function receiver(
  peer: Socket,
  run: Run,
  { account, capacity }: Pick<Connector, 'account' | 'capacity'>,
) {
  const policy = bridgePolicy(account, capacity);
  if (!policy) throw Error(ERRORS.CONFIG);
  const active = new Map<string, AbortController>();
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
      return;
    }
    if (
      item.type !== WIRE.REQUEST ||
      !allowedRequest(policy, item) ||
      active.has(id) ||
      active.size >= policy.limit
    ) {
      send({ id, type: WIRE.FAIL });
      return;
    }
    const abort = new AbortController();
    const signal = AbortSignal.any([
      abort.signal,
      AbortSignal.timeout(LIMITS.cliTimeout),
    ]);
    active.set(id, abort);
    void dispatchFrame(
      id,
      async () => {
        try {
          return await run(item.command, item.body, signal);
        } catch {
          if (!signal.aborted) fault(DIAG.phase.REQUEST);
          return Response.json({}, { status: STATUS.DOWN });
        }
      },
      send,
      policy.merchant && item.command === COMMANDS.CHAT,
    )
      .catch(() => fault(DIAG.phase.LINK))
      .finally(() => active.delete(id));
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
  if (
    url.origin !== settings.origin ||
    url.protocol !== 'https:' ||
    !bridgePolicy(settings.account, settings.capacity)
  )
    throw Error(ERRORS.CONFIG);
  url.protocol = 'wss:';
  const peer = new WebSocket(url, {
    headers: {
      authorization: TOKEN_PREFIX + settings.token,
      [BUS.ACCOUNT]: settings.account,
      ...(settings.capacity !== undefined && {
        [BUS.CAPACITY]: String(settings.capacity),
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
