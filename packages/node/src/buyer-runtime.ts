// Exclusive lifetime ownership of a buyer home across financial modes; no key loading or chain access.
import { type HomeEnvironment } from '@gyblos/config/home';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import type { SettledAmounts } from '@gyblos/protocol/payment-session';
import {
  acquireProcessLock,
  ensurePrivatePaymentPaths,
  type ProcessLock,
} from '@gyblos/runtime/private-file';

import { NODE_ERROR_CODES } from './constants';
import { NodeError } from './errors';

interface BuyerRuntimeHost {
  close(): Promise<void>;
  inspectAndClose?(
    digest: string,
    signal?: AbortSignal,
  ): Promise<SettledAmounts | undefined>;
}
function acquireRuntime(environment: HomeEnvironment) {
  const paths = batchPoolPathsIn(environment);
  return ensurePrivatePaymentPaths({
    directory: paths.directory,
    lock: paths.runtimeLock,
  })
    .then(() => acquireProcessLock(paths.runtimeLock))
    .catch(() => {
      throw new NodeError(NODE_ERROR_CODES.BUYER_RUNTIME_UNAVAILABLE);
    });
}
export async function withStoppedBuyer<T>(
  environment: HomeEnvironment,
  run: () => Promise<T>,
) {
  const lock = await acquireRuntime(environment);
  try {
    return await run();
  } finally {
    await lock.release();
  }
}
export async function withBuyerRuntime<Host extends BuyerRuntimeHost>(
  environment: HomeEnvironment,
  start: (held: ProcessLock) => Promise<Host>,
): Promise<Host> {
  const lock = await acquireRuntime(environment);
  try {
    const host = await start(lock);
    const close = host.close.bind(host);
    type Result = Awaited<
      ReturnType<NonNullable<BuyerRuntimeHost['inspectAndClose']>>
    >;
    let terminal: Promise<Result> | undefined;
    const finalize = (run: () => Promise<Result>) => {
      terminal ??= Promise.resolve()
        .then(run)
        .finally(() => lock.release());
      return terminal;
    };
    const inspect = host.inspectAndClose?.bind(host);
    return {
      ...host,
      close: async () => {
        await finalize(async () => {
          await close();
          return undefined;
        });
      },
      ...(inspect
        ? {
            inspectAndClose: (
              ...args: Parameters<
                NonNullable<BuyerRuntimeHost['inspectAndClose']>
              >
            ) => finalize(() => inspect(...args)),
          }
        : {}),
    };
  } catch (error) {
    await lock.release();
    throw error;
  }
}
