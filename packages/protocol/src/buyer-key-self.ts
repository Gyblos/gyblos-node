import { buyerAtomic } from './buyer-api';
import {
  BUYER_API,
  BUYER_API_KEYS,
  BUYER_KEY_SELF,
} from './buyer-api/constants';
import { buyerKeyFail, keyObject } from './buyer-api-keys';

export { BUYER_KEY_SELF } from './buyer-api/constants';

export interface BuyerKeySelfRead {
  name: string;
  limitAtomic: string;
  spentAtomic: string;
  reservedAtomic: string;
  remainingAtomic: string;
  expiresAt?: number;
  network: string;
  mint: string;
  paused: boolean;
}
const required = [
  'name',
  'limitAtomic',
  'spentAtomic',
  'reservedAtomic',
  'remainingAtomic',
  'network',
  'mint',
  'paused',
] as const;
export function parseBuyerKeySelfRead(value: unknown): BuyerKeySelfRead {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return buyerKeyFail();
  const names = Object.prototype.hasOwnProperty.call(value, 'expiresAt')
    ? [...required, 'expiresAt']
    : required;
  const row = keyObject(value, names);
  if (
    typeof row.name !== 'string' ||
    !row.name.trim() ||
    row.name.length > BUYER_API_KEYS.MAX_NAME ||
    !buyerAtomic(row.limitAtomic) ||
    !buyerAtomic(row.spentAtomic) ||
    !buyerAtomic(row.reservedAtomic) ||
    !buyerAtomic(row.remainingAtomic) ||
    BigInt(row.limitAtomic) -
      BigInt(row.spentAtomic) -
      BigInt(row.reservedAtomic) !==
      BigInt(row.remainingAtomic) ||
    typeof row.network !== 'string' ||
    !row.network ||
    row.network.length > BUYER_API_KEYS.MAX_BINDING ||
    typeof row.mint !== 'string' ||
    !BUYER_API.ADDRESS_PATTERN.test(row.mint) ||
    typeof row.paused !== 'boolean'
  )
    return buyerKeyFail();
  const read: BuyerKeySelfRead = {
    name: row.name,
    limitAtomic: row.limitAtomic,
    spentAtomic: row.spentAtomic,
    reservedAtomic: row.reservedAtomic,
    remainingAtomic: row.remainingAtomic,
    network: row.network,
    mint: row.mint,
    paused: row.paused,
  };
  if (Object.prototype.hasOwnProperty.call(row, 'expiresAt')) {
    if (
      typeof row.expiresAt !== 'number' ||
      !Number.isSafeInteger(row.expiresAt) ||
      row.expiresAt <= 0
    )
      return buyerKeyFail();
    read.expiresAt = row.expiresAt;
  }
  return read;
}
