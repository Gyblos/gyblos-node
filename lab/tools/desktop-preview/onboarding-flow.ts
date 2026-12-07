import {
  ONBOARDING_STAGE,
  type OnboardingStage,
} from '@gyblos/desktop/onboarding-state';

import { PREVIEW_ONBOARDING } from './constants';

export type PreviewOnboardingFlow =
  typeof PREVIEW_ONBOARDING.FLOW_CHECK | typeof PREVIEW_ONBOARDING.FLOW_AUTO;

const STEPS: Record<PreviewOnboardingFlow, readonly OnboardingStage[]> = {
  [PREVIEW_ONBOARDING.FLOW_CHECK]: [
    ONBOARDING_STAGE.SETUP,
    ONBOARDING_STAGE.BACKUP,
    ONBOARDING_STAGE.VERIFY,
  ],
  [PREVIEW_ONBOARDING.FLOW_AUTO]: [
    ONBOARDING_STAGE.SETUP,
    ONBOARDING_STAGE.BACKUP,
  ],
};

export function previewOnboardingFlow(search: string): PreviewOnboardingFlow {
  return new URLSearchParams(search).get(PREVIEW_ONBOARDING.FLOW_QUERY) ===
    PREVIEW_ONBOARDING.FLOW_AUTO
    ? PREVIEW_ONBOARDING.FLOW_AUTO
    : PREVIEW_ONBOARDING.FLOW_CHECK;
}

export function previewOnboardingStep(
  flow: PreviewOnboardingFlow,
  stage: OnboardingStage,
) {
  const steps = STEPS[flow];
  const at = steps.indexOf(
    stage === ONBOARDING_STAGE.LOADING ? ONBOARDING_STAGE.SETUP : stage,
  );
  return at < 0 ? null : { current: at + 1, total: steps.length };
}

export function previewSavedPath(folder: string) {
  return folder + '/' + PREVIEW_ONBOARDING.FILE;
}
