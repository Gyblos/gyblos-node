import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { MAINNET_PILOT_MAX_USDC_ATOMIC } from '@gyblos/core/constants';
import {
  RECOVERY_STATE,
  type RecoveryChannel,
  type RecoveryState,
} from '@gyblos/desktop/recovery-model';

import { PREVIEW_RECOVERY } from './constants';
import { previewMainnet } from './funding';

const MS_PER_SECOND = 1000;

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
  const started = Date.now() - PREVIEW_RECOVERY.WAITED_MS;
  const deposit = BigInt(MAINNET_PILOT_MAX_USDC_ATOMIC);
  const spent = BigInt(PREVIEW_RECOVERY.SPENT_ATOMIC);
  const row = (current: RecoveryState): RecoveryChannel => ({
    channelId: PREVIEW_RECOVERY.CHANNEL,
    seller: PREVIEW_RECOVERY.SELLER,
    model: PREVIEW_RECOVERY.MODEL,
    depositAtomic: String(deposit),
    spentAtomic: String(spent),
    returnAtomic: String(deposit - spent),
    state: current,
    lastSeenAt: Date.now() - PREVIEW_RECOVERY.LAST_SEEN_MS,
    graceSeconds: BATCH_SESSION_DEFAULTS.withdrawDelaySeconds,
    ...(current === RECOVERY_STATE.WAITING &&
      !halted && {
        readyAt:
          started + BATCH_SESSION_DEFAULTS.withdrawDelaySeconds * MS_PER_SECOND,
      }),
    feeLamports: PREVIEW_RECOVERY.FEE_LAMPORTS,
    solLamports,
    resumesAfterRestart: current === RECOVERY_STATE.WAITING && !halted,
  });
  return {
    list: async () => (state ? [row(state)] : []),
    start: async (channelId: string) => {
      if (
        (state !== RECOVERY_STATE.GONE && !halted) ||
        channelId !== PREVIEW_RECOVERY.CHANNEL ||
        BigInt(solLamports) < BigInt(PREVIEW_RECOVERY.FEE_LAMPORTS)
      )
        return null;
      state = RECOVERY_STATE.WAITING;
      halted = false;
      return row(state);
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
