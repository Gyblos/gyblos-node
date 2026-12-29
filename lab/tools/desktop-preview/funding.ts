import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import { DEVNET, MAINNET } from '@gyblos/config/network';
import { MAINNET_PILOT_MAX_USDC_ATOMIC } from '@gyblos/core/constants';
import type {
  DesktopChannel,
  DesktopChannelList,
} from '@gyblos/desktop/channels-model';
import type { X402Result } from '@gyblos/desktop/x402-model';
import {
  BUYER_CHANNEL_STATES,
  BUYER_POOL_REFUSAL,
} from '@gyblos/node/constants';
import { usdcToAtomic } from '@gyblos/node/node-config-price';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  PREVIEW,
  PREVIEW_CHANNEL_LIMIT,
  PREVIEW_CHANNEL_LIMIT_STATE,
  PREVIEW_CHANNEL_LIST,
  PREVIEW_CHANNELS,
  PREVIEW_CONTINUE,
  PREVIEW_EXHAUSTED,
  PREVIEW_EXHAUSTED_STATE,
  PREVIEW_FAILURE,
  PREVIEW_FUNDING,
  PREVIEW_POOL,
  PREVIEW_QUERY,
  PREVIEW_REFRESH,
  PREVIEW_SHORT_WALLET,
  type PreviewExhausted,
  type PreviewExhaustedChoice,
} from './constants';
import { PREVIEW_MONEY_TURN, previewMoneyTurn } from './money-messages';

declare global {
  interface Window {
    previewFunds?: {
      atomic: number;
      open: boolean;
      channelOpen?: boolean;
      host?: 'chat' | 'payments';
    };
  }
}

export function previewChannelDepositAtomic(query: URLSearchParams) {
  const deposit = query.get(PREVIEW_CHANNELS.DEPOSIT);
  if (!deposit) return BUYER_SESSION_DEFAULT_POLICY.depositAtomic;
  try {
    return String(usdcToAtomic(deposit));
  } catch {
    return BUYER_SESSION_DEFAULT_POLICY.depositAtomic;
  }
}

export function previewContinueAtomic(query: URLSearchParams) {
  const unset =
    query.get('review') === PREVIEW_FAILURE.CONTINUE_LIMIT
      ? String(PREVIEW_CONTINUE.REACHED_ATOMIC)
      : null;
  const limit = query.get(PREVIEW_CONTINUE.QUERY);
  if (!limit) return unset;
  try {
    return String(usdcToAtomic(limit));
  } catch {
    return unset;
  }
}

export function previewMaxChannels(query: URLSearchParams) {
  const count = Number(query.get(PREVIEW_POOL.MAX_QUERY));
  return Number.isInteger(count) &&
    count >= 1 &&
    count <= PREVIEW_POOL.MAX_LIMIT
    ? count
    : PREVIEW_POOL.MAX_DEFAULT;
}

export function previewExhaustedAfterLimit(
  exhausted: PreviewExhausted | undefined,
  nextAtomic: string,
): PreviewExhausted | undefined {
  if (!exhausted || exhausted.limit === undefined) return exhausted;
  const next = BigInt(nextAtomic);
  const limit = BigInt(exhausted.limit);
  if (exhausted.state === PREVIEW_EXHAUSTED_STATE.LIMIT && next > limit)
    return { ...exhausted, state: PREVIEW_EXHAUSTED_STATE.CONTINUED };
  if (exhausted.state === PREVIEW_EXHAUSTED_STATE.CONTINUED && next <= limit)
    return { ...exhausted, state: PREVIEW_EXHAUSTED_STATE.LIMIT };
  return exhausted;
}

export function previewExhaustedFixture(
  query: URLSearchParams,
  seller: string,
) {
  const review = query.get('review');
  const state =
    review === PREVIEW_FAILURE.CONTINUED
      ? PREVIEW_EXHAUSTED_STATE.CONTINUED
      : review === PREVIEW_FAILURE.CONTINUE_LIMIT
        ? PREVIEW_EXHAUSTED_STATE.LIMIT
        : review === PREVIEW_FAILURE.STOP_CURRENT_CHANNEL
          ? PREVIEW_EXHAUSTED_STATE.STOP
          : null;
  if (!state) return;
  const limit =
    state === PREVIEW_EXHAUSTED_STATE.LIMIT
      ? previewContinueAtomic(query)
      : undefined;
  Object.assign(window, { previewExhausted: { state, seller, limit } });
}

export function previewExhaustedDefault(
  query: URLSearchParams,
): PreviewExhaustedChoice | null {
  const review = query.get('review');
  if (review === PREVIEW_FAILURE.STOP_CURRENT_CHANNEL)
    return PREVIEW_EXHAUSTED.STOP;
  if (
    review === PREVIEW_FAILURE.CONTINUE_LIMIT ||
    review === PREVIEW_FAILURE.CONTINUED
  )
    return PREVIEW_EXHAUSTED.CONTINUE;
  return null;
}

export function previewExhaustedSendGate(
  request: Record<string, unknown>,
): Pick<X402Result, 'error' | 'failureReason'> | null {
  if (!window.previewExhausted) return null;
  if (window.previewExhausted.state === PREVIEW_EXHAUSTED_STATE.CONTINUED)
    return null;
  if (window.previewFunds?.channelOpen === true) return null;
  if (typeof request.offerId !== 'string') return null;
  return {
    error: 'This channel cannot continue with the current setting.',
    failureReason: SESSION_CODES.REPLACEMENT_REQUIRED,
  };
}

export function previewShortWalletSendGate(
  query: URLSearchParams,
  request: Record<string, unknown>,
): Pick<X402Result, 'error' | 'failureReason'> | null {
  if (typeof request.offerId !== 'string') return null;
  if (window.previewFunds?.channelOpen === true) return null;
  const required = BigInt(
    window.previewSettings?.channelDepositAtomic ??
      previewChannelDepositAtomic(query),
  );
  if (BigInt(window.previewFunds?.atomic ?? 0) < required)
    return {
      error: 'Not enough USDC to open a channel.',
      failureReason: PAID_EXECUTION_CODES.PEER,
    };
  const automatic =
    window.previewSettings?.automaticChannels ??
    query.get(PREVIEW_CHANNELS.QUERY) !== PREVIEW_CHANNELS.OFF;
  if (!automatic)
    return {
      error: 'A payment channel is needed before this request can be sent.',
      failureReason: SESSION_CODES.REPLACEMENT_REQUIRED,
    };
  return null;
}

export function previewFundingAtomic(mode: string | null) {
  if (mode === PREVIEW_FUNDING.READY || mode === PREVIEW_FUNDING.CHECKING)
    return PREVIEW_FUNDING.READY_ATOMIC;
  if (mode === PREVIEW_FUNDING.UNDER) return PREVIEW_FUNDING.UNDER_ATOMIC;
  if (mode === PREVIEW_FUNDING.CAP)
    return Number(MAINNET_PILOT_MAX_USDC_ATOMIC);
  return 0;
}

export function previewMainnet() {
  const query = new URLSearchParams(location.search);
  return !(
    query.get(PREVIEW_QUERY.DEVELOPER) === PREVIEW_QUERY.DEVELOPER_ON &&
    query.get(PREVIEW_QUERY.NETWORK) === PREVIEW_QUERY.NETWORK_TESTNET
  );
}

export function previewShortWalletFixture(
  query: URLSearchParams,
  payer: string,
  seller: string,
) {
  if (query.get('review') !== PREVIEW_FAILURE.SHORT_WALLET) return;
  const refresh = query.get(PREVIEW_REFRESH.QUERY);
  Object.assign(window, {
    previewFunds: {
      atomic:
        refresh === PREVIEW_REFRESH.ENOUGH
          ? PREVIEW_FUNDING.READY_ATOMIC
          : PREVIEW_SHORT_WALLET.BALANCE_ATOMIC,
      open: false,
      channelOpen: false,
    },
    previewShortWallet: {
      balanceAtomic: String(PREVIEW_SHORT_WALLET.BALANCE_ATOMIC),
      network: previewMainnet() ? 'mainnet' : 'devnet',
      address: payer,
      seller,
    },
  });
}

const PREVIEW_LIMIT_STATE_BY_REVIEW: Record<
  string,
  (typeof PREVIEW_CHANNEL_LIMIT_STATE)[keyof typeof PREVIEW_CHANNEL_LIMIT_STATE]
> = {
  [PREVIEW_CHANNEL_LIMIT.LIMIT]: PREVIEW_CHANNEL_LIMIT_STATE.LIMIT,
  [PREVIEW_CHANNEL_LIMIT.OPENING]: PREVIEW_CHANNEL_LIMIT_STATE.OPENING,
  [PREVIEW_CHANNEL_LIMIT.PENDING]: PREVIEW_CHANNEL_LIMIT_STATE.PENDING,
  [PREVIEW_CHANNEL_LIMIT.SELLER_CHANNEL]:
    PREVIEW_CHANNEL_LIMIT_STATE.SELLER_CHANNEL,
  [PREVIEW_CHANNEL_LIMIT.NEUTRAL]: PREVIEW_CHANNEL_LIMIT_STATE.NEUTRAL,
};
export function previewChannelLimitFixture(query: URLSearchParams) {
  const review = query.get(PREVIEW_CHANNEL_LIMIT.QUERY);
  const state = review ? PREVIEW_LIMIT_STATE_BY_REVIEW[review] : undefined;
  if (!state) return;
  Object.assign(window, {
    previewChannelLimit: {
      state,
      committedAtomic: PREVIEW_CHANNEL_LIMIT.COMMITTED_ATOMIC,
    },
  });
}

export function previewChannelLimitReviewed(query: URLSearchParams) {
  const review = query.get(PREVIEW_CHANNEL_LIMIT.QUERY);
  return (
    review === PREVIEW_CHANNEL_LIMIT.LIMIT ||
    review === PREVIEW_CHANNEL_LIMIT.OPENING
  );
}

export function previewChannelBudgetAtomic(query: URLSearchParams) {
  return query.get(PREVIEW_CONTINUE.QUERY)
    ? previewContinueAtomic(query)
    : String(PREVIEW_CHANNEL_LIMIT.LIMIT_ATOMIC);
}

export function previewPoolLimit(
  query: URLSearchParams,
  continueAtomic: string | null,
) {
  const fixture = window.previewChannelLimit;
  if (!fixture) return null;
  if (fixture.state === PREVIEW_CHANNEL_LIMIT_STATE.LIMIT) {
    const saved = continueAtomic ?? previewContinueAtomic(query);
    if (saved === null) return null;
    const limit = BigInt(saved);
    const deposit = BigInt(
      window.previewSettings?.channelDepositAtomic ??
        previewChannelDepositAtomic(query),
    );
    return limit - BigInt(fixture.committedAtomic) < deposit
      ? {
          poolLimited: true as const,
          poolRefusal: BUYER_POOL_REFUSAL.LIMIT,
          poolCommittedAtomic: String(fixture.committedAtomic),
        }
      : null;
  }
  if (fixture.state === PREVIEW_CHANNEL_LIMIT_STATE.SELLER_CHANNEL)
    return {
      poolLimited: true as const,
      poolRefusal: BUYER_POOL_REFUSAL.SELLER_CHANNEL,
    };
  if (fixture.state === PREVIEW_CHANNEL_LIMIT_STATE.NEUTRAL)
    return { poolLimited: true as const };
  return {
    poolLimited: true as const,
    poolRefusal: BUYER_POOL_REFUSAL.PENDING,
  };
}

function previewChannel(
  state: (typeof BUYER_CHANNEL_STATES)[keyof typeof BUYER_CHANNEL_STATES],
  usedAtomic = '0',
): DesktopChannel {
  return {
    sellerNodeId: PREVIEW_CHANNEL_LIST.NODE_ID,
    seller: PREVIEW_CHANNEL_LIST.SELLER,
    channelId: PREVIEW_CHANNEL_LIST.CHANNEL_ID,
    state,
    usedAtomic,
    depositAtomic: PREVIEW_CHANNEL_LIST.DEPOSIT_ATOMIC,
    depositPending: state === BUYER_CHANNEL_STATES.OPENING,
    refundSettled: false,
    expiresAt: Date.now() + PREVIEW_CHANNEL_LIST.EXPIRES_IN_MS,
    returnsAtomic: null,
    withdrawDelaySeconds: 0,
    legacy: false,
    withdrawRequested: false,
    models: [],
    closedAt: null,
  };
}

function poolChannels(pool: string | null) {
  const opening = previewChannel(BUYER_CHANNEL_STATES.OPENING);
  if (pool === PREVIEW_POOL.OPENING)
    return [
      opening,
      {
        ...opening,
        channelId: PREVIEW_CHANNEL_LIST.SELLER,
        depositAtomic: PREVIEW_CHANNEL_LIST.SMALL_DEPOSIT_ATOMIC,
      },
    ];
  const open = previewChannel(
    BUYER_CHANNEL_STATES.OPEN,
    pool === PREVIEW_POOL.MIXED ? PREVIEW_CHANNEL_LIST.USED_ATOMIC : undefined,
  );
  return pool === PREVIEW_POOL.MIXED
    ? [open, { ...opening, channelId: PREVIEW_CHANNEL_LIST.SELLER }]
    : [open];
}

export function previewChannelList(
  query: URLSearchParams,
): DesktopChannelList | null {
  if (query.get(PREVIEW_CHANNELS.QUERY) === PREVIEW_CHANNELS.UNKNOWN)
    return null;
  const review = query.get(PREVIEW_CHANNEL_LIMIT.QUERY);
  const channels =
    review === PREVIEW_CHANNEL_LIMIT.LIMIT
      ? [
          previewChannel(BUYER_CHANNEL_STATES.OPEN),
          previewChannel(
            BUYER_CHANNEL_STATES.OPEN,
            String(PREVIEW_CHANNEL_LIMIT.USED_ATOMIC),
          ),
        ]
      : review === PREVIEW_CHANNEL_LIMIT.OPENING
        ? [
            previewChannel(BUYER_CHANNEL_STATES.OPENING),
            previewChannel(BUYER_CHANNEL_STATES.OPEN),
          ]
        : previewMoneyTurn(query) === PREVIEW_MONEY_TURN.UNCONFIRMED ||
            previewMoneyTurn(query) === PREVIEW_MONEY_TURN.NOT_PREPARED
          ? [previewChannel(BUYER_CHANNEL_STATES.OPENING)]
          : poolChannels(query.get(PREVIEW_POOL.QUERY));
  return {
    channels,
    elsewhere: [],
    solLamports: PREVIEW_CHANNEL_LIST.SOL_LAMPORTS,
  };
}

export function previewChannelsBridge() {
  return {
    list: async () => previewChannelList(new URLSearchParams(location.search)),
    close: async () => null,
    retry: async () => false,
  };
}

export function previewFunding(
  payer: string,
  continueAtomic: () => string | null = () => null,
) {
  previewChannelLimitFixture(new URLSearchParams(location.search));
  return {
    balance: async () => {
      const query = new URLSearchParams(location.search);
      const mode = query.get('funding');
      if (mode === PREVIEW_FUNDING.CHECKING) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, PREVIEW.balanceCheckDelayMs);
        });
      }
      return {
        network: previewMainnet() ? MAINNET : DEVNET,
        payer,
        balanceAtomic:
          mode === PREVIEW_FUNDING.UNKNOWN
            ? null
            : String(window.previewFunds?.atomic ?? previewFundingAtomic(mode)),
        faucetAvailable: !previewMainnet(),
        channelRemainingAtomic: null,
        ...previewPoolLimit(query, continueAtomic()),
      };
    },
    copyAddress: async (current: string) => {
      if (current !== payer) return false;
      await navigator.clipboard.writeText(payer);
      return true;
    },
    openFaucet: async () => false,
    prepareChannel: async () => false,
  };
}
