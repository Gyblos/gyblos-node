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
  '15f999c30d12e688818bb25bd9e65a3ab115b9c39354fd4675b4744690e7eddd';
