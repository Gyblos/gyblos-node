import { existsSync, readFileSync } from 'node:fs';

import * as directory from '@gyblos/node/seller-session-directory';
import { batchFail } from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { CLI_E2E_ENV } from './cli-e2e-constants';

export async function startSellerSessionHost(
  options: Parameters<typeof directory.startSellerSessionHost>[0],
) {
  const host = await directory.startSellerSessionHost(options);
  const path = process.env[CLI_E2E_ENV.refusedMethod]!;
  const { exchange } = host.service;
  host.service.exchange = async (...args) =>
    existsSync(path) && args[0].method === readFileSync(path, 'utf8')
      ? batchFail(SESSION_CODES.BUSY)
      : exchange(...args);
  return host;
}
