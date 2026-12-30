import { chargeUsageV2 } from '@gyblos/core/pricing-v2';
import {
  batchFail,
  type BatchExecutionRequest,
} from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { cacheUsageEnabled } from '@gyblos/protocol/pricing-v2';
import type { SessionCheckpoint } from '@gyblos/protocol/session-blocks';

export function blockCharge(
  request: BatchExecutionRequest,
  usage: SessionCheckpoint['usage'],
  terminal: boolean,
) {
  const { prices } = request.quote.offer;
  const negotiated = cacheUsageEnabled(request.quote.offer);
  const minimumInput = prices.cachedInputAtomicPerMtok;
  if (usage.cachedInputTokens !== undefined && (!terminal || !negotiated))
    return batchFail(SESSION_CODES.UNVERIFIED);
  if (!usage.outputTokens) return '0';
  const rates =
    !terminal && negotiated && minimumInput !== undefined
      ? { ...prices, inputAtomicPerMtok: minimumInput }
      : prices;
  return String(chargeUsageV2(usage, rates));
}
