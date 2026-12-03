import type { GatewayStartupCode } from './constants';

export class BuyerGatewayStartupError extends Error {
  constructor(readonly code: GatewayStartupCode) {
    super(code);
    this.name = 'BuyerGatewayStartupError';
  }
}
