export const MONEY_CASE = {
  DEPOSIT: 'deposit',
  DEPOSIT_UNREAD: 'deposit-unread',
  OPENS_LATER: 'opens-later',
  OUTAGE: 'outage',
} as const;
export type MoneyCase = (typeof MONEY_CASE)[keyof typeof MONEY_CASE];
export const MONEY_PAGE = {
  SEPARATOR: ' | ',
  RESULT_ID: 'money-result',
} as const;
