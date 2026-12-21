import {
  ONBOARDING_MARKER,
  onboardingMarker,
  type OnboardingMarker,
} from '@gyblos/desktop/onboarding-state';

import { PREVIEW_ONBOARDING } from './constants';

export function previewOnboarding(query: URLSearchParams) {
  let marker: OnboardingMarker | null =
    query.get('access') === 'billing'
      ? ONBOARDING_MARKER.SKIPPED
      : query.has(PREVIEW_ONBOARDING.QUERY)
        ? null
        : ONBOARDING_MARKER.VERIFIED;
  return {
    marker: async () => marker,
    save: async (value: unknown) => {
      const next = onboardingMarker(value);
      if (!next) return false;
      marker = next;
      return true;
    },
  };
}
