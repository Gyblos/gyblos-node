import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import type {
  BatchConnection,
  BatchDestination,
  BatchEndpoint,
  BatchTarget,
} from './batch-client-types';
import { HTTP_OVER_IROH } from './constants';
import type { ControlStream } from './control-io';

export function resetStream(stream: ControlStream) {
  const code = HTTP_OVER_IROH.streamCloseCode;
  void stream.recv.stop?.(code).catch(() => undefined);
  void stream.send.reset?.(code).catch(() => undefined);
}
function lease(
  shared: BatchConnection,
  listeners: Set<() => void>,
): BatchConnection {
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const end = () => {
    listeners.delete(end);
    closed = true;
    finish();
  };
  listeners.add(end);
  let stream: ControlStream | undefined;
  let closed = false;
  return {
    remoteId: () => shared.remoteId(),
    paths: () => shared.paths(),
    closed: () => done,
    close() {
      end();
      if (stream) resetStream(stream);
      stream = undefined;
    },
    async openBi() {
      if (closed) return sessionFail(SESSION_CODES.CLOSED);
      stream = await shared.openBi();
      if (closed) {
        resetStream(stream);
        return sessionFail(SESSION_CODES.CLOSED);
      }
      return stream;
    },
  };
}
export function windowEndpoint<Remote extends BatchDestination>(
  endpoint: BatchEndpoint<Remote>,
  destination: BatchTarget<Remote>,
) {
  let current: Promise<BatchConnection> | undefined;
  let pinned: string | undefined;
  let listeners = new Set<() => void>();
  let closed = false;
  const wrapped: BatchEndpoint<Remote> = {
    id: () => endpoint.id(),
    async connect(remote, alpn) {
      if (closed) return sessionFail(SESSION_CODES.CLOSED);
      if (Buffer.from(alpn).toString() !== SESSION_BLOCKS.alpn)
        return endpoint.connect(remote, alpn);
      if (typeof destination !== 'function' && remote !== destination)
        return sessionFail(SESSION_CODES.BINDING);
      const binding = JSON.stringify([
        remote.id().toString(),
        remote.relayUrl(),
        remote.httpsOrigin,
        remote.irohAvailable,
        remote.directAddresses?.(),
      ]);
      if (current && pinned !== binding)
        return sessionFail(SESSION_CODES.BINDING);
      if (!current) {
        const opening = endpoint.connect(remote, [
          ...Buffer.from(SESSION_BLOCKS.windowAlpn),
        ]);
        current = opening;
        pinned = binding;
        const active = new Set<() => void>();
        listeners = active;
        const forget = () => {
          for (const end of active) end();
          if (current === opening) current = undefined;
        };
        void opening
          .then((connection) => connection.closed())
          .then(forget, forget);
      }
      const opening = current;
      const connection = await opening;
      if (current !== opening || closed)
        return sessionFail(SESSION_CODES.CLOSED);
      return lease(connection, listeners);
    },
  };
  function release() {
    const previous = current;
    current = undefined;
    void previous?.then(
      (connection) => connection.close(HTTP_OVER_IROH.streamCloseCode, []),
      () => undefined,
    );
  }
  return {
    endpoint: wrapped,
    release,
    close() {
      closed = true;
      release();
    },
  };
}
