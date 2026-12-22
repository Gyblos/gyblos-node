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
  '8c8f6c4b4047a1202322e1b9f93a3ed4ba79262d4ca8841187cdec6546a4d1b6';
