import { GATEWAY_TUNNEL_SIDECAR } from '@gyblos/protocol/buyer-api';

import type { TunnelStartInput } from './tunnel-managed';

export function tunnelWorkerArguments(input: TunnelStartInput) {
  return [GATEWAY_TUNNEL_SIDECAR.MODE, input.publicUrl];
}
export function tunnelWorkerEnvironment(
  profile: string,
  input: TunnelStartInput,
  environment: Readonly<NodeJS.ProcessEnv> = process.env,
): NodeJS.ProcessEnv {
  return {
    ...(environment.PATH ? { PATH: environment.PATH } : {}),
    ...(environment.HOME ? { HOME: environment.HOME } : {}),
    ...(environment.TMPDIR ? { TMPDIR: environment.TMPDIR } : {}),
    ...(environment.SystemRoot ? { SystemRoot: environment.SystemRoot } : {}),
    GYBLOS_HOME: profile,
    ...(input.token
      ? { [GATEWAY_TUNNEL_SIDECAR.TOKEN_ENVIRONMENT]: input.token }
      : {}),
  };
}
