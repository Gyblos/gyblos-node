import { RPC_PROXY_STATUS as STATUS } from '@gyblos/config/rpc-proxy';

import { BUYER_RPC_PROXY_ATTEMPT } from './rpc-route-constants';

const REQUEST_REFUSALS: ReadonlySet<number> = new Set([
  STATUS.badRequest,
  STATUS.unauthorized,
  STATUS.forbidden,
  STATUS.payloadTooLarge,
]);

export const requestRefused = (status: number) => REQUEST_REFUSALS.has(status);

export type SettleAttempt = (serves?: boolean) => void;

export function proxyBreaker(now: () => number) {
  let retryAt: number | undefined;
  let trying = false;
  return (): SettleAttempt | undefined => {
    const single = retryAt !== undefined;
    if (retryAt !== undefined) {
      if (trying || now() < retryAt) return undefined;
      trying = true;
    }
    return (serves) => {
      if (single) trying = false;
      if (serves === false)
        retryAt = now() + BUYER_RPC_PROXY_ATTEMPT.coolDownMs;
      else if (serves && single) retryAt = undefined;
    };
  };
}
