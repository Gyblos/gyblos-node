import { join } from 'node:path';

import { homeLayout, ROLE_FILES, type HomeEnvironment } from './home';

export const BUYER_GATEWAY_PATHS = {
  directory: 'buyer-gateway',
  lock: 'gateway.lock',
  servicePipe: 'buyer-gateway-service-pipe',
  state: 'gateway.json',
  tunnel: 'tunnel',
  connector: 'cloudflared',
  token: 'connector-token',
  connectorConfig: 'connector-config.yml',
  tunnelState: 'status.json',
  tunnelLock: 'supervisor.lock',
} as const;

export function buyerGatewayLayout(environment: HomeEnvironment) {
  const root = join(
    homeLayout(environment).root,
    BUYER_GATEWAY_PATHS.directory,
  );
  return {
    root,
    diagnostics: join(root, ROLE_FILES.diagnostics),
    lock: join(root, BUYER_GATEWAY_PATHS.lock),
    state: join(root, BUYER_GATEWAY_PATHS.state),
  } as const;
}

export function buyerTunnelLayout(environment: HomeEnvironment) {
  const root = join(
    buyerGatewayLayout(environment).root,
    BUYER_GATEWAY_PATHS.tunnel,
  );
  return {
    root,
    executable: (digest: string) =>
      join(
        root,
        `${BUYER_GATEWAY_PATHS.connector}-${digest}${process.platform === 'win32' ? '.exe' : ''}`,
      ),
    token: join(root, BUYER_GATEWAY_PATHS.token),
    config: join(root, BUYER_GATEWAY_PATHS.connectorConfig),
    state: join(root, BUYER_GATEWAY_PATHS.tunnelState),
    lock: join(root, BUYER_GATEWAY_PATHS.tunnelLock),
    staging: join(root, '.download-'),
    stopRequest: (instance: string) => join(root, `stop-${instance}`),
  };
}
