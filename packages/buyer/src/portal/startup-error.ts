import type { PortalStartupCode } from './constants';

export class BuyerPortalStartupError extends Error {
  constructor(readonly code: PortalStartupCode) {
    super(code);
    this.name = 'BuyerPortalStartupError';
  }
}
