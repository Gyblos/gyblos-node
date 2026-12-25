import {
  controlAddress,
  controlArray,
  controlAtomic,
  controlInteger,
  controlObject,
  controlText,
} from '@gyblos/protocol/control-validation';

export const RECOVERY_STATE = {
  GONE: 'gone',
  WAITING: 'waiting',
  DONE: 'done',
} as const;
export type RecoveryState =
  (typeof RECOVERY_STATE)[keyof typeof RECOVERY_STATE];
export type RecoveryChannel = {
  channelId: string;
  seller: string;
  model?: string;
  depositAtomic: string;
  spentAtomic: string;
  returnAtomic: string;
  state: RecoveryState;
  lastSeenAt?: number;
  readyAt?: number;
  graceSeconds?: number;
  feeLamports: string;
  solLamports: string | null;
  signature?: string;
  resumesAfterRestart: boolean;
};
export const RECOVERY_LIMITS = {
  maxChannels: 64,
  solDecimals: 9,
  decimalBase: 10,
  pollMs: 15_000,
  minuteMs: 60_000,
  hourMinutes: 60,
  dayHours: 24,
} as const;
const OPTIONAL = [
  'model',
  'lastSeenAt',
  'readyAt',
  'graceSeconds',
  'signature',
] as const;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

function parseRecoveryChannel(value: unknown): RecoveryChannel {
  const present = (key: string) =>
    value !== null && typeof value === 'object' && Object.hasOwn(value, key);
  const row = controlObject(value, [
    'channelId',
    'seller',
    'depositAtomic',
    'spentAtomic',
    'returnAtomic',
    'state',
    'feeLamports',
    'solLamports',
    'resumesAfterRestart',
    ...OPTIONAL.filter(present),
  ]);
  const state = Object.values(RECOVERY_STATE).find(
    (item) => item === row.state,
  );
  const deposit = BigInt(controlAtomic(row.depositAtomic));
  const spent = BigInt(controlAtomic(row.spentAtomic));
  const returned = BigInt(controlAtomic(row.returnAtomic));
  if (
    !state ||
    spent > deposit ||
    returned < deposit - spent ||
    (state !== RECOVERY_STATE.DONE && returned !== deposit - spent) ||
    typeof row.resumesAfterRestart !== 'boolean' ||
    (row.signature !== undefined &&
      (typeof row.signature !== 'string' || !SIGNATURE.test(row.signature)))
  )
    throw new Error('Invalid recovery channel');
  return {
    channelId: controlAddress(row.channelId),
    seller: controlAddress(row.seller),
    ...(row.model !== undefined && { model: controlText(row.model) }),
    depositAtomic: String(deposit),
    spentAtomic: String(spent),
    returnAtomic: String(returned),
    state,
    ...(row.lastSeenAt !== undefined && {
      lastSeenAt: controlInteger(row.lastSeenAt, 1),
    }),
    ...(row.readyAt !== undefined && {
      readyAt: controlInteger(row.readyAt, 1),
    }),
    ...(row.graceSeconds !== undefined && {
      graceSeconds: controlInteger(row.graceSeconds, 1),
    }),
    feeLamports: controlAtomic(row.feeLamports),
    solLamports:
      row.solLamports === null ? null : controlAtomic(row.solLamports),
    ...(typeof row.signature === 'string' && { signature: row.signature }),
    resumesAfterRestart: row.resumesAfterRestart,
  };
}
export function parseRecoveryChannels(
  value: unknown,
): RecoveryChannel[] | null {
  try {
    return controlArray(value, RECOVERY_LIMITS.maxChannels).map(
      parseRecoveryChannel,
    );
  } catch {
    return null;
  }
}
export function recoverySolShortfall(channel: RecoveryChannel) {
  if (channel.solLamports === null) return null;
  const missing = BigInt(channel.feeLamports) - BigInt(channel.solLamports);
  return String(missing > 0n ? missing : 0n);
}
export function recoveryAge(at: number, now: number) {
  const minutes = Math.floor((now - at) / RECOVERY_LIMITS.minuteMs);
  if (minutes < 1) return 'Just now';
  if (minutes < RECOVERY_LIMITS.hourMinutes) return minutes + ' min ago';
  const hours = Math.floor(minutes / RECOVERY_LIMITS.hourMinutes);
  if (hours < RECOVERY_LIMITS.dayHours) return hours + ' h ago';
  return Math.floor(hours / RECOVERY_LIMITS.dayHours) + ' days ago';
}
export function recoveryMinutesLeft(readyAt: number, now: number) {
  return Math.max(0, Math.ceil((readyAt - now) / RECOVERY_LIMITS.minuteMs));
}
export function solAmount(lamports: string) {
  const scale =
    BigInt(RECOVERY_LIMITS.decimalBase) ** BigInt(RECOVERY_LIMITS.solDecimals);
  const value = BigInt(controlAtomic(lamports));
  const fraction = String(value % scale)
    .padStart(RECOVERY_LIMITS.solDecimals, '0')
    .replace(/0+$/, '');
  return String(value / scale) + (fraction ? '.' + fraction : '') + ' SOL';
}
declare global {
  interface Window {
    desktopRecovery?: {
      list(): Promise<RecoveryChannel[] | null>;
      start(
        channelId: string,
        expectedPayer: string,
      ): Promise<RecoveryChannel | null>;
      openTransaction?(channelId: string): Promise<boolean>;
    };
  }
}
