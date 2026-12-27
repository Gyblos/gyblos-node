import { appendFile } from 'node:fs/promises';

import { Endpoint, RelayMode } from '@number0/iroh';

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
import type { BindEndpointOptions } from '@gyblos/transport-iroh/endpoint';

import { CLI_E2E_ENV } from './cli-e2e-constants';
import { cutControlFromFile } from './cli-e2e-control-cuts';
import { dialThroughLocalRelay } from './cli-e2e-relay';

export {
  assertConfiguredRelay,
  primaryRelayUrl,
  requireConfiguredRelay,
} from '@gyblos/transport-iroh/endpoint';
export type {
  BindEndpointOptions,
  RelayEnvironment,
} from '@gyblos/transport-iroh/endpoint';

export async function bindEndpoint(
  secret: number[],
  options: BindEndpointOptions = {},
) {
  const builder = Endpoint.builder();
  builder.applyMinimal();
  builder.relayMode(RelayMode.disabled());
  builder.bindAddr(options.bindAddress ?? `${LOCALHOST}:0`);
  builder.bindAddr(`${IPV6_LOOPBACK}:0`);
  builder.secretKey(secret);
  builder.alpns(
    [
      ...(options.http === false ? [] : [GYBLOS_ALPN]),
      ...(options.control ? [CONTROL_ALPN] : []),
      ...(options.receipts ? [RECEIPT_CHANNEL.alpn] : []),
      ...(options.freeExecution ? [FREE_EXECUTION.alpn, FREE_STREAM.alpn] : []),
      ...(options.batchSessions
        ? [BATCH_CHANNEL.alpn, SESSION_STOP.alpn, SESSION_TOP_UP.alpn]
        : []),
      ...(options.batchSessions && options.batchBlocks
        ? [SESSION_BLOCKS.alpn]
        : []),
    ].map((alpn) => [...Buffer.from(alpn)]),
  );
  const endpoint = await builder.bind();
  if (
    endpoint
      .boundSockets()
      .some(
        (socket) =>
          !socket.startsWith(`${LOCALHOST}:`) &&
          !socket.startsWith(`${IPV6_LOOPBACK}:`),
      )
  ) {
    await endpoint.close();
    throw new Error('CLI E2E endpoint must bind loopback only.');
  }
  endpoint.online = async () => {};
  dialThroughLocalRelay(endpoint);
  if (options.control) cutControlFromFile(endpoint);
  const file = process.env[CLI_E2E_ENV.addresses];
  if (options.control && file)
    await appendFile(
      file,
      JSON.stringify(endpoint.addr().directAddresses()) + '\n',
    );
  return endpoint;
}
