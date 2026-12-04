import type { ChildProcess, ForkOptions } from 'node:child_process';

import { BUYER_COMMANDS } from '@gyblos/buyer/constants';
import { CONNECTOR_WORKER } from '@gyblos/buyer/gateway-tunnel-connector';
import { launchConnectorWorker } from '@gyblos/buyer/gateway-tunnel-launcher';

export function launchConnector(
  token: string,
  environment: NodeJS.ProcessEnv,
  readiness: (ready: boolean) => void,
  listenerDescriptor: number | undefined,
  startWorker?: (
    program: string,
    args: string[],
    options: ForkOptions,
  ) => ChildProcess,
) {
  return launchConnectorWorker(
    process.argv[1]!,
    ['buyer', BUYER_COMMANDS.TUNNEL, CONNECTOR_WORKER],
    token,
    environment,
    readiness,
    listenerDescriptor,
    startWorker,
  );
}
