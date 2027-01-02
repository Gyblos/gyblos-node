import { BATCH_CHANNEL, BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import type {
  PeerStream as BiStream,
  SellerConnection as Connection,
  SellerEndpoint,
} from '@gyblos/protocol/peer';
import {
  SESSION_STOP,
  type SessionStopTarget,
} from '@gyblos/protocol/session-stop';
import { SESSION_TOP_UP } from '@gyblos/protocol/session-top-up';

import { connectionFamily, isPaidAlpn } from './admission';
import type { BatchChannelService } from './batch-server';
import {
  BATCH_IO,
  CONNECTION_FAMILIES,
  HTTP_OVER_IROH,
  IROH_DEADLINES,
  SILENT_CONNECTIONS,
} from './constants';
import { withDeadline } from './deadline';
import { boundStreams } from './iroh-connection';
import { markUnsigned } from './quiet-places';

export const slotOf = (peer: string, alpn: string) =>
  `${connectionFamily(alpn)}:${peer}`;

interface HeldConnection {
  serving: number;
  running?: SessionStopTarget;
  stopped: boolean;
  release(): void;
}

const sameRequest = (
  running: SessionStopTarget | undefined,
  target: SessionStopTarget,
) =>
  running?.channelId === target.channelId &&
  running.requestId === target.requestId;

function watched(
  mine: HeldConnection,
  connection: Connection,
  service: BatchChannelService,
): BatchChannelService {
  return {
    ...service,
    async exchange(request, ...rest) {
      if (request.method !== BATCH_METHODS.EXECUTE) {
        const reply = await service.exchange(request, ...rest);
        if (request.method === BATCH_METHODS.APPROVE)
          markUnsigned(connection, false);
        return reply;
      }
      const { params } = request;
      mine.running = params;
      try {
        const reply = await service.exchange(request, ...rest);
        const [, , , blocks] = rest;
        if (!blocks) markUnsigned(connection, true);
        return reply;
      } finally {
        if (mine.running === params) mine.running = undefined;
      }
    },
  };
}

const replaceable = (current: HeldConnection | undefined) =>
  current?.serving === 0 || (current?.serving === 1 && current.stopped);

const mayWait = (slot: string, alpn: string, silent: readonly string[]) =>
  isPaidAlpn(alpn) &&
  connectionFamily(alpn) === CONNECTION_FAMILIES.DATA &&
  silent.length < SILENT_CONNECTIONS.total &&
  silent.filter((each) => each === slot).length < SILENT_CONNECTIONS.perBuyer;

function expected(
  peer: string,
  alpn: string,
  answering: boolean,
  service?: BatchChannelService,
) {
  if (alpn === SESSION_STOP.alpn) return answering;
  return alpn !== SESSION_TOP_UP.alpn || service?.channelOpen?.(peer) === true;
}

export function servePeerListeners(
  listeners: SellerEndpoint | readonly SellerEndpoint[],
  accept: (endpoint: SellerEndpoint) => Promise<void>,
  onClosing: () => void,
  onListenerEnd?: (endpoint: SellerEndpoint) => void,
) {
  const endpoints = 'acceptNext' in listeners ? [listeners] : listeners;
  let stopping: Promise<void> | undefined;
  const closing = new Map<SellerEndpoint, Promise<void>>();
  function closeOnce(endpoint: SellerEndpoint) {
    const pending = closing.get(endpoint);
    if (pending) return pending;
    const closed = Promise.resolve().then(() => endpoint.close());
    closing.set(endpoint, closed);
    return closed;
  }
  async function listen(endpoint: SellerEndpoint) {
    try {
      await accept(endpoint);
    } catch (error) {
      if (!onListenerEnd) throw error;
    }
    if (!stopping && onListenerEnd) {
      onListenerEnd(endpoint);
      await closeOnce(endpoint).catch(() => {});
    }
  }
  const running = Promise.all(endpoints.map(listen)).then(() => undefined);
  const stop = () => {
    if (!stopping) {
      onClosing();
      stopping = Promise.allSettled(endpoints.map(closeOnce)).then(
        (results) => {
          const failed = results.find((result) => result.status === 'rejected');
          if (failed) throw failed.reason;
        },
      );
    }
    return stopping;
  };
  void running.catch(() => {
    void stop().catch(() => {});
  });
  return {
    running,
    async close() {
      await stop();
      await running;
    },
  };
}

export function createPeerConnections() {
  const held = new Map<string, HeldConnection>();
  const silent: string[] = [];
  const answering = (peer: string, service?: BatchChannelService) =>
    service?.running?.(peer) === true ||
    !!held.get(slotOf(peer, BATCH_CHANNEL.alpn))?.serving;
  return {
    answering,
    expects: (peer: string, alpn: string, service?: BatchChannelService) =>
      expected(peer, alpn, answering(peer, service), service),
    async firstStream(peer: string, alpn: string, connection: Connection) {
      const slot = slotOf(peer, alpn);
      if (!replaceable(held.get(slot)) || !mayWait(slot, alpn, silent))
        return undefined;
      silent.push(slot);
      try {
        boundStreams(connection, BATCH_IO.receiveBytes);
        return await withDeadline(
          connection.acceptBi(),
          IROH_DEADLINES.connectionIdleMs,
          () => connection.close(HTTP_OVER_IROH.streamCloseCode, []),
        );
      } finally {
        silent.splice(silent.indexOf(slot), 1);
      }
    },
    hold(
      slot: string,
      connection: Connection,
      leave: () => void,
      settled: () => void,
      first?: BiStream,
    ) {
      let over = false;
      const mine: HeldConnection = {
        serving: 0,
        stopped: false,
        release() {
          connection.close(HTTP_OVER_IROH.streamCloseCode, []);
          leave();
        },
      };
      held.set(slot, mine);
      return {
        first,
        watch: (service: BatchChannelService) =>
          watched(mine, connection, service),
        serve() {
          mine.serving++;
          return () => {
            mine.serving--;
            mine.stopped = false;
            if (over) settled();
          };
        },
        end() {
          over = true;
          if (held.get(slot) === mine) held.delete(slot);
          settled();
        },
      };
    },
    stopping: (
      service: BatchChannelService,
    ): Pick<BatchChannelService, 'stop'> => ({
      stop(target, peer) {
        const running = service.stop?.(target, peer) ?? false;
        const current = held.get(slotOf(peer, BATCH_CHANNEL.alpn));
        if (running && current && sameRequest(current.running, target))
          current.stopped = true;
        return running;
      },
    }),
    replace(slot: string) {
      const current = held.get(slot);
      if (replaceable(current)) current?.release();
    },
  };
}
