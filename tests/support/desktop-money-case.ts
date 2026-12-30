import type {
  DesktopChannel,
  ElsewhereChannel,
} from '@gyblos/desktop/channels-model';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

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
  OPENING: 'opening',
  OPENING_TOP_UP: 'opening-top-up',
  OPENING_LONG: 'opening-long',
  OPENING_CLOCK_BACK: 'opening-clock-back',
  OPENING_OTHER_WALLET: 'opening-other-wallet',
  OPENING_AFTER_IDLE: 'opening-after-idle',
  OPENING_AFTER_SLEEP: 'opening-after-sleep',
  OPENING_OLD_READING: 'opening-old-reading',
  OPENING_RENEWED: 'opening-renewed',
  OPENING_AFTER_SPENT: 'opening-after-spent',
  UNSEEN_REFUND: 'unseen-refund',
  REFUND_WHILE_OPENING: 'refund-while-opening',
  REFUND_SLOW_LIST: 'refund-slow-list',
  REFUND_LEFT_CHAT: 'refund-left-chat',
  REFUND_BACK_LATE: 'refund-back-late',
  EQUAL_TOP_UP: 'equal-top-up',
  SELLER_UNREAD: 'seller-unread',
  BUYER_STOPPED: 'buyer-stopped',
  WATCH_RETURN: 'watch-return',
  WATCH_OUTAGE: 'watch-outage',
  WATCH_DEPOSIT: 'watch-deposit',
  WATCH_LISTS: 'watch-lists',
  WATCH_BILLING: 'watch-billing',
  WATCH_OTHER_WALLET: 'watch-other-wallet',
  WATCH_SLOW_LIST: 'watch-slow-list',
  WATCH_SLOW_REFUND: 'watch-slow-refund',
  WATCH_HIDDEN_REFUND: 'watch-hidden-refund',
  WATCH_CROSSED_LIST: 'watch-crossed-list',
  FIRST_PURCHASE: 'first-purchase',
  DEPOSIT_MOVED: 'deposit-moved',
  OPENING_FAILS: 'opening-fails',
  LEFT_CHAT_OPENS: 'left-chat-opens',
  LEFT_CHAT_FAILS: 'left-chat-fails',
  REOPENED_BEFORE: 'reopened-before',
  REOPENED_AFTER: 'reopened-after',
  REOPENED_FAILS: 'reopened-fails',
  REOPENED_UNLISTED: 'reopened-unlisted',
  REOPENED_STUCK: 'reopened-stuck',
  REOPENED_OUTAGE: 'reopened-outage',
  ELSEWHERE: 'elsewhere',
  ELSEWHERE_UNREAD: 'elsewhere-unread',
  ELSEWHERE_MISSED: 'elsewhere-missed',
  ELSEWHERE_REFUND: 'elsewhere-refund',
  ELSEWHERE_RECHARGE: 'elsewhere-recharge',
  ELSEWHERE_FIRST_FAILS: 'elsewhere-first-fails',
  ELSEWHERE_SEARCH_BEHIND: 'elsewhere-search-behind',
  ELSEWHERE_BALANCE_BEHIND: 'elsewhere-balance-behind',
  ELSEWHERE_EQUAL_TOP_UP: 'elsewhere-equal-top-up',
  ELSEWHERE_OTHER_WALLET: 'elsewhere-other-wallet',
  ELSEWHERE_OTHER_WALLET_UNREAD: 'elsewhere-other-wallet-unread',
  RETURNED: 'returned',
  RETURNED_BEFORE_START: 'returned-before-start',
  RETURNED_LATE: 'returned-late',
  RECHARGE_LANDED: 'recharge-landed',
  ASK_IDLE: 'ask-idle',
  ASK_REFUSED: 'ask-refused',
  ASK_BALANCE: 'ask-balance',
  ASK_EARLY_BALANCE: 'ask-early-balance',
  ASK_OPENS: 'ask-opens',
  ASK_REFRESH: 'ask-refresh',
  ASK_FAILED_SCANS: 'ask-failed-scans',
  ASK_EQUAL_TOP_UP: 'ask-equal-top-up',
  ASK_SCAN_FAILS: 'ask-scan-fails',
  ASK_REPLACED: 'ask-replaced',
  ASK_SWITCHES: 'ask-switches',
  SCANS_QUESTION: 'scans-question',
  SCANS_OPENING: 'scans-opening',
  SCANS_OPENING_MINUTE: 'scans-opening-minute',
  SCANS_IDLE_MINUTE: 'scans-idle-minute',
} as const;
export type MoneyCase = (typeof MONEY_CASE)[keyof typeof MONEY_CASE];
export const MONEY_PAGE = {
  SEPARATOR: ' | ',
  RESULT_ID: 'money-result',
  OPENING_LIMIT_MS: 4000,
  ASK: 'ask-',
} as const;
export const PAYER = 'BcCTMCyWh1GHxKTfavFh5tTJ1pRNwtkdiRnXH78MDEb';
export const OTHER_PAYER = 'So11111111111111111111111111111111111111112';
export const THIRD_PAYER = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

export const moneyChannel = (
  depositPending: boolean,
  usedAtomic = depositPending ? '0' : '10000',
): DesktopChannel => ({
  sellerNodeId: 'ab'.repeat(32),
  seller: PAYER,
  channelId: PAYER,
  state: depositPending
    ? BUYER_CHANNEL_STATES.OPENING
    : BUYER_CHANNEL_STATES.OPEN,
  usedAtomic,
  depositAtomic: '1000000',
  depositPending,
  refundSettled: false,
  expiresAt: Number.MAX_SAFE_INTEGER,
  returnsAtomic: null,
  withdrawDelaySeconds: 0,
  legacy: false,
  withdrawRequested: false,
  models: [],
  closedAt: null,
});

type OnChain = ElsewhereChannel & { depositAtomic: string };
const LIST_MS = 5;
export const READ_MS = 120;
export const wallet: {
  atomic: string | null;
  silent: boolean;
  sellerSilent: boolean;
  chainAtomic: string;
  channels: DesktopChannel[];
  elsewhere: ElsewhereChannel[] | undefined;
  onChain: OnChain[] | undefined;
  scanFails: boolean;
  sellerBlocked: boolean;
  searchedAtomic: string | undefined;
  readMs: number;
  misses: number;
  listsFail: boolean;
  payer: string;
  listMs: number;
} = {
  atomic: '2000000',
  silent: false,
  sellerSilent: false,
  chainAtomic: '2000000',
  channels: [],
  elsewhere: [],
  onChain: undefined,
  scanFails: false,
  sellerBlocked: false,
  searchedAtomic: undefined,
  readMs: READ_MS,
  misses: 0,
  listsFail: false,
  payer: PAYER,
  listMs: LIST_MS,
};
