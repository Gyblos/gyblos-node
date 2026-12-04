import { Server } from 'node:http';

import { GATEWAY_DIAGNOSTICS } from './gateway/constants';

type TransportReport = (
  code:
    | typeof GATEWAY_DIAGNOSTICS.codes.headersTooLarge
    | typeof GATEWAY_DIAGNOSTICS.codes.headerTimeout
    | typeof GATEWAY_DIAGNOSTICS.codes.connectionLimit,
) => void;

export class GatewayServer extends Server {
  transportReport?: TransportReport;

  override emit(event: string | symbol, ...args: unknown[]): boolean {
    if (event === 'clientError') {
      const error = args[0];
      if (error instanceof Error && 'code' in error) {
        if (error.code === 'HPE_HEADER_OVERFLOW')
          this.transportReport?.(GATEWAY_DIAGNOSTICS.codes.headersTooLarge);
        if (error.code === 'ERR_HTTP_REQUEST_TIMEOUT')
          this.transportReport?.(GATEWAY_DIAGNOSTICS.codes.headerTimeout);
      }
    } else if (event === 'drop') {
      this.transportReport?.(GATEWAY_DIAGNOSTICS.codes.connectionLimit);
    }
    return super.emit(event, ...args);
  }
}
