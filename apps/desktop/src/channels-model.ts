import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  BUYER_CHANNEL_STATES,
  type BuyerChannelState,
} from '@gyblos/node/constants';
import {
  CHANNEL_CLOSE_FAILURES,
  type ChannelCloseFailure,
} from '@gyblos/protocol/buyer-api';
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
  CLOSE_CHANNEL: 'desktop:channels-close',
  RETRY_CHANNEL: 'desktop:channels-retry',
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
  withdrawRequested: boolean;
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
  'withdrawRequested',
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
    typeof row.legacy !== 'boolean' ||
    typeof row.withdrawRequested !== 'boolean'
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
    withdrawRequested: row.withdrawRequested,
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
export const CHANNEL_CLOSE_OUTCOME = {
  CLOSED: 'closed',
  NO_ANSWER: 'no-answer',
  NOT_RUNNING: 'not-running',
  FAILED: 'failed',
} as const;
export type DesktopChannelClose =
  | { outcome: typeof CHANNEL_CLOSE_OUTCOME.CLOSED; refundedAtomic: string }
  | {
      outcome: typeof CHANNEL_CLOSE_OUTCOME.NO_ANSWER;
      withdrawDelaySeconds: number;
    }
  | { outcome: typeof CHANNEL_CLOSE_OUTCOME.NOT_RUNNING }
  | { outcome: typeof CHANNEL_CLOSE_OUTCOME.FAILED; code: ChannelCloseFailure };
function parseClose(value: unknown): DesktopChannelClose {
  const outcome =
    value !== null && typeof value === 'object' && 'outcome' in value
      ? value.outcome
      : undefined;
  if (outcome === CHANNEL_CLOSE_OUTCOME.CLOSED) {
    const row = controlObject(value, ['outcome', 'refundedAtomic']);
    return { outcome, refundedAtomic: controlAtomic(row.refundedAtomic) };
  }
  if (outcome === CHANNEL_CLOSE_OUTCOME.NO_ANSWER) {
    const row = controlObject(value, ['outcome', 'withdrawDelaySeconds']);
    return {
      outcome,
      withdrawDelaySeconds: controlInteger(row.withdrawDelaySeconds),
    };
  }
  if (outcome === CHANNEL_CLOSE_OUTCOME.NOT_RUNNING) {
    controlObject(value, ['outcome']);
    return { outcome };
  }
  const row = controlObject(value, ['outcome', 'code']);
  const code = CHANNEL_CLOSE_FAILURES.find((item) => item === row.code);
  if (outcome !== CHANNEL_CLOSE_OUTCOME.FAILED || !code) return controlFail();
  return { outcome, code };
}
export function parseDesktopChannelClose(
  value: unknown,
): DesktopChannelClose | null {
  try {
    return parseClose(value);
  } catch {
    return null;
  }
}
declare global {
  interface Window {
    desktopChannels?: {
      list(): Promise<DesktopChannelList | null>;
      close(nodeId: string): Promise<DesktopChannelClose | null>;
      retry(nodeId: string): Promise<boolean>;
    };
  }
}
