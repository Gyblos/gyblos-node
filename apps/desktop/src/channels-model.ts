import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  BUYER_CHANNEL_STATES,
  BUYER_CHANNEL_USAGE,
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
  controlIdentifier,
  controlInteger,
  controlObject,
  controlRefundLost,
} from '@gyblos/protocol/control-validation';

export const DESKTOP_CHANNELS = {
  LIST_CHANNEL: 'desktop:channels-list',
  CLOSE_CHANNEL: 'desktop:channels-close',
  RETRY_CHANNEL: 'desktop:channels-retry',
  MAX_CHANNELS: BATCH_SESSION_DEFAULTS.maxSessions,
  MAX_ELSEWHERE: BATCH_SESSION_DEFAULTS.maxWalletChannels,
  NODE_ID_BYTES: 32,
} as const;
export const CHANNEL_SCAN = {
  JOURNAL: 'journal',
  REUSE: 'reuse',
  CHANGED: 'changed',
  USUAL: 'usual',
  FRESH: 'fresh',
} as const;
export type ChannelScan = (typeof CHANNEL_SCAN)[keyof typeof CHANNEL_SCAN];
export type ChannelRead = { scan: ChannelScan; shown: string | null };
export type DesktopChannel = {
  sellerNodeId: string;
  seller: string;
  channelId: string;
  state: BuyerChannelState;
  usedAtomic: string;
  depositAtomic: string;
  depositPending: boolean;
  refundSettled: boolean;
  expiresAt: number;
  returnsAtomic: string | null;
  refundLost?: true;
  withdrawDelaySeconds: number;
  legacy: boolean;
  withdrawRequested: boolean;
  models: string[];
  closedAt: number | null;
};
export type ElsewhereChannel = { channelId: string; heldAtomic: string };
export type DesktopChannelList = {
  channels: DesktopChannel[];
  elsewhere?: ElsewhereChannel[];
  wallet?: { payer: string; balanceAtomic: string } | null;
  solLamports: string | null;
  reused?: true;
  waits?: true;
  inferred?: true;
};
const KEYS = [
  'sellerNodeId',
  'seller',
  'channelId',
  'state',
  'usedAtomic',
  'depositAtomic',
  'depositPending',
  'refundSettled',
  'expiresAt',
  'returnsAtomic',
  'withdrawDelaySeconds',
  'legacy',
  'withdrawRequested',
  'models',
  'closedAt',
] as const;

function parseChannel(value: unknown): DesktopChannel {
  const lost = controlRefundLost(value);
  const row = controlObject(value, [...KEYS, ...lost.keys]);
  const state = Object.values(BUYER_CHANNEL_STATES).find(
    (item) => item === row.state,
  );
  const deposit = BigInt(controlAtomic(row.depositAtomic));
  const used = BigInt(controlAtomic(row.usedAtomic));
  const returns =
    row.returnsAtomic === null ? null : controlAtomic(row.returnsAtomic);
  const models = controlArray(row.models, BUYER_CHANNEL_USAGE.maxModels).map(
    controlIdentifier,
  );
  if (
    !state ||
    used > deposit ||
    (returns !== null &&
      state !== BUYER_CHANNEL_STATES.CLOSED &&
      BigInt(returns) > deposit) ||
    typeof row.legacy !== 'boolean' ||
    typeof row.depositPending !== 'boolean' ||
    typeof row.refundSettled !== 'boolean' ||
    typeof row.withdrawRequested !== 'boolean' ||
    new Set(models).size !== models.length
  )
    return controlFail();
  return {
    sellerNodeId: controlHex(row.sellerNodeId, DESKTOP_CHANNELS.NODE_ID_BYTES),
    seller: controlAddress(row.seller),
    channelId: row.channelId === '' ? '' : controlAddress(row.channelId),
    state,
    usedAtomic: String(used),
    depositAtomic: String(deposit),
    depositPending: row.depositPending,
    refundSettled: row.refundSettled,
    expiresAt: controlInteger(row.expiresAt),
    returnsAtomic: returns,
    ...lost.field,
    withdrawDelaySeconds: controlInteger(row.withdrawDelaySeconds),
    legacy: row.legacy,
    withdrawRequested: row.withdrawRequested,
    models,
    closedAt: row.closedAt === null ? null : controlInteger(row.closedAt, 1),
  };
}
function parseElsewhere({
  elsewhere,
  wallet,
}: Record<string, unknown>): Pick<DesktopChannelList, 'elsewhere' | 'wallet'> {
  try {
    const rows = controlArray(elsewhere, DESKTOP_CHANNELS.MAX_ELSEWHERE);
    const found = rows.map((item) => {
      const row = controlObject(item, ['channelId', 'heldAtomic']);
      return {
        channelId: controlAddress(row.channelId),
        heldAtomic: controlAtomic(row.heldAtomic),
      };
    });
    if (wallet === null) return { elsewhere: found, wallet };
    const read = controlObject(wallet, ['payer', 'balanceAtomic']);
    return {
      elsewhere: found,
      wallet: {
        payer: controlAddress(read.payer),
        balanceAtomic: controlAtomic(read.balanceAtomic),
      },
    };
  } catch {
    return {};
  }
}
export function parseDesktopChannels(
  value: unknown,
): DesktopChannelList | null {
  try {
    const read =
      value !== null &&
      typeof value === 'object' &&
      Object.hasOwn(value, 'elsewhere');
    const reused =
      value !== null && typeof value === 'object' && 'reused' in value;
    const list = controlObject(value, [
      'channels',
      'solLamports',
      ...(read ? ['elsewhere', 'wallet'] : []),
      ...(reused ? ['reused'] : []),
    ]);
    if (reused && list.reused !== true) return null;
    return {
      channels: controlArray(list.channels, DESKTOP_CHANNELS.MAX_CHANNELS).map(
        parseChannel,
      ),
      ...(read && parseElsewhere(list)),
      ...(reused && { reused }),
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
  | {
      outcome: typeof CHANNEL_CLOSE_OUTCOME.CLOSED;
      refundedAtomic: string | null;
      refundLost?: true;
    }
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
    const lost = controlRefundLost(value);
    const row = controlObject(value, [
      'outcome',
      'refundedAtomic',
      ...lost.keys,
    ]);
    return {
      outcome,
      refundedAtomic:
        row.refundedAtomic === null ? null : controlAtomic(row.refundedAtomic),
      ...lost.field,
    };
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
      list(read?: ChannelRead): Promise<DesktopChannelList | null>;
      close(nodeId: string): Promise<DesktopChannelClose | null>;
      retry(nodeId: string): Promise<boolean>;
    };
  }
}
