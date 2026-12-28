import {
  RECOVERY_LIMITS,
  RECOVERY_STATE,
  type RecoveryChannel,
} from '../recovery-model';
import { DESKTOP_RECOVERY } from './constants';
import type { RecoveryIntents } from './intents';

export interface RecoverySource {
  channelId: string;
  seller: string;
  sellerNodeId: string;
  depositAtomic: string;
  spentAtomic: string;
  refundedAtomic?: string | null;
  open: boolean;
  graceSeconds: number;
}
function fee(transactions: number) {
  return String(transactions * DESKTOP_RECOVERY.LAMPORTS_PER_SIGNATURE);
}
export function recoveryRows(input: {
  channels: readonly RecoverySource[];
  listed: ReadonlySet<string> | null;
  intents: RecoveryIntents;
  solLamports: string | null;
}): RecoveryChannel[] {
  const rows: RecoveryChannel[] = [];
  for (const channel of input.channels) {
    const deposit = BigInt(channel.depositAtomic);
    const spent = BigInt(channel.spentAtomic);
    if (spent > deposit || channel.refundedAtomic === null) continue;
    const intent = input.intents[channel.channelId];
    const done = intent?.done === true || (intent && !channel.open);
    const gone =
      !intent &&
      channel.open &&
      spent < deposit &&
      input.listed !== null &&
      !input.listed.has(channel.sellerNodeId);
    if (!intent && !gone) continue;
    rows.push({
      channelId: channel.channelId,
      seller: channel.seller,
      depositAtomic: String(deposit),
      spentAtomic: String(spent),
      returnAtomic: channel.refundedAtomic ?? String(deposit - spent),
      state: done
        ? RECOVERY_STATE.DONE
        : intent
          ? RECOVERY_STATE.WAITING
          : RECOVERY_STATE.GONE,
      ...(!done &&
        intent?.readyAt !== undefined && { readyAt: intent.readyAt }),
      ...(channel.graceSeconds > 0 && { graceSeconds: channel.graceSeconds }),
      feeLamports: done
        ? '0'
        : fee(
            intent?.requested
              ? DESKTOP_RECOVERY.CLOSE_TRANSACTIONS - 1
              : DESKTOP_RECOVERY.CLOSE_TRANSACTIONS,
          ),
      solLamports: input.solLamports,
      ...(intent?.signature !== undefined && { signature: intent.signature }),
      resumesAfterRestart: intent !== undefined && !done && !intent.halted,
    });
  }
  return rows.slice(0, RECOVERY_LIMITS.maxChannels);
}

export async function fundedRecoveryRows(
  input: Omit<Parameters<typeof recoveryRows>[0], 'solLamports'>,
  readSol: () => Promise<string | null>,
) {
  const rows = recoveryRows({ ...input, solLamports: null });
  return rows.some((row) => row.state !== RECOVERY_STATE.DONE)
    ? recoveryRows({
        ...input,
        solLamports: await readSol().catch(() => null),
      })
    : rows;
}
