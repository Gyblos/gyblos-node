import { atomicToUsdc } from '@gyblos/node/node-config-price';

import {
  RECOVERY_STATE,
  recoveryMinutesLeft,
  type RecoveryChannel,
} from './recovery-model';

export const RECOVERY_VIEW = {
  ...RECOVERY_STATE,
  HALTED: 'halted',
} as const;
export type RecoveryView = (typeof RECOVERY_VIEW)[keyof typeof RECOVERY_VIEW];

const SECONDS_PER_MINUTE = 60;
const usdc = (atomic: string) => atomicToUsdc(BigInt(atomic)) + ' USDC';
export function recoveryGraceMinutes(channel: RecoveryChannel) {
  return channel.graceSeconds === undefined
    ? undefined
    : Math.ceil(channel.graceSeconds / SECONDS_PER_MINUTE);
}

export function recoveryView(channel: RecoveryChannel): RecoveryView {
  return channel.state === RECOVERY_STATE.WAITING &&
    !channel.resumesAfterRestart
    ? RECOVERY_VIEW.HALTED
    : channel.state;
}
export function recoveryStartable(channel: RecoveryChannel, now: number) {
  const view = recoveryView(channel);
  return (
    view === RECOVERY_VIEW.GONE ||
    (view === RECOVERY_VIEW.HALTED &&
      (channel.readyAt === undefined || channel.readyAt <= now))
  );
}
export function recoveryRowLine(channel: RecoveryChannel, now: number) {
  const amount = usdc(channel.returnAtomic);
  const view = recoveryView(channel);
  if (view === RECOVERY_VIEW.GONE)
    return amount + ' of your deposit is still in its channel.';
  if (view === RECOVERY_VIEW.DONE) return amount + ' returned to your wallet.';
  if (view === RECOVERY_VIEW.HALTED)
    return (
      amount +
      ' is still in its channel. ' +
      (recoveryStartable(channel, now)
        ? 'Try recovery again.'
        : 'You can try again in about ' +
          recoveryMinutesLeft(channel.readyAt ?? now, now) +
          ' min.')
    );
  return channel.readyAt === undefined
    ? amount + ' returns to your wallet after the seller’s claim window.'
    : amount +
        ' returns to your wallet in about ' +
        recoveryMinutesLeft(channel.readyAt, now) +
        ' min.';
}
export function recoveryNotice(channel: RecoveryChannel, now: number) {
  const spent = usdc(channel.spentAtomic);
  const view = recoveryView(channel);
  if (view === RECOVERY_VIEW.GONE) {
    const grace = recoveryGraceMinutes(channel);
    return (
      'This closes the channel for good. The seller has ' +
      (grace === undefined ? 'a short window' : grace + ' min') +
      ' to claim the ' +
      spent +
      ' it earned; the rest returns to your wallet.'
    );
  }
  if (view === RECOVERY_VIEW.WAITING)
    return 'The seller can still claim what it earned. Recovery resumes if you restart Gyblos.';
  if (view === RECOVERY_VIEW.HALTED)
    return (
      'Recovery stopped and won’t retry on its own. ' +
      (recoveryStartable(channel, now)
        ? 'Try again to continue.'
        : 'You can try again in about ' +
          recoveryMinutesLeft(channel.readyAt ?? now, now) +
          ' min.')
    );
  return (
    usdc(channel.returnAtomic) +
    ' is back in your wallet. The seller kept ' +
    spent +
    ' for the answers it gave.'
  );
}
