import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import * as directory from '@gyblos/node/seller-session-directory';
import { batchFail } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { BatchBlockExchange } from '@gyblos/transport-iroh/batch-server';

import {
  CLI_E2E_ENV,
  CLI_E2E_PART_LOST,
  CLI_E2E_PRICE_ENDED,
  CLI_E2E_REPLY_LOST,
} from './cli-e2e-constants';
import { cliE2eUntil } from './cli-e2e-wait';

const keepsOnlyTheFirst =
  (path: string, blocks: BatchBlockExchange): BatchBlockExchange =>
  (part, accept) =>
    blocks(part, async (voucher) => {
      if (part.index === 0) return accept(voucher);
      await cliE2eUntil(
        async () => !existsSync(path) || undefined,
        () => undefined,
        'the test lets the second part fail',
      );
      return batchFail(SESSION_CODES.BUSY);
    });

export async function startSellerSessionHost(
  options: Parameters<typeof directory.startSellerSessionHost>[0],
) {
  const host = await directory.startSellerSessionHost(options);
  const path = process.env[CLI_E2E_ENV.refusedMethod]!;
  const { exchange } = host.service;
  host.service.exchange = async (...args) => {
    const [refused, ...later] = existsSync(path)
      ? readFileSync(path, 'utf8').split('\n')
      : [];
    const { method } = args[0];
    if (refused === `${method} ${CLI_E2E_REPLY_LOST}`) {
      await exchange(...args);
      return batchFail(SESSION_CODES.BUSY);
    }
    if (refused === method) return batchFail(SESSION_CODES.BUSY);
    if (refused === `${method} ${CLI_E2E_PART_LOST}`) {
      const [request, peer, signal, onDelta, blocks, ...rest] = args;
      return exchange(
        request,
        peer,
        signal,
        onDelta,
        blocks && keepsOnlyTheFirst(path, blocks),
        ...rest,
      );
    }
    if (refused !== `${method} ${CLI_E2E_PRICE_ENDED}`)
      return exchange(...args);
    writeFileSync(path, later.join('\n'));
    return batchFail(PAID_EXECUTION_CODES.EXPIRED);
  };
  return host;
}
