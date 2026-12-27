import { BATCH_CHANNEL, BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import type {
  SellerConnection as Connection,
  SellerEndpoint,
} from '@gyblos/protocol/peer';
import type { SessionStopTarget } from '@gyblos/protocol/session-stop';

import { connectionFamily } from './admission';
import type { BatchChannelService } from './batch-server';
import { HTTP_OVER_IROH } from './constants';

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

export function servePeerListeners(
  listeners: SellerEndpoint | readonly SellerEndpoint[],
  accept: (endpoint: SellerEndpoint) => Promise<void>,
  onClosing: () => void,
  onListenerEnd?: (endpoint: SellerEndpoint) => void,
) {
  const endpoints = 'acceptNext' in listeners ? [listeners] : listeners;
  let stopping: Promise<void> | undefined;
  async function listen(endpoint: SellerEndpoint) {
    try {
      await accept(endpoint);
    } catch (error) {
      if (!onListenerEnd) throw error;
    }
    if (!stopping) onListenerEnd?.(endpoint);
  }
  const running = Promise.all(endpoints.map(listen)).then(() => undefined);
  const stop = () => {
    if (!stopping) {
      onClosing();
      stopping = Promise.all(
        endpoints.map((endpoint) => endpoint.close()),
      ).then(() => undefined);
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
  return {
    hold(slot: string, connection: Connection, leases: (() => void)[]) {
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
      if (current?.serving === 0 || (current?.serving === 1 && current.stopped))
        current.release();
    },
  };
}
