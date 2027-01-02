import { setTimeout as sleep } from 'node:timers/promises';

import { RECEIPT_UPLOADER } from '@gyblos/config/collector';

import {
  DIAGNOSTICS as DIAG,
  ERRORS,
  LIMITS,
  MANAGED_ACCOUNT_PREFIX,
} from '../constants';
import { parseFreeNodes, sharedBuyer } from '../contract';
import { fault } from '../native-log';
import { buyer, managedBuyer, sharedHost } from './buyer';
import { link } from './link';
import { loginOperator } from './operator';

export { sharedHost, loginOperator };

export async function main(args: string[]) {
  const {
    GATEWAY_ACCOUNT: account,
    GATEWAY_TOKEN: token,
    GATEWAY_ORIGIN: origin,
    GATEWAY_FREE_NODES: free,
    GATEWAY_WELCOME: trial,
  } = process.env;
  const shared = account !== undefined && sharedBuyer(account);
  if (args.length) {
    if (
      !shared ||
      args.length !== 1 ||
      args[0] !== 'login' ||
      !process.stderr.isTTY
    )
      throw Error(ERRORS.CONFIG);
    return loginOperator({
      display(uri, code) {
        process.stderr.write('Open ' + uri + ' and enter ' + code + '\n');
      },
      wait: async (ms) => {
        await sleep(ms);
      },
    });
  }
  if (
    !account ||
    (!shared && process.env.GATEWAY_OPERATOR_ID !== undefined) ||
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
    process.env.GATEWAY_MANAGED_CAPACITY !== undefined ||
    process.env.GATEWAY_MANAGED_BUYER_KEY !== undefined ||
    process.env.GATEWAY_MANAGED_BUYER_PORT !== undefined;
  if (!shared && !managed && !free) throw Error(ERRORS.CONFIG);
  const native = managed && !shared ? managedBuyer(process.env) : undefined;
  const service =
    native ??
    (shared
      ? await sharedHost()
      : await buyer(account, parseFreeNodes(free ?? ''), trial === '1'));
  const abort = new AbortController();
  const close = () => abort.abort();
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  try {
    const connector = {
      account,
      origin,
      token,
      ...(native && { nativeCapacity: native.nativeCapacity }),
    };
    await link(connector, service.run, abort.signal);
  } finally {
    await service.close().catch(() => fault(DIAG.phase.CLOSE));
  }
}
if (import.meta.main)
  void main(process.argv.slice(2)).catch(() => {
    fault(DIAG.phase.STARTUP);
    process.exitCode = 1;
  });
