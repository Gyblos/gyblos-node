// TCP loopback adapter for the structural Iroh client port; peer identities are explicit test inputs.
import { once } from 'node:events';
import { connect, createServer, type Socket } from 'node:net';

import { LOCALHOST } from '@gyblos/config';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import { SESSION_STOP } from '@gyblos/protocol/session-stop';
import { SESSION_TOP_UP } from '@gyblos/protocol/session-top-up';
import type { RouteProbe } from '@gyblos/transport-iroh';
import type { BatchTurn } from '@gyblos/transport-iroh/batch-admission';
import type {
  BatchConnection,
  BatchEndpoint,
} from '@gyblos/transport-iroh/batch-client';
import {
  routedBatchService,
  serveBatchChannelStream,
  type BatchChannelService,
} from '@gyblos/transport-iroh/batch-server';
import { serveSessionStop } from '@gyblos/transport-iroh/batch-stop-server';
import { serveSessionTopUp } from '@gyblos/transport-iroh/batch-top-up-server';

import { batchDeferred } from './batch-deferred';
import { socketStream } from './control-loopback';

const STOP_ALPN = Buffer.from(SESSION_STOP.alpn).toString('hex');
const TOP_UP_ALPN = Buffer.from(SESSION_TOP_UP.alpn).toString('hex');
const linkOf = (listenerPort: number, clientPort: number) =>
  `${listenerPort}:${clientPort}`;
const BLOCK_ALPN = Buffer.from(SESSION_BLOCKS.alpn).toString('hex');

export async function batchLoopback(
  service: BatchChannelService,
  ids: { buyerNodeId: string; sellerNodeId: string },
  // A fixed protocol for every connection, or 'alpn' to take it from the protocol each client asks for,
  // as an Iroh server does.
  blocks: boolean | 'alpn' = false,
  // The path the seller observes, as an Iroh connection would report it; none over plain TCP.
  route?: RouteProbe,
  topUpIdleMs?: number,
  enter: (signal: AbortSignal) => BatchTurn | Promise<BatchTurn> = () =>
    () => {},
) {
  const sockets = new Set<Socket>();
  const serverSockets = new Set<Socket>();
  const cutLinks = new Set<string>();
  const running = new Set<Promise<void>>();
  let connections = 0;
  // Iroh admits one data connection per buyer whichever batch protocol it asks for
  // (TRANSPORT_LIMITS.maxPeerConnections); with per-connection protocols, a second live one is refused.
  let live = 0;
  const peers = new Map<
    string,
    ReturnType<typeof batchDeferred<AbortController>>
  >();
  const peer = (link: string) => {
    let value = peers.get(link);
    if (!value) {
      value = batchDeferred<AbortController>();
      peers.set(link, value);
    }
    return value;
  };
  const listen = async (blockStreams: boolean) => {
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      const connection = new AbortController();
      peer(linkOf(socket.localPort!, socket.remotePort!)).resolve(connection);
      socket.once('close', () => connection.abort());
      sockets.add(socket);
      serverSockets.add(socket);
      socket.once('close', () => {
        sockets.delete(socket);
        serverSockets.delete(socket);
      });
      const task = serveBatchChannelStream(
        socketStream(socket),
        route ? routedBatchService(service, route) : service,
        ids.buyerNodeId,
        () => socket.destroy(),
        connection.signal,
        enter,
        () => true,
        { blocks: blockStreams },
      );
      running.add(task);
      void task.then(
        () => {
          running.delete(task);
          socket.end();
        },
        () => {
          running.delete(task);
          socket.destroy();
        },
      );
    });
    server.listen(0, LOCALHOST);
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Synthetic listener unavailable');
    return { server, port: address.port };
  };
  type Aside = (
    socket: Socket,
    signal: AbortSignal,
    close: () => void,
  ) => Promise<void>;
  const listenAside = async (serve: Aside) => {
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      const connection = new AbortController();
      peer(linkOf(socket.localPort!, socket.remotePort!)).resolve(connection);
      sockets.add(socket);
      socket.once('close', () => {
        connection.abort();
        sockets.delete(socket);
      });
      void serve(socket, connection.signal, () => socket.destroy()).then(
        () => socket.end(),
        () => socket.destroy(),
      );
    });
    server.listen(0, LOCALHOST);
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Synthetic listener unavailable');
    return { server, port: address.port };
  };
  const stops = service.stop
    ? await listenAside((socket, signal, close) =>
        serveSessionStop(
          socketStream(socket),
          service,
          ids.buyerNodeId,
          signal,
          () => true,
          close,
        ),
      )
    : undefined;
  const topUps = service.topUp
    ? await listenAside((socket, signal, close) =>
        serveSessionTopUp(
          socketStream(socket),
          service,
          ids.buyerNodeId,
          signal,
          async () => undefined,
          () => () => undefined,
          () => true,
          close,
        ),
      )
    : undefined;
  const asides = new Map([
    [STOP_ALPN, stops],
    [TOP_UP_ALPN, topUps],
  ]);
  const plain = blocks === true ? undefined : await listen(false);
  const blockListener = blocks === false ? undefined : await listen(true);
  const portFor = (alpn: readonly number[]) => {
    const wantsBlocks =
      blocks === 'alpn'
        ? Buffer.from(alpn).toString('hex') === BLOCK_ALPN
        : blocks;
    return (wantsBlocks ? blockListener : plain)!.port;
  };
  const destination = {
    id: () => ({ toString: () => ids.sellerNodeId }),
    relayUrl: () => null,
  };
  const endpoint: BatchEndpoint<typeof destination> = {
    id: () => ({ toString: () => ids.buyerNodeId }),
    async connect(_destination, alpn) {
      const protocol = Buffer.from(alpn).toString('hex');
      const special = asides.has(protocol);
      const aside = asides.get(protocol);
      if (special && !aside) throw new Error('Synthetic protocol refused');
      const port = aside?.port ?? portFor(alpn);
      if (!special) connections++;
      if (!special && blocks === 'alpn' && live > 0)
        throw new Error('Synthetic admission refused a second data connection');
      if (!special) live++;
      let open = true;
      const closed = batchDeferred<void>();
      const owned = new Set<Socket>();
      const controllers = new Set<AbortController>();
      const connection: BatchConnection = {
        remoteId: destination.id,
        paths: () => [],
        closed: () => closed.promise,
        close() {
          if (open && !special) live--;
          open = false;
          for (const controller of controllers) controller.abort();
          for (const socket of owned) socket.destroy();
          closed.resolve();
        },
        async openBi() {
          clearTimeout(idle);
          if (!open) throw new Error('Synthetic connection closed');
          const socket = connect({
            host: LOCALHOST,
            port,
            allowHalfOpen: true,
          });
          owned.add(socket);
          sockets.add(socket);
          socket.once('close', () => {
            owned.delete(socket);
            sockets.delete(socket);
          });
          const stream = socketStream(socket);
          const lost = new Promise<never>((_resolve, reject) => {
            socket.once('close', () =>
              reject(new Error('Synthetic stream closed')),
            );
          });
          void lost.catch(() => undefined);
          await Promise.race([once(socket, 'connect'), lost]);
          const link = linkOf(port, socket.localPort!);
          cutLinks.delete(link);
          controllers.add(await Promise.race([peer(link).promise, lost]));
          const { recv, send } = stream;
          return {
            recv: {
              async stop() {
                socket.destroy();
              },
              readExact: (size) => recv.readExact(size),
              async read(size) {
                const bytes = await recv.read(size);
                if (!bytes.length && cutLinks.has(link))
                  throw new Error('Synthetic connection cut');
                return bytes;
              },
            },
            send,
          };
        },
      };
      const idle =
        aside && aside === topUps && topUpIdleMs !== undefined
          ? setTimeout(() => connection.close(0n, []), topUpIdleMs)
          : undefined;
      idle?.unref();
      return connection;
    },
  };
  const servers = [plain, blockListener, stops, topUps].filter(
    (listener) => listener !== undefined,
  );
  return {
    endpoint,
    destination,
    connections: () => connections,
    settled: () => Promise.allSettled([...running]),
    reset() {
      for (const socket of serverSockets) {
        cutLinks.add(linkOf(socket.localPort!, socket.remotePort!));
        socket.resetAndDestroy();
      }
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await Promise.all(
        servers.map(
          ({ server }) =>
            new Promise<void>((resolve) => server.close(() => resolve())),
        ),
      );
      await Promise.allSettled([...running]);
    },
  };
}
