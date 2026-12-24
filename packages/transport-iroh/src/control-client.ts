// Dials one independently chosen seller on the control ALPN; never opens a paid HTTP stream.
import type { Connection, Endpoint, EndpointAddr } from '@number0/iroh';

import {
  CONTROL_ALPN,
  CONTROL_CODES,
  CONTROL_LIMITS,
} from '@gyblos/protocol/constants';
import { ControlError, controlFail } from '@gyblos/protocol/control-validation';

import {
  controlDeadline,
  readControlFrame,
  writeControlFrame,
} from './control-io';
import { joinControlLink } from './control-link';
import { SellerBusyClose } from './control-refusal';
import { relayOnlyAllows } from './paths';

export interface ControlTransport {
  readonly localNodeId: string;
  readonly remoteNodeId: string;
  exchange(value: unknown, signal?: AbortSignal): Promise<unknown>;
  close(): Promise<void>;
  settled?(): Promise<void>;
}
export function createControlTransport(
  endpoint: Endpoint,
  remote: EndpointAddr,
  expectedNodeId: string,
  options: { queryMs: number; relayOnly?: boolean },
): ControlTransport & { settled(): Promise<void> } {
  const lifetime = new AbortController();
  const link = joinControlLink(endpoint, expectedNodeId);
  let querying = false;
  let replaced = false;
  const ask = (value: unknown, deadline: AbortSignal) =>
    link.run(
      () => endpoint.connect(remote, [...Buffer.from(CONTROL_ALPN)]),
      (connection) =>
        exchangeControlStream(
          connection,
          value,
          expectedNodeId,
          options.relayOnly,
        ),
      options.queryMs,
      deadline,
    );
  return {
    localNodeId: endpoint.id().toString(),
    remoteNodeId: expectedNodeId,
    async exchange(value, signal) {
      if (lifetime.signal.aborted) return controlFail(CONTROL_CODES.CANCELLED);
      if (querying) return controlFail(CONTROL_CODES.LIMIT);
      querying = true;
      try {
        return await controlDeadline(
          (deadline) =>
            ask(value, deadline).catch((error: unknown) => {
              if (
                replaced ||
                deadline.aborted ||
                (error instanceof ControlError &&
                  !(error instanceof SellerBusyClose))
              )
                throw error;
              replaced = true;
              return ask(value, deadline);
            }),
          options.queryMs,
          link.cancel,
          signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal,
        );
      } finally {
        querying = false;
      }
    },
    settled: link.settled,
    async close() {
      lifetime.abort();
      link.leave(); // Caller owns the endpoint, which may also carry HTTP v1.
    },
  };
}

function assertControlRoute(connection: Connection, relayOnly?: boolean) {
  if (relayOnly && !relayOnlyAllows(connection))
    return controlFail(CONTROL_CODES.POLICY);
}

async function exchangeControlStream(
  connection: Connection,
  value: unknown,
  expectedNodeId: string,
  relayOnly?: boolean,
) {
  if (connection.remoteId().toString() !== expectedNodeId)
    return controlFail(CONTROL_CODES.POLICY);
  assertControlRoute(connection, relayOnly);
  const stream = await connection.openBi();
  assertControlRoute(connection, relayOnly);
  await writeControlFrame(stream, value, CONTROL_LIMITS.requestBytes);
  const response = await readControlFrame(stream, CONTROL_LIMITS.responseBytes);
  assertControlRoute(connection, relayOnly);
  return response;
}
