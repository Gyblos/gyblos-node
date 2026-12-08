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
interface MarkerStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function readOnboardingMarker(
  storage: MarkerStorage,
): OnboardingMarker | null {
  let value: unknown = null;
  try {
    value = storage.getItem(ONBOARDING.STORAGE_KEY);
  } catch {
    return null;
  }
  return (
    Object.values(ONBOARDING_MARKER).find((item) => item === value) ?? null
  );
}
export function writeOnboardingMarker(
  storage: MarkerStorage,
  marker: OnboardingMarker,
) {
  try {
    storage.setItem(ONBOARDING.STORAGE_KEY, marker);
  } catch {
    return;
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
