import { GROWTH_REPORT } from './constants';
import type {
  BuyerLink,
  Exclusions,
  FreeUseGroup,
  GrowthInputs,
  ReceiptGroup,
  SellerClaim,
} from './metrics';
import type { ListedOffer, PaidPriceGroup } from './prices';
import type { ReferencePrice } from './reference-prices';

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
  refunded?: boolean;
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
  { account: ACCOUNT_ONE, week: 5, refunded: true },
];

export const SCENARIO_GRANTEES: BuyerLink[] = [
  { node: ALPHA, account: ACCOUNT_ONE },
  { node: BETA, account: ACCOUNT_TWO },
  { node: nodeId('d'), account: ACCOUNT_THREE },
  { node: EXCLUDED_BUYER, account: EXCLUDED_ACCOUNT },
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

export const PAYER_THREE = `SyntheticPayer3${walletFill('d')}`;
export const PAYER_FOUR = `SyntheticPayer4${walletFill('e')}`;
export const PAYER_FIVE = `SyntheticPayer5${walletFill('f')}`;
export const SELLER_WITHDRAWN = nodeId('7');
export const SELLER_EXPIRED = nodeId('a');

export const SCENARIO_LLAMA = 'llama-3.3-70b';
export const SCENARIO_GEMMA = 'gemma-4-26b';
export const SCENARIO_FREE_MODEL = 'qwen3-30b-a3b';

export const PRICE_WINDOW_FIRST_WEEK =
  SCENARIO_LAST_WEEK - 1 - (GROWTH_REPORT.activeWindowWeeks - 1);

export type OfferState = 'live' | 'withdrawn' | 'expired';

export interface ScenarioOffer {
  node: string;
  model: string;
  outputAtomic: string;
  state: OfferState;
}

export interface ScenarioPricedReceipt {
  buyer: string;
  seller: string;
  payer: string;
  model: string;
  week: number;
  outputAtomic: string;
  paid: boolean;
}

const WEEK = { zero: 0, seven: 7, eight: 8, nine: 9 } as const;

const offer = (
  node: string,
  model: string,
  outputAtomic: string,
  state: OfferState = 'live',
): ScenarioOffer => ({ node, model, outputAtomic, state });

const priced = (
  buyer: string,
  seller: string,
  payer: string,
  model: string,
  week: number,
  outputAtomic: string,
  paid = true,
): ScenarioPricedReceipt => ({
  buyer,
  seller,
  payer,
  model,
  week,
  outputAtomic,
  paid,
});

export const SCENARIO_OFFERS: ScenarioOffer[] = [
  offer(SELLER_ONE, SCENARIO_LLAMA, '1000000'),
  offer(SELLER_TWO, SCENARIO_LLAMA, '2000000'),
  offer(SELLER_ONE, SCENARIO_FREE_MODEL, '0'),
  offer(SELLER_EXCLUDED, SCENARIO_LLAMA, '1'),
  offer(SELLER_WITHDRAWN, SCENARIO_LLAMA, '500000', 'withdrawn'),
  offer(SELLER_EXPIRED, SCENARIO_LLAMA, '500000', 'expired'),
  offer(SELLER_CLAIMED, SCENARIO_LLAMA, '1'),
  offer(SELLER_ONE, SCENARIO_GEMMA, '1500000'),
];

export const SCENARIO_PRICED_RECEIPTS: ScenarioPricedReceipt[] = [
  priced(GAMMA, SELLER_ONE, PAYER_ONE, SCENARIO_LLAMA, WEEK.eight, '1000000'),
  priced(GAMMA, SELLER_ONE, PAYER_TWO, SCENARIO_LLAMA, WEEK.eight, '1000000'),
  priced(GAMMA, SELLER_ONE, PAYER_THREE, SCENARIO_LLAMA, WEEK.seven, '1000000'),
  priced(GAMMA, SELLER_ONE, PAYER_FOUR, SCENARIO_LLAMA, WEEK.nine, '1000000'),
  priced(GAMMA, SELLER_ONE, PAYER_FIVE, SCENARIO_LLAMA, WEEK.nine, '1000000'),
  priced(
    GAMMA,
    SELLER_EXCLUDED,
    PAYER_ONE,
    SCENARIO_LLAMA,
    WEEK.eight,
    '1000000',
  ),
  priced(
    GAMMA,
    SELLER_ONE,
    PAYER_EXCLUDED,
    SCENARIO_LLAMA,
    WEEK.eight,
    '1000000',
  ),
  priced(ALPHA, SELLER_ONE, PAYER_THREE, SCENARIO_LLAMA, WEEK.zero, '9000000'),
  priced(GAMMA, SELLER_TWO, PAYER_ONE, SCENARIO_GEMMA, WEEK.eight, '2000000'),
  priced(GAMMA, SELLER_TWO, PAYER_TWO, SCENARIO_GEMMA, WEEK.eight, '2000000'),
  priced(GAMMA, SELLER_TWO, PAYER_THREE, SCENARIO_GEMMA, WEEK.eight, '2000000'),
  priced(GAMMA, SELLER_TWO, PAYER_FOUR, SCENARIO_GEMMA, WEEK.eight, '2000000'),
  priced(
    GAMMA,
    SELLER_TWO,
    PAYER_FIVE,
    SCENARIO_GEMMA,
    WEEK.eight,
    '2000000',
    false,
  ),
];

export const SCENARIO_REFERENCES: ReferencePrice[] = [
  {
    modelId: SCENARIO_LLAMA,
    status: 'matched',
    openRouterId: 'meta-llama/llama-3.3-70b-instruct',
    inputUsdPerMtok: '0.59',
    outputUsdPerMtok: '0.79',
    date: '2026-12-21',
    sourceUrl: 'https://openrouter.ai/meta-llama/llama-3.3-70b-instruct',
    basis: 'hugging-face-card',
  },
  {
    modelId: SCENARIO_GEMMA,
    status: 'no_exact_listing',
    date: '2026-12-21',
    sourceUrl: 'https://openrouter.ai/api/v1/models',
    reason: 'No listing with the same version.',
  },
];

const listedOffers = (): ListedOffer[] =>
  SCENARIO_OFFERS.filter(
    (entry) => entry.state === 'live' && entry.outputAtomic !== '0',
  ).map((entry) => ({
    modelId: entry.model,
    nodeId: entry.node,
    outputAtomic: entry.outputAtomic,
  }));

const pricedGroups = (): PaidPriceGroup[] => {
  const groups = new Map<string, PaidPriceGroup>();
  for (const row of SCENARIO_PRICED_RECEIPTS) {
    if (!row.paid) continue;
    if (row.week < PRICE_WINDOW_FIRST_WEEK) continue;
    if (row.week > SCENARIO_LAST_WEEK - 1) continue;
    const key = [
      row.model,
      row.seller,
      row.buyer,
      row.payer,
      row.outputAtomic,
    ].join('|');
    const group = groups.get(key) ?? {
      modelId: row.model,
      sellerNodeId: row.seller,
      buyerNodeId: row.buyer,
      payer: row.payer,
      outputAtomic: row.outputAtomic,
      receipts: 0,
    };
    groups.set(key, { ...group, receipts: group.receipts + 1 });
  }
  return [...groups.values()];
};

const receiptGroup = (
  row: ScenarioReceipt | ScenarioPricedReceipt,
): ReceiptGroup => ({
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
    receipts: [
      ...SCENARIO_RECEIPTS.map(receiptGroup),
      ...SCENARIO_PRICED_RECEIPTS.map(receiptGroup),
    ],
    freeUses,
    grantees: SCENARIO_GRANTEES,
    links: SCENARIO_LINKS,
    claims,
    exclusions: SCENARIO_EXCLUSIONS,
    listed: listedOffers(),
    paid: pricedGroups(),
    references: SCENARIO_REFERENCES,
  };
}
