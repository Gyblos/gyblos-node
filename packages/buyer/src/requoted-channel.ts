import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { UnsentChannelLimitError } from '@gyblos/node/session-policy';
import type {
  PaidChannelBlocker,
  PaidChannelEligibility,
} from '@gyblos/protocol/buyer-api';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

export function requotedChannel(
  result: PaidChannelEligibility,
): PaidChannelEligibility {
  if (result.blocker !== null) return result;
  if (
    result.channelId === undefined ||
    result.renewalDepositAtomic !== undefined
  )
    return {
      blocker: SESSION_CODES.REPLACEMENT_REQUIRED,
      channelRemainingAtomic: null,
    };
  return result;
}

export function channelRefusal(
  blocker: Exclude<PaidChannelBlocker, typeof BUYER_KEY_CODES.REVIEW>,
  nodeId: string,
) {
  return blocker === SESSION_CODES.LIMIT
    ? new UnsentChannelLimitError(nodeId)
    : new UnsentSellerChoiceError(blocker, nodeId);
}
