import { join } from 'node:path';

import { homeLayout, ROLE_FILES, type HomeEnvironment } from './home';

export const BUYER_GATEWAY_PATHS = {
  directory: 'buyer-gateway',
  lock: 'gateway.lock',
  servicePipe: 'buyer-gateway-service-pipe',
  state: 'gateway.json',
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
