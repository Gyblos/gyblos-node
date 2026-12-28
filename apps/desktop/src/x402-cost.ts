import { RESPONSE_COST_KIND, RESPONSE_COST_UNIT } from './constants';
import { usdcMint } from './network/model';
import type { ResponseCost } from './response-metrics';
import { x402Amount, type X402Record } from './x402-model';

export const chargeStatus = ({
  free,
  transaction,
}: Pick<X402Record, 'free' | 'transaction'>) =>
  free ? 'Free' : transaction ? 'Confirmed' : 'Channel approval';

export function chargeCost(
  {
    chargeAtomic,
    free,
    sessionApproval,
    transaction,
  }: Pick<
    X402Record,
    'chargeAtomic' | 'free' | 'sessionApproval' | 'transaction'
  >,
  policy: Pick<X402Record['policy'], 'mint'>,
): ResponseCost {
  const nothingOwed = chargeAtomic === '0' && !sessionApproval;
  return {
    amount: x402Amount(chargeAtomic, policy),
    unit: usdcMint(policy.mint)
      ? RESPONSE_COST_UNIT.USDC
      : RESPONSE_COST_UNIT.ATOMIC,
    kind:
      free || transaction || nothingOwed
        ? RESPONSE_COST_KIND.SETTLED
        : RESPONSE_COST_KIND.RECORDED,
  };
}
