import { setTimeout as delay } from 'node:timers/promises';

import { CONTROL_CAPACITY } from '@gyblos/core/constants';
import { CONTROL_CODES } from '@gyblos/protocol/constants';
import { ControlError, controlFail } from '@gyblos/protocol/control-validation';
import type {
  BuyerConnection as Connection,
  BuyerEndpoint as Endpoint,
  PeerAddress,
} from '@gyblos/protocol/peer';
import { idleTimeout } from '@gyblos/runtime/idle-timeout';

import { HTTP_OVER_IROH } from './constants';
import { controlRefusal } from './control-refusal';

interface ControlLink {
  users: Set<object>;
  httpsOrigin?: string;
  irohAvailable?: boolean;
  connection: Connection | undefined;
  retired: ReturnType<typeof latch>;
  running: Promise<void>;
  tokens: number;
  refilledAt: number;
}
const LINKS = new WeakMap<Endpoint, Map<string, ControlLink>>();
const RATE_PER_MS =
  CONTROL_CAPACITY.peerRate / CONTROL_CAPACITY.millisecondsPerSecond;
const BURST = CONTROL_CAPACITY.peerBurst - 1;

function linkTo(endpoint: Endpoint, nodeId: string): ControlLink {
  const sellers = LINKS.get(endpoint) ?? new Map<string, ControlLink>();
  LINKS.set(endpoint, sellers);
  const link = sellers.get(nodeId) ?? {
    users: new Set(),
    connection: undefined,
    retired: latch(),
    running: Promise.resolve(),
    tokens: BURST,
    refilledAt: performance.now(),
  };
  sellers.set(nodeId, link);
  return link;
}

export function joinControlLink(
  endpoint: Endpoint,
  nodeId: string,
  { httpsOrigin, irohAvailable }: PeerAddress,
) {
  const link = linkTo(endpoint, nodeId);
  const user = {};
  const dials = new Set<Promise<unknown>>();
  const others = () => link.users.size > Number(link.users.has(user));
  return {
    async run<T>(
      dial: () => Promise<Connection>,
      ask: (connection: Connection) => Promise<T>,
      milliseconds: number,
      signal: AbortSignal,
    ): Promise<T> {
      link.users.add(user);
      const leave = await turn(link, signal);
      let timer: ReturnType<typeof idleTimeout> | undefined;
      try {
        await paced(link, signal);
        if (
          link.httpsOrigin !== httpsOrigin ||
          link.irohAvailable !== irohAvailable
        ) {
          retire(link);
          link.httpsOrigin = httpsOrigin;
          link.irohAvailable = irohAvailable;
        }
        timer = idleTimeout(() => retire(link), milliseconds);
        const held = link.connection;
        const connection = await connected(link, dial, dials);
        if (signal.aborted) return controlFail(CONTROL_CODES.CANCELLED);
        return await ask(connection).catch((error: unknown) => {
          const refusal =
            connection !== held && !(error instanceof ControlError)
              ? controlRefusal(connection.closeReason(), endpoint, nodeId)
              : undefined;
          retire(link);
          throw refusal ?? error;
        });
      } finally {
        timer?.close();
        leave();
      }
    },
    cancel() {
      if (!others()) retire(link);
    },
    leave() {
      link.users.delete(user);
      if (!others()) retire(link);
    },
    async settled() {
      if (!others()) await link.running;
      await Promise.allSettled(dials);
    },
  };
}

function retire(link: ControlLink) {
  link.retired.release();
  link.retired = latch();
  link.connection?.close(HTTP_OVER_IROH.streamCloseCode, []);
  link.connection = undefined;
}

async function connected(
  link: ControlLink,
  dial: () => Promise<Connection>,
  dials: Set<Promise<unknown>>,
) {
  if (link.connection?.closeReason() === null) return link.connection;
  const { retired } = link;
  const dialing = dial().then((connection) => {
    if (link.retired === retired) return (link.connection = connection);
    connection.close(HTTP_OVER_IROH.streamCloseCode, []);
    return controlFail(CONTROL_CODES.CANCELLED);
  });
  dials.add(dialing);
  const forget = () => dials.delete(dialing);
  void dialing.then(forget, forget);
  return Promise.race([
    dialing,
    retired.held.then(() => controlFail(CONTROL_CODES.CANCELLED)),
  ]);
}

function latch() {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

async function turn(link: ControlLink, signal: AbortSignal) {
  const { held, release: leave } = latch();
  const before = link.running;
  link.running = before.then(() => held);
  const { held: aborted, release: stop } = latch();
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  await Promise.race([before, aborted]);
  signal.removeEventListener('abort', stop);
  if (!signal.aborted) return leave;
  leave();
  return controlFail(CONTROL_CODES.CANCELLED);
}

async function paced(link: ControlLink, signal: AbortSignal) {
  const now = performance.now();
  link.tokens = Math.min(
    BURST,
    link.tokens + (now - link.refilledAt) * RATE_PER_MS,
  );
  link.refilledAt = now;
  link.tokens--;
  if (link.tokens >= 0) return;
  try {
    await delay(-link.tokens / RATE_PER_MS, undefined, { signal });
  } catch {
    link.tokens++;
    return controlFail(CONTROL_CODES.CANCELLED);
  }
}
