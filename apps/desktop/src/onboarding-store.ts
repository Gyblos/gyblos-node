import { desktopOnboardingPaths } from '@gyblos/config/home-desktop';
import { controlObject } from '@gyblos/protocol/control-validation';
import {
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { ONBOARDING } from './ui/constants';
import { onboardingMarker, type OnboardingMarker } from './ui/onboarding-state';

export function desktopOnboardingStore(profile: string) {
  const path = desktopOnboardingPaths(profile).state;
  return {
    async read(): Promise<OnboardingMarker | null> {
      try {
        const text = await readPrivateFile(path, ONBOARDING.MAX_BYTES);
        if (text === undefined) return null;
        return onboardingMarker(
          controlObject(JSON.parse(text), ['marker']).marker,
        );
      } catch {
        return null;
      }
    },
    async write(value: unknown) {
      const marker = onboardingMarker(value);
      if (!marker) throw new Error('Invalid onboarding marker');
      await writePrivateFile(
        path,
        JSON.stringify({ marker }) + '\n',
        ONBOARDING.MAX_BYTES,
      );
    },
  };
}
