import { type HomeEnvironment } from '@gyblos/config/home';
import { merchantSessionPathsIn } from '@gyblos/config/home-payments';
import {
  merchantBuyerBackend,
  merchantSellerBackend,
} from '@gyblos/node/merchant-backend';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import {
  acquireProcessLock,
  checkPrivateDirectory,
  ensurePrivatePaymentPaths,
} from '@gyblos/runtime/private-file';

import { DIAGNOSTICS } from '../constants';
import { parseJson } from '../contract';
import { fault } from '../native-log';
import {
  createMerchantBuyer,
  createMerchantSeller,
  merchantTerms,
} from './runtime-session';

export { createMerchantBuyer, createMerchantSeller };

async function initialize(environment: HomeEnvironment) {
  const role = environment.GATEWAY_MERCHANT_ROLE;
  if (role !== P2P_ROLES.BUYER && role !== P2P_ROLES.SELLER)
    return sessionFail(SESSION_CODES.INVALID);
  const terms = merchantTerms(
    parseJson(environment.GATEWAY_MERCHANT_TERMS ?? ''),
    Date.now(),
  );
  const storage = merchantSessionPathsIn(environment, role);
  if (
    !(await checkPrivateDirectory(storage.root)) ||
    !(await checkPrivateDirectory(storage.roleDirectory)) ||
    (await checkPrivateDirectory(storage.otherDirectory))
  )
    return sessionFail(SESSION_CODES.UNAVAILABLE);
  const { paths, runtimeLock, journalPath } = storage;
  await ensurePrivatePaymentPaths({
    directory: paths.directory,
    lock: runtimeLock,
  });
  const lock = await acquireProcessLock(runtimeLock);
  try {
    const session =
      role === P2P_ROLES.BUYER
        ? await createMerchantBuyer({
            terms,
            backend: await merchantBuyerBackend(storage, terms),
            now: Date.now,
          })
        : await createMerchantSeller({
            terms,
            backend: await merchantSellerBackend(storage, terms),
            now: Date.now,
          });
    let released: Promise<void> | undefined;
    async function release() {
      try {
        await session.dispose();
      } catch (error) {
        await lock
          .release({ preserve: true })
          .catch(() => fault(DIAGNOSTICS.phase.CLOSE));
        throw error;
      }
      await lock.release();
    }
    return { ...session, journalPath, dispose: () => (released ??= release()) };
  } catch (error) {
    await lock.release().catch(() => fault(DIAGNOSTICS.phase.CLOSE));
    throw error;
  }
}
export async function openMerchantRuntime(environment: HomeEnvironment) {
  try {
    return await initialize(environment);
  } catch (error) {
    if (error instanceof PaymentSessionError) throw error;
    return sessionFail(SESSION_CODES.UNAVAILABLE);
  }
}
