// Binds the native Iroh endpoint with the node key and configured relays; relay-only mode must leave
// no external UDP socket.
import type { Endpoint, EndpointAddr } from '@number0/iroh';

import { IPV6_LOOPBACK, LOCALHOST } from '@gyblos/config';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import {
  CONTROL_ALPN,
  FREE_EXECUTION,
  FREE_STREAM,
  GYBLOS_ALPN,
  RECEIPT_CHANNEL,
} from '@gyblos/protocol/constants';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import { SESSION_STOP } from '@gyblos/protocol/session-stop';
import { SESSION_TOP_UP } from '@gyblos/protocol/session-top-up';

import {
  IROH_DEADLINES,
  IROH_RELAY_COUNTERS,
  RELAY_CONFIGURATION_CODES,
} from './constants';
import { withDeadline } from './deadline';
import { nativeIroh } from './native';
import {
  RelayConfigurationError,
  relayModeFromEnv,
  type RelayEnvironment,
} from './relays';

export {
  assertConfiguredRelay,
  primaryRelayUrl,
  requireConfiguredRelay,
} from './relays';
export type { RelayEnvironment } from './relays';

export interface BindEndpointOptions {
  relayOnly?: boolean;
  control?: boolean;
  receipts?: boolean;
  freeExecution?: boolean;
  batchSessions?: boolean;
  batchBlocks?: boolean;
  blockWindow?: boolean;
  http?: boolean;
  bindAddress?: string;
  externalAddress?: string;
  // Relay origins and token; defaults to the process environment.
  relayEnvironment?: RelayEnvironment;
}

export function irohAddress(
  nodeId: string,
  relayUrl: string | null,
  directAddresses: string[],
) {
  const { EndpointAddr, EndpointId } = nativeIroh();
  return new EndpointAddr(
    EndpointId.fromString(nodeId),
    relayUrl,
    directAddresses,
  );
}

export function irohTicket(address: EndpointAddr) {
  return nativeIroh().EndpointTicket.fromAddr(address).toString();
}

export function endpointProtocols(options: BindEndpointOptions) {
  const blocks = options.batchSessions && options.batchBlocks;
  return [
    ...(options.http === false ? [] : [GYBLOS_ALPN]),
    ...(options.control ? [CONTROL_ALPN] : []),
    ...(options.receipts ? [RECEIPT_CHANNEL.alpn] : []),
    ...(options.freeExecution ? [FREE_EXECUTION.alpn, FREE_STREAM.alpn] : []),
    ...(options.batchSessions
      ? [BATCH_CHANNEL.alpn, SESSION_STOP.alpn, SESSION_TOP_UP.alpn]
      : []),
    ...(blocks ? [SESSION_BLOCKS.alpn] : []),
    ...(blocks && options.blockWindow ? [SESSION_BLOCKS.windowAlpn] : []),
  ];
}

function relayConnected(endpoint: Pick<Endpoint, 'stats'>) {
  const stats = endpoint.stats();
  const opened = stats[IROH_RELAY_COUNTERS.connected]?.value;
  const closed = stats[IROH_RELAY_COUNTERS.closed]?.value;
  return opened !== undefined && closed !== undefined && opened > closed;
}

export async function waitForHomeRelay(
  endpoint: Pick<Endpoint, 'watchHomeRelay' | 'stats'> & {
    addr(): Pick<EndpointAddr, 'relayUrl'>;
  },
  deadlineMs: number,
  cleanupFailed?: () => void,
) {
  let selected = false;
  let check = () => {};
  const ready = new Promise<void>((resolve, reject) => {
    check = () => {
      try {
        if (selected && relayConnected(endpoint)) resolve();
      } catch (error) {
        reject(error);
      }
    };
  });
  const watch = endpoint.watchHomeRelay((first: unknown, second?: unknown) => {
    const urls = first === null ? second : first;
    selected =
      Array.isArray(urls) &&
      urls.some(
        (entry: unknown) => typeof entry === 'string' && entry.length > 0,
      );
    check();
  });
  const poll = setInterval(check, IROH_DEADLINES.routePollMs);
  try {
    if (endpoint.addr().relayUrl()) selected = true;
    check();
    await withDeadline(ready, deadlineMs, () => {});
  } finally {
    clearInterval(poll);
    try {
      await watch.stop();
    } catch {
      cleanupFailed?.();
    }
  }
}

export async function bindEndpoint(
  secret: number[],
  options: BindEndpointOptions = {},
) {
  if (options.relayOnly && options.externalAddress)
    throw new RelayConfigurationError(
      RELAY_CONFIGURATION_CODES.DIRECT_CANDIDATE,
      'Relay-only mode rejects manual direct candidates.',
    );
  const relayMode = relayModeFromEnv(options.relayEnvironment);
  const builder = nativeIroh().Endpoint.builder();
  builder.applyN0();
  builder.secretKey(secret);
  builder.alpns(
    endpointProtocols(options).map((alpn) => [...Buffer.from(alpn)]),
  );
  if (options.relayOnly) {
    builder.bindAddr(`${LOCALHOST}:0`);
    builder.bindAddr(`${IPV6_LOOPBACK}:0`);
  } else if (options.bindAddress) {
    builder.bindAddr(options.bindAddress);
    builder.bindAddr(`${IPV6_LOOPBACK}:0`);
  }
  builder.relayMode(relayMode);
  const endpoint = await builder.bind();
  if (options.externalAddress) {
    try {
      await endpoint.addExternalAddr(options.externalAddress);
    } catch (error) {
      await endpoint.close();
      throw error;
    }
  }
  if (
    options.relayOnly &&
    endpoint
      .boundSockets()
      .some(
        (socket) =>
          !socket.startsWith(`${LOCALHOST}:`) &&
          !socket.startsWith(`${IPV6_LOOPBACK}:`),
      )
  ) {
    await endpoint.close();
    throw new Error('Relay-only endpoint has an external UDP socket.');
  }
  return endpoint;
}
