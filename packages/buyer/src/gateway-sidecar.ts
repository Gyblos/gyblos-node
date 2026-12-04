import { GATEWAY_SIDECAR } from '@gyblos/protocol/buyer-api';

import { GATEWAY_DEFAULTS, GATEWAY_STARTUP_CODES } from './gateway/constants';
import { BuyerGatewayStartupError, startBuyerGateway } from './gateway/startup';

interface ParentPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown;
  postMessage(message: unknown): void;
}
export async function runGatewaySidecar(
  port: ParentPort,
  environment: Readonly<Record<string, string | undefined>>,
  exit: (code: number) => void,
) {
  let stopping = false;
  let stop = () => {};
  const stopped = new Promise<void>((resolve) => {
    stop = resolve;
  });
  port.on('message', (event) => {
    if (event.data !== GATEWAY_SIDECAR.STOP) return;
    stopping = true;
    stop();
  });
  let code = 0;
  let gateway: Awaited<ReturnType<typeof startBuyerGateway>> | undefined;
  try {
    gateway = await startBuyerGateway({
      environment,
      upstreamPort: GATEWAY_DEFAULTS.desktopUpstreamPort,
    });
    if (!stopping)
      port.postMessage({
        kind: GATEWAY_SIDECAR.READY,
        url: gateway.url,
        port: gateway.port,
      });
    await stopped;
  } catch (error) {
    code = 1;
    try {
      port.postMessage({
        kind: GATEWAY_SIDECAR.ERROR,
        code:
          error instanceof BuyerGatewayStartupError
            ? error.code
            : GATEWAY_STARTUP_CODES.UNKNOWN,
      });
    } catch {}
  } finally {
    try {
      await gateway?.close();
    } catch {
      code = 1;
    }
    exit(code);
  }
}
