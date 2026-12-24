import type { WalletBalanceShortfall } from '@gyblos/node/buyer-paid-error';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

const atomic = (value: unknown): value is string =>
  typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value);

const REASON = /^[^\p{Cc}\p{Cf}]{1,600}$/u;

export interface ShortfallFields {
  reason?: string;
  neverSent?: boolean;
  uncharged?: boolean;
  wallet?: WalletBalanceShortfall;
}

export function walletShortfallFields(
  error: Record<string, unknown>,
): ShortfallFields {
  const result: ShortfallFields = {};
  const { code, message } = error;
  if (typeof message === 'string' && message !== code && REASON.test(message))
    result.reason = message;
  if (error[BUYER_API.NEVER_SENT_FIELD] === true) result.neverSent = true;
  if (error[BUYER_API.UNCHARGED_FIELD] === true) result.uncharged = true;
  if (error.code === PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE) {
    const { required_atomic, balance_atomic, network, mint, deposit_address } =
      error;
    if (
      atomic(required_atomic) &&
      atomic(balance_atomic) &&
      typeof network === 'string' &&
      typeof mint === 'string' &&
      typeof deposit_address === 'string'
    )
      result.wallet = {
        required_atomic,
        balance_atomic,
        network,
        mint,
        deposit_address,
      };
  }
  return result;
}
