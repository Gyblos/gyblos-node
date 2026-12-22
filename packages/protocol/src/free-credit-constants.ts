export const CLAIM_STATUS = {
  ELIGIBLE: 'eligible',
  GRANTED: 'granted',
  YOUNG: 'young',
  FULL: 'full',
  EXPIRED: 'expired',
  OTHER: 'other',
} as const;
export const CLAIM_ERRORS = {
  ACCOUNT_TOO_NEW: 'ACCOUNT_TOO_NEW',
  ALREADY_CLAIMED: 'ALREADY_CLAIMED',
  CAMPAIGN_FULL: 'CAMPAIGN_FULL',
  EXPIRED: 'GRANT_EXPIRED',
} as const;

export const WELCOME_OFFER_DIGEST =
  '81f917eac04114ed2f95612ed681ac65880bf6808ea329f0c56c6880d4cddbe7';
