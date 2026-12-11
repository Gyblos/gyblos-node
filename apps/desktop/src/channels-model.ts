import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  BUYER_CHANNEL_STATES,
  type BuyerChannelState,
} from '@gyblos/node/constants';
import {
  controlAddress,
  controlArray,
  controlAtomic,
  controlFail,
  controlHex,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';

export const DESKTOP_CHANNELS = {
  LIST_CHANNEL: 'desktop:channels-list',
  MAX_CHANNELS: BATCH_SESSION_DEFAULTS.maxSessions,
  NODE_ID_BYTES: 32,
} as const;
export type DesktopChannel = {
  sellerNodeId: string;
  seller: string;
  channelId: string;
  state: BuyerChannelState;
  usedAtomic: string;
  depositAtomic: string;
  expiresAt: number;
  returnsAtomic: string | null;
  withdrawDelaySeconds: number;
  legacy: boolean;
};
export type DesktopChannelList = {
  channels: DesktopChannel[];
  solLamports: string | null;
};
const KEYS = [
  'sellerNodeId',
  'seller',
  'channelId',
  'state',
  'usedAtomic',
  'depositAtomic',
  'expiresAt',
  'returnsAtomic',
  'withdrawDelaySeconds',
  'legacy',
] as const;

function parseChannel(value: unknown): DesktopChannel {
  const row = controlObject(value, KEYS);
  const state = Object.values(BUYER_CHANNEL_STATES).find(
    (item) => item === row.state,
  );
  const deposit = BigInt(controlAtomic(row.depositAtomic));
  const used = BigInt(controlAtomic(row.usedAtomic));
  const returns =
    row.returnsAtomic === null ? null : controlAtomic(row.returnsAtomic);
  if (
    !state ||
    used > deposit ||
    (returns !== null && BigInt(returns) > deposit) ||
    typeof row.legacy !== 'boolean'
  )
    return controlFail();
  return {
    sellerNodeId: controlHex(row.sellerNodeId, DESKTOP_CHANNELS.NODE_ID_BYTES),
    seller: controlAddress(row.seller),
    channelId: row.channelId === '' ? '' : controlAddress(row.channelId),
    state,
    usedAtomic: String(used),
    depositAtomic: String(deposit),
    expiresAt: controlInteger(row.expiresAt),
    returnsAtomic: returns,
    withdrawDelaySeconds: controlInteger(row.withdrawDelaySeconds),
    legacy: row.legacy,
  };
}
export function parseDesktopChannels(
  value: unknown,
): DesktopChannelList | null {
  try {
    const list = controlObject(value, ['channels', 'solLamports']);
    return {
      channels: controlArray(list.channels, DESKTOP_CHANNELS.MAX_CHANNELS).map(
        parseChannel,
      ),
      solLamports:
        list.solLamports === null ? null : controlAtomic(list.solLamports),
    };
  } catch {
    return null;
  }
}
declare global {
  interface Window {
    desktopChannels?: { list(): Promise<DesktopChannelList | null> };
  }
}
