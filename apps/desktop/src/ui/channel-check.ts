import { isChannelBlocker } from '@gyblos/protocol/buyer-api';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { CHAT_FAILURE, type ChatFailureReason } from '../constants';
import {
  autoFundingAvailable,
  fundedByIdle,
  FUNDING,
  pinnedFundingNotice,
  type BuyerFunding,
} from '../funding/model';
import { NEVER_SENT_REASON } from '../never-sent';
import { SEND_CHECK } from './constants';
import type { PendingPayment } from './pending-payment';
import type { X402View } from './useX402';

export type ChannelRefusal = { notice: string; reason: ChatFailureReason };
type Buyer = Pick<X402View['state'], 'policy' | 'channels'>;

function refusal(
  funding: BuyerFunding | null,
  { policy, channels }: Buyer,
): ChannelRefusal | undefined {
  const notice = pinnedFundingNotice(funding, policy, channels);
  if (!notice) return undefined;
  const blocker = funding?.channelBlocker;
  if (blocker === BUYER_KEY_CODES.REVIEW)
    return { notice, reason: CHAT_FAILURE.KEY_REVIEW_NOT_SENT };
  if (isChannelBlocker(blocker)) return { notice, reason: blocker };
  const available =
    policy && funding && autoFundingAvailable(policy, [fundedByIdle(funding)]);
  if (available === false) return { notice, reason: CHAT_FAILURE.WALLET_SHORT };
  if (available === FUNDING.channelLimit || blocker)
    return { notice, reason: NEVER_SENT_REASON.LIMIT };
  return { notice, reason: SESSION_CODES.STATUS_UNKNOWN };
}

export async function channelRefusal(
  observe: () => Promise<BuyerFunding | null>,
  buyer: Buyer,
  { live, stopped }: PendingPayment,
) {
  for (const retryMs of [...SEND_CHECK.retryMs, undefined]) {
    const funding = await Promise.race([observe(), stopped]);
    if (funding === undefined || !live()) return undefined;
    const refused = refusal(funding, buyer);
    if (
      refused?.reason !== SESSION_CODES.STATUS_UNKNOWN ||
      retryMs === undefined
    )
      return refused;
    await Promise.race([
      new Promise((resolve) => setTimeout(resolve, retryMs)),
      stopped,
    ]);
  }
  return undefined;
}
