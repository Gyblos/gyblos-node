import type { FacilitatorSvmSigner } from '@x402/svm';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

type AccountRead = NonNullable<FacilitatorSvmSigner['getAccountInfo']>;
type AccountArgs = Parameters<AccountRead>;
type AccountResult = ReturnType<AccountRead>;

const mints = new Map<string, AccountResult>();

function keyOf([address, network, options]: AccountArgs) {
  return [
    address,
    network,
    options?.commitment,
    options?.encoding,
    options?.minContextSlot?.toString(),
  ].join('\0');
}
function forget<T>(entries: Map<string, T>, key: string, read: AccountResult) {
  const entry = entries.get(key);
  const drop = () => {
    if (entries.get(key) === entry) entries.delete(key);
  };
  read.then((found) => {
    if (found === null) drop();
  }, drop);
}
function mintRead(key: string, read: () => AccountResult) {
  const found = mints.get(key);
  if (found) return found;
  if (mints.size >= BATCH_SESSION_DEFAULTS.maxSessions) {
    const oldest = mints.keys().next();
    if (!oldest.done) mints.delete(oldest.value);
  }
  const fresh = read();
  mints.set(key, fresh);
  forget(mints, key, fresh);
  return fresh;
}

export function cachedAccountReads(signer: FacilitatorSvmSigner, mint: string) {
  const accounts = new Map<
    string,
    { args: AccountArgs; read: AccountResult }
  >();
  const read: AccountRead = (...args) =>
    signer.getAccountInfo
      ? signer.getAccountInfo(...args)
      : sessionFail(SESSION_CODES.UNAVAILABLE);
  const getAccountInfo: AccountRead = (...args) => {
    const key = keyOf(args);
    if (args[0] === mint) return mintRead(key, () => read(...args));
    const found = accounts.get(key);
    if (found) return found.read;
    const fresh = read(...args);
    accounts.set(key, { args, read: fresh });
    forget(accounts, key, fresh);
    return fresh;
  };
  return {
    signer: { ...signer, getAccountInfo },
    async refresh() {
      await Promise.all(
        [...accounts].map(async ([key, entry]) => {
          const next = read(...entry.args);
          if ((await next) === null) return;
          if (accounts.get(key) === entry)
            accounts.set(key, { args: entry.args, read: next });
        }),
      );
    },
  };
}
