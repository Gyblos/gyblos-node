import { existsSync } from 'node:fs';

import { gatewayExposure } from '@gyblos/buyer/gateway-exposure';
import { LOCALHOST } from '@gyblos/config';

export function configuredExposure(
  environment: NodeJS.ProcessEnv,
  publicUrl?: string,
  tunnelActive?: boolean,
) {
  const linux = process.platform === 'linux';
  return gatewayExposure({
    listenHost: LOCALHOST,
    publicUrl,
    tunnelActive,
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
}
