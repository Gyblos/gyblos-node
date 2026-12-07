import type { ObserveChannel } from '@gyblos/buyer/channel-eligibility';
import {
  BATCH_CHANNEL_STATUS,
  type BatchStoredSession,
} from '@gyblos/payments-upto/batch-session';
import type { SessionSettlement } from '@gyblos/protocol/payment-session';

export function retireChannelAsAdvanced(host: {
  finance: {
    observeChannel: ObserveChannel;
    settled: Map<string, SessionSettlement>;
  };
}) {
  const advanced = new Set<string>();
  const original = host.finance.observeChannel;
  host.finance.observeChannel = async (...args) =>
    advanced.has(args[2]) ? BATCH_CHANNEL_STATUS.ADVANCED : original(...args);
  return (stored: BatchStoredSession) => {
    const { channelId, cumulativeAtomic } = stored.snapshot;
    advanced.add(channelId);
    host.finance.settled.set(channelId, {
      channelId,
      chargedAtomic: cumulativeAtomic,
      refundedAtomic: String(
        BigInt(stored.terms.depositAtomic) - BigInt(cumulativeAtomic),
      ),
      transaction: 'syntheticConfirmedClose',
    });
    return stored;
  };
}
