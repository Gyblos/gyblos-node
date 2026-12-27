import type { BiStream, Connection } from '@number0/iroh';

import { BATCH_CHANNEL, BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import type { SessionStopTarget } from '@gyblos/protocol/session-stop';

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
  service: BatchChannelService,
): BatchChannelService {
  return {
    ...service,
    async exchange(request, ...rest) {
      if (request.method !== BATCH_METHODS.EXECUTE)
        return service.exchange(request, ...rest);
      const { params } = request;
      mine.running = params;
      try {
        return await service.exchange(request, ...rest);
      } finally {
        if (mine.running === params) mine.running = undefined;
      }
    },
  };
}

const replaceable = (current: HeldConnection | undefined) =>
  current?.serving === 0 || (current?.serving === 1 && current.stopped);

export function createPeerConnections() {
  const held = new Map<string, HeldConnection>();
  const silent: string[] = [];
  return {
    async firstStream(peer: string, alpn: string, connection: Connection) {
      const slot = slotOf(peer, alpn);
      if (
        !isPaidAlpn(alpn) ||
        connectionFamily(alpn) !== CONNECTION_FAMILIES.DATA ||
        !replaceable(held.get(slot)) ||
        silent.length >= SILENT_CONNECTIONS.total ||
        silent.filter((each) => each === slot).length >=
          SILENT_CONNECTIONS.perBuyer
      )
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
      leases: (() => void)[],
      first?: BiStream,
    ) {
      const mine: HeldConnection = {
        serving: 0,
        stopped: false,
        release() {
          connection.close(HTTP_OVER_IROH.streamCloseCode, []);
          for (const release of leases) release();
        },
      };
      held.set(slot, mine);
      return {
        first,
        watch: (service: BatchChannelService) => watched(mine, service),
        serve() {
          mine.serving++;
          return () => {
            mine.serving--;
            mine.stopped = false;
          };
        },
        end() {
          if (held.get(slot) === mine) held.delete(slot);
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
