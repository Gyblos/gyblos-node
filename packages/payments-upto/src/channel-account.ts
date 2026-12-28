import { address } from '@solana/kit';
import { discoverChannelsByRentPayer } from '@x402/svm';
import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';

export async function channelIn(
  account: { owner: string; data: readonly [string, string] },
  channelId: string,
  terms: Pick<PaymentSessionTerms, 'network' | 'feePayer'>,
) {
  const [found] = await discoverChannelsByRentPayer(
    {
      getProgramAccounts: async () => [
        {
          pubkey: address(channelId),
          account: {
            owner: address(account.owner),
            data: [account.data[0], 'base64'],
          },
        },
      ],
    },
    terms.network,
    terms.feePayer,
  );
  return found?.channelId === channelId ? found.channel : undefined;
}

export type FoundChannel = NonNullable<Awaited<ReturnType<typeof channelIn>>>;

export const graceEndsAt = ({
  closureStartedAt,
  gracePeriod,
}: Pick<FoundChannel, 'closureStartedAt' | 'gracePeriod'>) =>
  (Number(closureStartedAt) + gracePeriod) *
  BATCH_SESSION_DEFAULTS.millisecondsPerSecond;

export function settledForGood(
  { status, graceEnds }: { status: number; graceEnds?: number },
  now: number,
) {
  const { CLOSING, SEALED } = UPTO_CHANNEL_ACCOUNT.statuses;
  return (
    status === SEALED ||
    (status === CLOSING && graceEnds !== undefined && now >= graceEnds)
  );
}
