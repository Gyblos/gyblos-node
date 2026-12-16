import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import { DEVNET, MAINNET } from '@gyblos/config/network';
import { MAINNET_PILOT_MAX_USDC_ATOMIC } from '@gyblos/core/constants';
import type { X402Result } from '@gyblos/desktop/x402-model';
import { usdcToAtomic } from '@gyblos/node/node-config-price';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  PREVIEW,
  PREVIEW_CHANNEL_LIMIT,
  PREVIEW_CHANNEL_LIMIT_STATE,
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
  type PreviewExhaustedChoice,
} from './constants';

declare global {
  interface Window {
    previewFunds?: { atomic: number; open: boolean; channelOpen?: boolean };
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
  const limit = query.get(PREVIEW_CONTINUE.QUERY);
  if (!limit) return String(PREVIEW_CONTINUE.DEFAULT_ATOMIC);
  try {
    return String(usdcToAtomic(limit));
  } catch {
    return String(PREVIEW_CONTINUE.DEFAULT_ATOMIC);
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
  Object.assign(window, { previewExhausted: { state, seller } });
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
  return (
    query.get(PREVIEW_QUERY.NETWORK) === PREVIEW_QUERY.NETWORK_MAINNET ||
    query.get(PREVIEW_QUERY.TESTNET) === PREVIEW_QUERY.TESTNET_HIDDEN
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

export function previewChannelLimitFixture(query: URLSearchParams) {
  const review = query.get(PREVIEW_CHANNEL_LIMIT.QUERY);
  const state =
    review === PREVIEW_CHANNEL_LIMIT.LIMIT
      ? PREVIEW_CHANNEL_LIMIT_STATE.LIMIT
      : review === PREVIEW_CHANNEL_LIMIT.OPENING
        ? PREVIEW_CHANNEL_LIMIT_STATE.OPENING
        : null;
  if (!state) return;
  Object.assign(window, {
    previewChannelLimit: {
      state,
      committedAtomic: PREVIEW_CHANNEL_LIMIT.COMMITTED_ATOMIC,
    },
  });
}

export function previewChannelLimited(query: URLSearchParams) {
  const fixture = window.previewChannelLimit;
  if (!fixture) return false;
  if (fixture.state === PREVIEW_CHANNEL_LIMIT_STATE.OPENING) return true;
  const limit = BigInt(
    window.previewSettings?.continueAtomic ?? previewContinueAtomic(query),
  );
  const deposit = BigInt(
    window.previewSettings?.channelDepositAtomic ??
      previewChannelDepositAtomic(query),
  );
  return limit - BigInt(fixture.committedAtomic) < deposit;
}

export function previewFunding(payer: string) {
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
        ...(previewChannelLimited(query) && { poolLimited: true as const }),
      };
    },
    copyAddress: async (current: string) => {
      if (current !== payer) return false;
      await navigator.clipboard.writeText(payer);
      return true;
    },
    openFaucet: async () => false,
  };
}
