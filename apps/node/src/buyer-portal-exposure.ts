import { existsSync } from 'node:fs';

import { PORTAL_EXPOSURE_MODE } from '@gyblos/buyer/portal-constants';
import { portalExposure } from '@gyblos/buyer/portal-exposure';
import { LOCALHOST } from '@gyblos/config';

export function configuredExposure(
  environment: NodeJS.ProcessEnv,
  publicUrl?: string,
  tunnelActive?: boolean | null,
) {
  const linux = process.platform === 'linux';
  const exposure = portalExposure({
    listenHost: LOCALHOST,
    publicUrl,
    tunnelActive: tunnelActive ?? undefined,
    facts: {
      platform: process.platform,
      systemd:
        linux &&
        (Boolean(environment.INVOCATION_ID) ||
          existsSync('/run/systemd/system')),
      container:
        linux &&
        (Boolean(environment.KUBERNETES_SERVICE_HOST) ||
          existsSync('/.dockerenv')),
    },
  });
  if (tunnelActive !== null) return exposure;
  return {
    ...exposure,
    mode: PORTAL_EXPOSURE_MODE.UNKNOWN,
    reachableFromInternet: null,
    reasons: [
      'Managed tunnel state is unavailable. Verify whether the published route is active.',
    ],
  };
}
