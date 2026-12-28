import { RECEIPT_UPLOADER } from '@gyblos/config/collector';

import {
  DIAGNOSTICS as DIAG,
  ERRORS,
  LIMITS,
  MANAGED_ACCOUNT_PREFIX,
} from '../constants';
import { parseFreeNodes } from '../contract';
import { fault } from '../native-log';
import { buyer, managedBuyer } from './buyer';
import { link } from './link';

async function main() {
  const {
    GATEWAY_ACCOUNT: account,
    GATEWAY_TOKEN: token,
    GATEWAY_ORIGIN: origin,
    GATEWAY_FREE_NODES: free,
    GATEWAY_WELCOME: trial,
  } = process.env;
  if (
    !account ||
    !token ||
    !origin ||
    token.length < LIMITS.secret ||
    new URL(origin).origin !== origin ||
    !origin.startsWith('https://')
  )
    throw Error(ERRORS.CONFIG);
  process.env[RECEIPT_UPLOADER.observationsEnvironment] =
    RECEIPT_UPLOADER.observationsOff;
  const managed =
    account.startsWith(MANAGED_ACCOUNT_PREFIX) ||
    process.env.GATEWAY_MANAGED_MODELS !== undefined ||
    process.env.GATEWAY_MANAGED_BUYER_KEY !== undefined ||
    process.env.GATEWAY_MANAGED_BUYER_PORT !== undefined;
  if (!managed && !free) throw Error(ERRORS.CONFIG);
  const service = managed
    ? managedBuyer(process.env)
    : await buyer(account, parseFreeNodes(free ?? ''), trial === '1');
  const abort = new AbortController();
  const close = () => abort.abort();
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  try {
    await link({ account, origin, token }, service.run, abort.signal);
  } finally {
    await service.close().catch(() => fault(DIAG.phase.CLOSE));
  }
}
if (import.meta.main)
  void main().catch(() => {
    fault(DIAG.phase.STARTUP);
    process.exitCode = 1;
  });
