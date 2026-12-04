import { join } from 'node:path';

import { utilityProcess } from 'electron';

import { GATEWAY_SIDECAR } from '@gyblos/protocol/buyer-api';

import { ManagedGateway } from './gateway-managed';
import { DESKTOP_X402 } from './x402/constants';

export function registerDesktopGateway(directory: string, home: string) {
  const environment: NodeJS.ProcessEnv = {
    ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
    ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    GYBLOS_HOME: home,
  };
  const managed = new ManagedGateway(
    (_home) =>
      utilityProcess.fork(
        join(directory, DESKTOP_X402.SERVICE_FILE),
        [GATEWAY_SIDECAR.MODE],
        {
          cwd: home,
          stdio: 'ignore',
          env: environment,
        },
      ),
    () => {},
  );
  return {
    managed,
    close: () => managed.close(),
  };
}
