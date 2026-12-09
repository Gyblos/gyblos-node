import { WALLET_STATUS, type WalletSummary } from '../wallet/model';
import {
  ONBOARDING,
  ONBOARDING_MARKER,
  ONBOARDING_PROGRESS,
  ONBOARDING_STAGE,
} from './constants';

export {
  ONBOARDING,
  ONBOARDING_MARKER,
  ONBOARDING_PROGRESS,
  ONBOARDING_STAGE,
} from './constants';
export type OnboardingMarker =
  (typeof ONBOARDING_MARKER)[keyof typeof ONBOARDING_MARKER];
export type OnboardingProgress =
  (typeof ONBOARDING_PROGRESS)[keyof typeof ONBOARDING_PROGRESS];
export type OnboardingStage =
  (typeof ONBOARDING_STAGE)[keyof typeof ONBOARDING_STAGE];
export function onboardingMarker(value: unknown): OnboardingMarker | null {
  return (
    Object.values(ONBOARDING_MARKER).find((item) => item === value) ?? null
  );
}
export async function readOnboardingMarker(): Promise<OnboardingMarker | null> {
  return (await window.desktopOnboarding?.marker().catch(() => null)) ?? null;
}
export async function saveOnboardingMarker(marker: OnboardingMarker) {
  await window.desktopOnboarding?.save(marker).catch(() => false);
}
declare global {
  interface Window {
    desktopOnboarding?: {
      marker(): Promise<OnboardingMarker | null>;
      save(marker: OnboardingMarker): Promise<boolean>;
    };
  }
}
export function backupVerified(wallet: WalletSummary) {
  return wallet.status === WALLET_STATUS.READY && wallet.backupVerified;
}
export function onboardingStage(
  wallet: WalletSummary,
  marker: OnboardingMarker | null,
  progress: OnboardingProgress,
): OnboardingStage {
  if (progress === ONBOARDING_PROGRESS.VERIFIED) return ONBOARDING_STAGE.DONE;
  if (progress === ONBOARDING_PROGRESS.RESTORED)
    return ONBOARDING_STAGE.RESTORED;
  if (marker) return ONBOARDING_STAGE.OPEN;
  if (progress === ONBOARDING_PROGRESS.RESTORE) return ONBOARDING_STAGE.RESTORE;
  if (wallet.status === WALLET_STATUS.LOCKED) return ONBOARDING_STAGE.SETUP;
  if (wallet.status === WALLET_STATUS.LOADING) return ONBOARDING_STAGE.LOADING;
  if (wallet.status !== WALLET_STATUS.READY)
    return ONBOARDING_STAGE.UNAVAILABLE;
  if (wallet.backupVerified) return ONBOARDING_STAGE.OPEN;
  return ONBOARDING_STAGE.BACKUP;
}
const ONBOARDING_STEPS: readonly OnboardingStage[] = [
  ONBOARDING_STAGE.SETUP,
  ONBOARDING_STAGE.BACKUP,
];
export function onboardingStep(stage: OnboardingStage) {
  const at = ONBOARDING_STEPS.indexOf(
    stage === ONBOARDING_STAGE.LOADING ? ONBOARDING_STAGE.SETUP : stage,
  );
  return at < 0 ? null : { current: at + 1, total: ONBOARDING_STEPS.length };
}
export function backupPending(
  wallet: WalletSummary,
  marker: OnboardingMarker | null,
) {
  if (backupVerified(wallet)) return false;
  return (
    wallet.status === WALLET_STATUS.READY ||
    marker === ONBOARDING_MARKER.SKIPPED ||
    marker === ONBOARDING_MARKER.RESTORED
  );
}
