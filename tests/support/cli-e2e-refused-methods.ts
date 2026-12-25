import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import * as directory from '@gyblos/node/seller-session-directory';
import { batchFail } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  CLI_E2E_ENV,
  CLI_E2E_PRICE_ENDED,
  CLI_E2E_REPLY_LOST,
} from './cli-e2e-constants';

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
    if (refused !== `${method} ${CLI_E2E_PRICE_ENDED}`)
      return exchange(...args);
    writeFileSync(path, later.join('\n'));
    return batchFail(PAID_EXECUTION_CODES.EXPIRED);
  };
  return host;
}
