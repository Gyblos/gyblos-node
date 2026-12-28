import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type SessionVoucher,
} from '@gyblos/protocol/payment-session';

import type { BatchRecord } from './batch-session-types';

const repeated = (channels: readonly string[]) =>
  new Set(
    channels.filter(
      (channelId, index) =>
        channelId !== '' && channels.indexOf(channelId) !== index,
    ),
  );

export function requireUnclaimed(
  others: readonly BatchRecord[],
  channelId: string,
) {
  if (others.some((record) => record.channelId === channelId))
    sessionFail(SESSION_CODES.BINDING);
}

export function highestVoucher(
  vouchers: readonly (SessionVoucher | null | undefined)[],
  channelId: string,
) {
  let highest: SessionVoucher | undefined;
  for (const voucher of vouchers)
    if (
      voucher?.channelId === channelId &&
      (!highest ||
        BigInt(voucher.maxClaimableAmount) > BigInt(highest.maxClaimableAmount))
    )
      highest = voucher;
  return highest;
}

export function sharedChannels(records: readonly BatchRecord[]) {
  return {
    named: repeated(records.map(({ channelId }) => channelId)),
    active: repeated(
      records.map(({ channelId, state }) =>
        state === SESSION_STATES.OPEN || state === SESSION_STATES.CLOSING
          ? channelId
          : '',
      ),
    ),
  };
}
