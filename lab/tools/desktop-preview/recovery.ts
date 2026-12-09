import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { MAINNET_PILOT_MAX_USDC_ATOMIC } from '@gyblos/core/constants';
import { RESPONSE_METRICS } from '@gyblos/desktop/constants';
import {
  RECOVERY_STATE,
  type RecoveryState,
} from '@gyblos/desktop/recovery-model';
import { recoveryRows } from '@gyblos/desktop/recovery-rows';

import { PREVIEW_RECOVERY } from './constants';
import { previewMainnet } from './funding';

export function previewRecovery() {
  const query = new URLSearchParams(location.search);
  const requested = query.get(PREVIEW_RECOVERY.QUERY);
  let halted = requested === PREVIEW_RECOVERY.HALTED;
  let state: RecoveryState | undefined = halted
    ? RECOVERY_STATE.WAITING
    : Object.values(RECOVERY_STATE).find((item) => item === requested);
  const solLamports =
    query.get(PREVIEW_RECOVERY.SOL_QUERY) === PREVIEW_RECOVERY.SOL_LOW
      ? '0'
      : PREVIEW_RECOVERY.SOL_READY_LAMPORTS;
  const startedAt = Date.now() - PREVIEW_RECOVERY.WAITED_MS;
  const grace = BATCH_SESSION_DEFAULTS.withdrawDelaySeconds;
  const rows = (current: RecoveryState) =>
    recoveryRows({
      channels: [
        {
          channelId: PREVIEW_RECOVERY.CHANNEL,
          seller: PREVIEW_RECOVERY.SELLER,
          sellerNodeId: PREVIEW_RECOVERY.SELLER,
          depositAtomic: MAINNET_PILOT_MAX_USDC_ATOMIC,
          spentAtomic: String(PREVIEW_RECOVERY.SPENT_ATOMIC),
          open: current !== RECOVERY_STATE.DONE,
          graceSeconds: grace,
          expiresAt: Number.MAX_SAFE_INTEGER,
        },
      ],
      listed: new Set(),
      intents:
        current === RECOVERY_STATE.GONE
          ? {}
          : {
              [PREVIEW_RECOVERY.CHANNEL]: {
                startedAt,
                ...(halted
                  ? { halted: true }
                  : {
                      readyAt:
                        startedAt + grace * RESPONSE_METRICS.MS_PER_SECOND,
                    }),
              },
            },
      solLamports,
      now: Date.now(),
    });
  return {
    list: async () => (state ? rows(state) : []),
    start: async (channelId: string) => {
      const [row] = state ? rows(state) : [];
      if (
        (state !== RECOVERY_STATE.GONE && !halted) ||
        channelId !== PREVIEW_RECOVERY.CHANNEL ||
        !row ||
        BigInt(solLamports) < BigInt(row.feeLamports)
      )
        return null;
      state = RECOVERY_STATE.WAITING;
      halted = false;
      return rows(state)[0] ?? null;
    },
  };
}

export function previewNetwork() {
  return {
    current: async () => ({
      network: previewMainnet()
        ? SOLANA_NETWORKS.MAINNET
        : SOLANA_NETWORKS.DEVNET,
    }),
    select: async () => false,
  };
}
