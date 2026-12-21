import { GROWTH_REPORT } from './constants';
import type {
  BuyerLink,
  Exclusions,
  FreeUseGroup,
  GrowthInputs,
  ReceiptGroup,
  SellerClaim,
} from './metrics';

const SCENARIO_YEAR = 2026;
const SCENARIO_MONTH = 10;
const SCENARIO_LAST_WEEK = 10;
const NODE_ID_LENGTH = 64;
const WALLET_FILL_LENGTH = 25;

export const WEEK_ZERO = Date.UTC(SCENARIO_YEAR, SCENARIO_MONTH, 2);
export const weekAt = (index: number) =>
  WEEK_ZERO + index * GROWTH_REPORT.weekMs;
export const SCENARIO_NOW = weekAt(SCENARIO_LAST_WEEK) + GROWTH_REPORT.dayMs;

const nodeId = (digit: string) => digit.repeat(NODE_ID_LENGTH);
const walletFill = (letter: string) => letter.repeat(WALLET_FILL_LENGTH);

export const ALPHA = nodeId('1');
export const BETA = nodeId('2');
export const GAMMA = nodeId('3');
export const EXCLUDED_BUYER = nodeId('4');
export const SELLER_ONE = nodeId('5');
export const SELLER_TWO = nodeId('6');
export const SELLER_CLAIMED = nodeId('8');
export const SELLER_EXCLUDED = nodeId('9');

export const ACCOUNT_ONE = '90000000001';
export const ACCOUNT_TWO = '90000000002';
export const ACCOUNT_THREE = '90000000003';
export const EXCLUDED_ACCOUNT = '99999999999';
export const EXCLUDED_LOGIN = 'synthetic-excluded';

export const PAYER_ONE = `SyntheticPayer1${walletFill('a')}`;
export const PAYER_TWO = `SyntheticPayer2${walletFill('b')}`;
export const PAYER_EXCLUDED = `SyntheticPayer9${walletFill('c')}`;

export interface ScenarioReceipt {
  buyer: string;
  seller: string;
  payer: string | null;
  paid: boolean;
  week: number;
  status?: string;
  outcome?: string;
}

export interface ScenarioFreeUse {
  account: string;
  week: number;
  state?: string;
}

export interface ScenarioClaim {
  node: string;
  login: string;
  state?: string;
}

export const SCENARIO_RECEIPTS: ScenarioReceipt[] = [
  { buyer: ALPHA, seller: SELLER_ONE, payer: null, paid: false, week: 0 },
  { buyer: ALPHA, seller: SELLER_ONE, payer: null, paid: false, week: 1 },
  { buyer: ALPHA, seller: SELLER_ONE, payer: null, paid: false, week: 2 },
  { buyer: ALPHA, seller: SELLER_EXCLUDED, payer: null, paid: false, week: 0 },
  { buyer: BETA, seller: SELLER_ONE, payer: PAYER_ONE, paid: true, week: 1 },
  { buyer: BETA, seller: SELLER_ONE, payer: PAYER_ONE, paid: true, week: 4 },
  { buyer: GAMMA, seller: SELLER_TWO, payer: null, paid: false, week: 2 },
  { buyer: GAMMA, seller: SELLER_TWO, payer: PAYER_TWO, paid: true, week: 3 },
  { buyer: GAMMA, seller: SELLER_TWO, payer: null, paid: false, week: 4 },
  { buyer: GAMMA, seller: SELLER_TWO, payer: null, paid: false, week: 5 },
  { buyer: GAMMA, seller: SELLER_ONE, payer: null, paid: false, week: 6 },
  { buyer: GAMMA, seller: SELLER_ONE, payer: null, paid: false, week: 7 },
  { buyer: GAMMA, seller: SELLER_ONE, payer: null, paid: false, week: 8 },
  { buyer: GAMMA, seller: SELLER_ONE, payer: null, paid: false, week: 9 },
  { buyer: GAMMA, seller: SELLER_CLAIMED, payer: null, paid: false, week: 8 },
  { buyer: GAMMA, seller: SELLER_CLAIMED, payer: null, paid: false, week: 9 },
  {
    buyer: ALPHA,
    seller: SELLER_ONE,
    payer: PAYER_EXCLUDED,
    paid: true,
    week: 0,
  },
  {
    buyer: EXCLUDED_BUYER,
    seller: SELLER_ONE,
    payer: null,
    paid: false,
    week: 0,
  },
  {
    buyer: EXCLUDED_BUYER,
    seller: SELLER_ONE,
    payer: null,
    paid: false,
    week: 9,
  },
  { buyer: ALPHA, seller: SELLER_ONE, payer: null, paid: false, week: 10 },
];

export const SCENARIO_SQL_ONLY_RECEIPTS: ScenarioReceipt[] = [
  {
    buyer: ALPHA,
    seller: SELLER_ONE,
    payer: null,
    paid: false,
    week: 1,
    status: 'disputed',
  },
  {
    buyer: GAMMA,
    seller: SELLER_TWO,
    payer: null,
    paid: false,
    week: 3,
    outcome: 'failed',
  },
  {
    buyer: BETA,
    seller: SELLER_ONE,
    payer: null,
    paid: false,
    week: 2,
    outcome: 'cancelled',
  },
];

export const SCENARIO_FREE_USES: ScenarioFreeUse[] = [
  { account: ACCOUNT_ONE, week: 0 },
  { account: ACCOUNT_TWO, week: 1 },
  { account: ACCOUNT_TWO, week: 2 },
  { account: ACCOUNT_THREE, week: 6 },
  { account: ACCOUNT_THREE, week: 7 },
  { account: ACCOUNT_THREE, week: 8 },
  { account: EXCLUDED_ACCOUNT, week: 0 },
];

export const SCENARIO_SQL_ONLY_FREE_USES: ScenarioFreeUse[] = [
  { account: ACCOUNT_ONE, week: 5, state: 'reserved' },
];

export const SCENARIO_LINKS: BuyerLink[] = [
  { node: ALPHA, account: ACCOUNT_ONE },
  { node: BETA, account: ACCOUNT_TWO },
  { node: EXCLUDED_BUYER, account: EXCLUDED_ACCOUNT },
];

export const SCENARIO_CLAIMS: ScenarioClaim[] = [
  { node: SELLER_CLAIMED, login: EXCLUDED_LOGIN, state: 'verified' },
  { node: SELLER_TWO, login: EXCLUDED_LOGIN, state: 'lost' },
];

export const SCENARIO_EXCLUSIONS: Exclusions = {
  nodes: new Set([EXCLUDED_BUYER, SELLER_EXCLUDED]),
  wallets: new Set([PAYER_EXCLUDED]),
  accounts: new Set([EXCLUDED_ACCOUNT]),
  logins: new Set([EXCLUDED_LOGIN]),
};

export const SCENARIO_EXCLUSIONS_FILE = {
  nodes: [EXCLUDED_BUYER, SELLER_EXCLUDED],
  wallets: [PAYER_EXCLUDED],
  githubAccounts: [EXCLUDED_ACCOUNT],
  githubLogins: [EXCLUDED_LOGIN],
};

const receiptGroup = (row: ScenarioReceipt): ReceiptGroup => ({
  buyerNodeId: row.buyer,
  sellerNodeId: row.seller,
  payer: row.payer,
  paid: row.paid,
  week: weekAt(row.week),
  receipts: 1,
});

export function scenarioInputs(): GrowthInputs {
  const freeUses: FreeUseGroup[] = SCENARIO_FREE_USES.map((row) => ({
    account: row.account,
    week: weekAt(row.week),
    uses: 1,
  }));
  const claims: SellerClaim[] = SCENARIO_CLAIMS.filter(
    (claim) => claim.state === 'verified',
  ).map((claim) => ({ nodeId: claim.node, login: claim.login }));
  return {
    now: SCENARIO_NOW,
    receipts: SCENARIO_RECEIPTS.map(receiptGroup),
    freeUses,
    links: SCENARIO_LINKS,
    claims,
    exclusions: SCENARIO_EXCLUSIONS,
  };
}
