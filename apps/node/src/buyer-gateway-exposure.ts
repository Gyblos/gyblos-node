import { existsSync } from 'node:fs';

import { GATEWAY_EXPOSURE_MODE } from '@gyblos/buyer/gateway-constants';
import { gatewayExposure } from '@gyblos/buyer/gateway-exposure';
import { LOCALHOST } from '@gyblos/config';

export function configuredExposure(
  environment: NodeJS.ProcessEnv,
  publicUrl?: string,
  tunnelActive?: boolean | null,
) {
  const linux = process.platform === 'linux';
  const exposure = gatewayExposure({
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
    mode: GATEWAY_EXPOSURE_MODE.UNKNOWN,
    reachableFromInternet: null,
    reasons: [
      'Managed tunnel state is unavailable. Verify whether the published route is active.',
    ],
  };
}
