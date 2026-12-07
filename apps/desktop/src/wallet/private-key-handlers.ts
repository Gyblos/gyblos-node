import { timingSafeEqual } from 'node:crypto';

import { WALLET_PRIVATE_KEY, WALLET_STATUS } from './constants';
import type { WalletSummary } from './model';

interface PrivateKeySession {
  summary(): Promise<WalletSummary>;
  privateKey(): Promise<string | null>;
}
type Accepts = (args: readonly unknown[], count: number) => boolean;

const { STATUS } = WALLET_PRIVATE_KEY;

function sameKey(held: unknown, key: string) {
  if (typeof held !== 'string') return false;
  const left = Buffer.from(held);
  const right = Buffer.from(key);
  try {
    return left.length === right.length && timingSafeEqual(left, right);
  } finally {
    left.fill(0);
    right.fill(0);
  }
}

export function privateKeyHandlers(
  session: PrivateKeySession | null,
  confirm: () => Promise<boolean>,
  writeText: (text: string) => void,
) {
  return {
    async reveal(accepts: Accepts, args: readonly unknown[]) {
      if (!accepts(args, 0) || !session) return { status: STATUS.FAILED };
      if ((await session.summary()).status !== WALLET_STATUS.READY)
        return { status: STATUS.FAILED };
      const confirmed = await confirm().catch(() => false);
      if (!accepts(args, 0)) return { status: STATUS.FAILED };
      if (!confirmed) return { status: STATUS.CANCELLED };
      const key = await session.privateKey();
      return key && accepts(args, 0)
        ? { status: STATUS.SHOWN, key }
        : { status: STATUS.FAILED };
    },
    async copy(accepts: Accepts, args: readonly unknown[]) {
      if (!accepts(args, 1) || !session) return false;
      const key = await session.privateKey();
      if (!key || !accepts(args, 1) || !sameKey(args[0], key)) return false;
      try {
        writeText(key);
        return true;
      } catch {
        return false;
      }
    },
  };
}
