import { RESPONSE_COST_KIND, RESPONSE_COST_UNIT } from './constants';
import { usdcMint } from './network/model';
import type { ResponseCost } from './response-metrics';
import { x402Amount, type X402Record } from './x402-model';

export function chargeCost(
  {
    chargeAtomic,
    sessionApproval,
  }: Pick<X402Record, 'chargeAtomic' | 'sessionApproval'>,
  policy: Pick<X402Record['policy'], 'mint'>,
): ResponseCost {
  return {
    amount: x402Amount(chargeAtomic, policy),
    unit: usdcMint(policy.mint)
      ? RESPONSE_COST_UNIT.USDC
      : RESPONSE_COST_UNIT.ATOMIC,
    kind: sessionApproval
      ? RESPONSE_COST_KIND.RECORDED
      : RESPONSE_COST_KIND.SETTLED,
  };
}

export function recordedCost(
  messageId: string,
  records: readonly X402Record[] = [],
) {
  const record = records.find((item) => item.id + '-assistant' === messageId);
  return record && !record.free ? chargeCost(record, record.policy) : null;
}
