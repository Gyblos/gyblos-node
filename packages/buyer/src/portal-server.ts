import { Server } from 'node:http';

import { PORTAL_DIAGNOSTICS } from './portal/constants';

type TransportReport = (
  code:
    | typeof PORTAL_DIAGNOSTICS.codes.headersTooLarge
    | typeof PORTAL_DIAGNOSTICS.codes.headerTimeout
    | typeof PORTAL_DIAGNOSTICS.codes.connectionLimit,
) => void;

export class PortalServer extends Server {
  transportReport?: TransportReport;

  override emit(event: string | symbol, ...args: unknown[]): boolean {
    if (event === 'clientError') {
      const error = args[0];
      if (error instanceof Error && 'code' in error) {
        if (error.code === 'HPE_HEADER_OVERFLOW')
          this.transportReport?.(PORTAL_DIAGNOSTICS.codes.headersTooLarge);
        if (error.code === 'ERR_HTTP_REQUEST_TIMEOUT')
          this.transportReport?.(PORTAL_DIAGNOSTICS.codes.headerTimeout);
      }
    } else if (event === 'drop') {
      this.transportReport?.(PORTAL_DIAGNOSTICS.codes.connectionLimit);
    }
    return super.emit(event, ...args);
  }
}
