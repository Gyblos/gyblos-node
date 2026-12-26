import { RECEIPT_UPLOADER } from '@gyblos/config/collector';

import { DIAGNOSTICS as DIAG, ERRORS, LIMITS } from '../constants';
import { parseFreeNodes } from '../contract';
import { buyer } from './buyer';
import { link } from './link';
import { fault } from './log';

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
    !free ||
    token.length < LIMITS.secret ||
    new URL(origin).origin !== origin ||
    !origin.startsWith('https://')
  )
    throw Error(ERRORS.CONFIG);
  process.env[RECEIPT_UPLOADER.observationsEnvironment] =
    RECEIPT_UPLOADER.observationsOff;
  const service = await buyer(account, parseFreeNodes(free), trial === '1');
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
void main().catch(() => {
  fault(DIAG.phase.STARTUP);
  process.exitCode = 1;
});
