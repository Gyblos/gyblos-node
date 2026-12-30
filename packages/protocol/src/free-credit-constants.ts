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
  '58829d97bdad449be7d49630ff04bd37a8afc7407aa31d0371689bb847be255d';

export const CREDIT_CACHE_DOMAINS = {
  use: 'gyblos/free-credit-use/v3\n',
  reserve: 'gyblos/free-credit-reserve-cache/v1\n',
  report: 'gyblos/free-credit-report/v3\n',
} as const;
