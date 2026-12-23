export const MONEY_CASE = {
  DEPOSIT: 'deposit',
  DEPOSIT_UNREAD: 'deposit-unread',
  OPENS_LATER: 'opens-later',
  OUTAGE: 'outage',
  MISSED_READ: 'missed-read',
  MERGED_READS: 'merged-reads',
  SLOW_LIST: 'slow-list',
  OTHER_WALLET: 'other-wallet',
  SLOW_START: 'slow-start',
  SPEND: 'spend',
  PICK: 'pick',
  PICK_IDLE: 'pick-idle',
} as const;
export type MoneyCase = (typeof MONEY_CASE)[keyof typeof MONEY_CASE];
export const MONEY_PAGE = {
  SEPARATOR: ' | ',
  RESULT_ID: 'money-result',
} as const;
