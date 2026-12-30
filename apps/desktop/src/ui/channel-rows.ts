import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import type { ChannelSettings } from '../channel-settings';
import type {
  DesktopChannel,
  DesktopChannelList,
  ElsewhereChannel,
} from '../channels-model';
import { usdcDigits } from '../funding/model';
import { DESKTOP_RECOVERY } from '../recovery/constants';
import { CHANNEL_COPY } from './channel-copy';
import { readBeside, type ShownBalance } from './read-beside';
import { TONE, type Tone } from './status-tone';
import { continueLimitShown, WHEN_EXHAUSTED_OPTIONS } from './when-exhausted';

export const CHANNEL_VIEW = {
  ...BUYER_CHANNEL_STATES,
  NEEDS_SOL: 'needs-sol',
  CLOSING: 'closing',
  NO_ANSWER: 'no-answer',
} as const;
export type ChannelView = (typeof CHANNEL_VIEW)[keyof typeof CHANNEL_VIEW];
export const CHANNEL_ROWS = {
  secondMs: 1000,
  minuteMs: 60_000,
  hourMinutes: 60,
  returnedVisibleMs: 86_400_000,
  pollMs: 10_000,
  unreadPollMaxMs: 300_000,
  preparedPollMs: 5000,
  preparedWatchMs: 60_000,
  openingTotalMs: 60_000,
  firstListMs: 3000,
  openingChecks: 30,
  openingStories: 8,
  unseenRefundMs:
    BATCH_SESSION_DEFAULTS.idleMs + 2 * BATCH_SESSION_DEFAULTS.expiredCheckMs,
  hexRadix: 16,
  hexDigits: 2,
} as const;
export const unreadPollMs = (misses: number): number =>
  Math.min(
    CHANNEL_ROWS.pollMs * 2 ** (misses - 1),
    CHANNEL_ROWS.unreadPollMaxMs,
  );
export type ChannelOverlay = {
  closing: ReadonlySet<string>;
  noAnswer: ReadonlyMap<string, number>;
};

const channelClosable = ({ state }: Pick<DesktopChannel, 'state'>) =>
  state === BUYER_CHANNEL_STATES.OPEN ||
  state === BUYER_CHANNEL_STATES.RECHARGING ||
  state === BUYER_CHANNEL_STATES.EXPIRING;

export const channelNeedsAction = (view: ChannelView, canCheck: boolean) =>
  (canCheck && view === CHANNEL_VIEW.OPENING) ||
  view === CHANNEL_VIEW.NEEDS_SOL ||
  view === CHANNEL_VIEW.OPEN ||
  view === CHANNEL_VIEW.RECHARGING ||
  view === CHANNEL_VIEW.EXPIRING;

export function openingMessage(
  original: Pick<DesktopChannel, 'sellerNodeId' | 'channelId'>,
  rows: readonly Pick<
    DesktopChannel,
    'sellerNodeId' | 'channelId' | 'state' | 'returnsAtomic'
  >[],
) {
  const current = rows.find(
    (row) =>
      row.sellerNodeId === original.sellerNodeId &&
      row.channelId === original.channelId,
  );
  if (current?.state === CHANNEL_VIEW.OPENING)
    return CHANNEL_COPY.openingPending;
  if (current && channelClosable(current)) return CHANNEL_COPY.openingReady;
  if (
    current?.state === CHANNEL_VIEW.CLOSED &&
    current.returnsAtomic &&
    BigInt(current.returnsAtomic) > 0n
  )
    return CHANNEL_COPY.openingReturned(current.returnsAtomic);
  return CHANNEL_COPY.unavailable;
}

export const channelFeeLamports = (
  row: Pick<DesktopChannel, 'withdrawRequested'>,
) =>
  String(
    (row.withdrawRequested
      ? DESKTOP_RECOVERY.CLOSE_TRANSACTIONS - 1
      : DESKTOP_RECOVERY.CLOSE_TRANSACTIONS) *
      DESKTOP_RECOVERY.LAMPORTS_PER_SIGNATURE,
  );

export function channelView(
  row: DesktopChannel,
  overlay: ChannelOverlay,
  solLamports: string | null,
): ChannelView {
  if (row.state === BUYER_CHANNEL_STATES.CLOSED) return row.state;
  if (overlay.closing.has(row.channelId) && channelClosable(row))
    return CHANNEL_VIEW.CLOSING;
  if (
    row.state === BUYER_CHANNEL_STATES.RETURNING &&
    solLamports !== null &&
    BigInt(solLamports) < BigInt(channelFeeLamports(row))
  )
    return CHANNEL_VIEW.NEEDS_SOL;
  if (overlay.noAnswer.has(row.channelId)) return CHANNEL_VIEW.NO_ANSWER;
  return row.state;
}

export const channelReturnsAtomic = (row: DesktopChannel) =>
  row.returnsAtomic ??
  String(BigInt(row.depositAtomic) - BigInt(row.usedAtomic));

const BUSY = new Set<ChannelView>([
  CHANNEL_VIEW.OPENING,
  CHANNEL_VIEW.RECHARGING,
  CHANNEL_VIEW.RETURNING,
  CHANNEL_VIEW.UNCERTAIN,
  CHANNEL_VIEW.CLOSING,
  CHANNEL_VIEW.NO_ANSWER,
]);

function tagText(view: ChannelView, returns: string, minutes: number) {
  const usdc = usdcDigits(returns) + ' USDC';
  return {
    [CHANNEL_VIEW.OPENING]: 'Opening',
    [CHANNEL_VIEW.OPEN]: 'Open',
    [CHANNEL_VIEW.RECHARGING]: 'Recharging',
    [CHANNEL_VIEW.EXPIRING]: 'Ends soon',
    [CHANNEL_VIEW.EXPIRED]: 'Returns ' + usdc + ' soon',
    [CHANNEL_VIEW.RETURNING]: 'Returning ' + usdc,
    [CHANNEL_VIEW.CLOSED]:
      BigInt(returns) > 0n ? 'Returned ' + usdc : 'Closed, all used',
    [CHANNEL_VIEW.UNCERTAIN]: 'Checking last payment',
    [CHANNEL_VIEW.NEEDS_SOL]: 'Needs SOL to return ' + usdc,
    [CHANNEL_VIEW.CLOSING]: 'Closing…',
    [CHANNEL_VIEW.NO_ANSWER]:
      'No answer, ' + usdc + ' back in about ' + minutes + ' min',
  }[view];
}

const TONES: Record<ChannelView, Tone> = {
  [CHANNEL_VIEW.OPENING]: TONE.INFO,
  [CHANNEL_VIEW.OPEN]: TONE.SUCCESS,
  [CHANNEL_VIEW.RECHARGING]: TONE.INFO,
  [CHANNEL_VIEW.EXPIRING]: TONE.WARNING,
  [CHANNEL_VIEW.EXPIRED]: TONE.NEUTRAL,
  [CHANNEL_VIEW.RETURNING]: TONE.INFO,
  [CHANNEL_VIEW.CLOSED]: TONE.NEUTRAL,
  [CHANNEL_VIEW.UNCERTAIN]: TONE.WARNING,
  [CHANNEL_VIEW.NEEDS_SOL]: TONE.WARNING,
  [CHANNEL_VIEW.CLOSING]: TONE.INFO,
  [CHANNEL_VIEW.NO_ANSWER]: TONE.INFO,
};

export function channelTag(
  row: DesktopChannel,
  view: ChannelView,
  minutes: number,
) {
  const returns = channelReturnsAtomic(row);
  return {
    tone: TONES[view],
    text:
      view === CHANNEL_VIEW.CLOSED && row.returnsAtomic === null
        ? row.refundLost
          ? CHANNEL_COPY.refundLost
          : CHANNEL_COPY.returnedUnknown
        : tagText(view, returns, minutes),
    busy: BUSY.has(view),
  };
}

function span(minutes: number) {
  return minutes >= CHANNEL_ROWS.hourMinutes
    ? Math.floor(minutes / CHANNEL_ROWS.hourMinutes) + ' h'
    : minutes + ' min';
}

const closedAt = (row: DesktopChannel) => row.closedAt ?? row.expiresAt;

export function channelEnds(row: DesktopChannel, now: number) {
  const ahead = Math.ceil((row.expiresAt - now) / CHANNEL_ROWS.minuteMs);
  const ago = Math.floor((now - row.expiresAt) / CHANNEL_ROWS.minuteMs);
  if (row.state === BUYER_CHANNEL_STATES.CLOSED) {
    const closed = Math.floor((now - closedAt(row)) / CHANNEL_ROWS.minuteMs);
    return closed > 0 ? 'Closed ' + span(closed) + ' ago' : 'Closed just now';
  }
  return ahead > 0 ? 'in ' + span(ahead) : 'Ended ' + span(ago) + ' ago';
}

export const visibleChannels = (rows: readonly DesktopChannel[], now: number) =>
  rows.filter(
    (row) =>
      row.state !== BUYER_CHANNEL_STATES.CLOSED ||
      now - closedAt(row) <= CHANNEL_ROWS.returnedVisibleMs,
  );

export const liveChannels = (rows: readonly DesktopChannel[]) =>
  rows.filter((row) => row.state !== BUYER_CHANNEL_STATES.CLOSED);

const unspentAtomic = (rows: readonly DesktopChannel[]) =>
  rows.reduce(
    (sum, row) => sum + BigInt(row.depositAtomic) - BigInt(row.usedAtomic),
    0n,
  );

export function openChannelsAtomic(rows: readonly DesktopChannel[]) {
  return unspentAtomic(landedChannels(rows));
}

type Elsewhere = readonly ElsewhereChannel[];
const elsewhereAtomic = (rows: Elsewhere) =>
  rows.reduce((sum, row) => sum + BigInt(row.heldAtomic), 0n);

type WalletChannels = Pick<DesktopChannelList, 'channels' | 'elsewhere'>;

export function walletChannelsAtomic({ channels, elsewhere }: WalletChannels) {
  return elsewhere
    ? openChannelsAtomic(channels) + elsewhereAtomic(elsewhere)
    : null;
}

export function openingChannelsAtomic(rows: readonly DesktopChannel[]) {
  return unspentAtomic(
    liveChannels(rows).filter(
      (row) => row.depositPending && !row.refundSettled,
    ),
  );
}

export function channelMoneyKey(list: DesktopChannelList | null) {
  if (!list) return null;
  const elsewhere = (list.elsewhere ?? []).map((row) =>
    [row.channelId, row.heldAtomic].join(':'),
  );
  return liveChannels(list.channels)
    .map((row) =>
      [
        row.channelId,
        row.depositAtomic,
        row.depositPending,
        row.refundSettled,
      ].join(':'),
    )
    .concat(elsewhere)
    .sort()
    .join(' ');
}

export function hasOpeningChannel(rows: readonly DesktopChannel[]) {
  return rows.some((row) => row.state === BUYER_CHANNEL_STATES.OPENING);
}

export const landedChannels = (rows: readonly DesktopChannel[]) =>
  liveChannels(rows).filter((row) => !row.depositPending && !row.refundSettled);

export function landedChannelsKey(rows: readonly DesktopChannel[]) {
  return landedChannels(rows)
    .map((row) => row.channelId)
    .sort()
    .join(' ');
}

export const channelReturning = (
  row: Pick<DesktopChannel, 'state' | 'depositPending' | 'refundSettled'>,
) =>
  !row.depositPending &&
  !row.refundSettled &&
  row.state !== BUYER_CHANNEL_STATES.OPENING &&
  !channelClosable(row);

export function channelHoldings(
  rows: readonly DesktopChannel[],
  elsewhere: Elsewhere = [],
) {
  const count = liveChannels(rows).length + elsewhere.length;
  return {
    count,
    held: usdcDigits(
      String(openChannelsAtomic(rows) + elsewhereAtomic(elsewhere)),
    ),
    channels: count === 1 ? '1 channel' : count + ' channels',
  };
}

function openingHoldings(
  rows: readonly DesktopChannel[],
  elsewhere: Elsewhere = [],
) {
  const atomic = openingChannelsAtomic(rows);
  if (atomic === 0n) return null;
  return {
    digits: usdcDigits(String(atomic)),
    only:
      !elsewhere.length &&
      liveChannels(rows).every((row) => row.depositPending),
  };
}

function channelMoney(
  rows: readonly DesktopChannel[],
  elsewhere: Elsewhere = [],
) {
  const held =
    channelHoldings(rows, elsewhere).held + CHANNEL_COPY.heldForSellers;
  const opening = openingHoldings(rows, elsewhere);
  if (!opening) return held;
  return opening.only
    ? opening.digits + CHANNEL_COPY.openingOnly
    : held + ', ' + opening.digits + CHANNEL_COPY.openingFigure;
}

export function channelSummary(rows: readonly DesktopChannel[], max: number) {
  const { count } = channelHoldings(rows);
  if (!count) return 'No open channels, up to ' + max + ' at once';
  return count + ' of ' + max + ' channels in use, ' + channelMoney(rows);
}

export function channelsOverview(
  rows: readonly DesktopChannel[],
  elsewhere: Elsewhere = [],
) {
  const { count, channels } = channelHoldings(rows, elsewhere);
  if (!count) return CHANNEL_COPY.noneOpen;
  return channels + ', ' + channelMoney(rows, elsewhere);
}

export function channelsOverviewView(
  list: DesktopChannelList | null,
  failed: boolean,
  funding: ShownBalance | null = null,
) {
  if (list?.waits || !readBeside(list, funding)) {
    const text = CHANNEL_COPY.checking;
    return { held: null, detail: text, row: text };
  }
  if (!list?.elsewhere) {
    const text =
      list || failed ? CHANNEL_COPY.unavailable : CHANNEL_COPY.checking;
    return { held: null, detail: text, row: text };
  }
  const { channels: rows, elsewhere } = list;
  const { held, channels } = channelHoldings(rows, elsewhere);
  const opening = openingHoldings(rows, elsewhere);
  const row = channelsOverview(rows, elsewhere);
  if (!opening) return { held, detail: channels, row };
  return opening.only
    ? {
        held: opening.digits + CHANNEL_COPY.openingFigure,
        detail: CHANNEL_COPY.openingOnlyDetail + channels,
        row,
      }
    : {
        held,
        detail: channels + ', ' + opening.digits + CHANNEL_COPY.openingMore,
        row,
      };
}

export async function sellerFingerprintHex(nodeId: string) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(nodeId),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(CHANNEL_ROWS.hexRadix).padStart(CHANNEL_ROWS.hexDigits, '0'),
  ).join('');
}

export function channelModels({ models }: Pick<DesktopChannel, 'models'>) {
  const [latest] = models;
  if (latest === undefined) return null;
  return {
    latest,
    more: models.length > 1 ? '+' + (models.length - 1) : '',
    names: models.join(', '),
  };
}

export function channelSettingsSummary(settings: ChannelSettings | undefined) {
  const title = WHEN_EXHAUSTED_OPTIONS.find(
    (option) => option.value === settings?.whenExhausted,
  )?.title;
  if (!settings || !title) return undefined;
  const parts = ['Up to ' + settings.maxChannels + ' at once', title];
  const limitAtomic = continueLimitShown(settings.continueBudgetAtomic);
  if (settings.whenExhausted === CHANNEL_WHEN_EXHAUSTED.CONTINUE && limitAtomic)
    parts.push(usdcDigits(limitAtomic) + ' USDC continue limit');
  return [...parts, 'managed in Settings'].join(', ');
}
