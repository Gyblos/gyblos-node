import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEVNET } from '@gyblos/config/network';
import type { DesktopChannelList } from '@gyblos/desktop/channels-model';
import { FUNDING, type BuyerFunding } from '@gyblos/desktop/funding-model';
import { unofficialAuthor } from '@gyblos/desktop/model-author';
import {
  autoPickNotice,
  belowAnswerLimit,
  PICK_NOTICE,
  PICK_NOTICE_COPY,
} from '@gyblos/desktop/pick-notice';
import { PickNotice } from '@gyblos/desktop/pick-notice-dialog';
import { spendingScope } from '@gyblos/desktop/spending-scope';
import { confirmingSpend, spentFigure } from '@gyblos/desktop/spent-detail';
import { emptyUsdcApi } from '@gyblos/desktop/usdc-api-model';
import { emptyX402 } from '@gyblos/desktop/x402-model';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { renderedText } from './support/desktop-markup';
import { policy } from './support/desktop-paid-chat';

const nothing = () => {};

const scope = spendingScope(policy);
const row = { id: 'cut', sessionId: 'cut', maxAtomic: '10', scope };
const paid = (id: string, chargeAtomic: string) => ({
  id,
  sessionId: id,
  at: 20,
  chargeAtomic,
  transaction: null,
  free: false,
  policy,
});
function spent(summary: Partial<ReturnType<typeof emptyX402>>, total: null) {
  return spentFigure({
    total,
    keySpent: 500n,
    since: 15,
    settled: true,
    buyer: { policy, summary: { ...emptyX402(), ...summary } },
    keys: { ...emptyUsdcApi(), policyId: policy.policyId },
  });
}

void test('Spent shows what is known and the most that may be added', () => {
  const records = [paid('a', '1000'), paid('b', '4000')];
  assert.deepEqual(spent({ records, uncertain: [row] }, null), {
    atomic: 5500n,
    detail: 'Up to 0.00001 more being confirmed',
  });
  const other = { ...row, id: 'other', scope: 'another wallet' };
  assert.deepEqual(spent({ records, uncertain: [row, other] }, null), {
    atomic: 5500n,
    detail: 'Up to 0.00001 more being confirmed',
  });
});

void test('Spent stays hidden when what is pending is not known', () => {
  const hidden = {
    atomic: null,
    detail: "Can't be shown while a payment is being checked",
  };
  assert.deepEqual(spent({ blocked: true, uncertain: [row] }, null), hidden);
  assert.deepEqual(
    spent({ uncertain: [{ ...row, scope: undefined }] }, null),
    hidden,
  );
  const summary = { ...emptyX402(), uncertain: [row] };
  assert.equal(confirmingSpend({ policy: null, summary }, 15), null);
});

const payer = policy.payer;
const auto = { payer, maxAtomic: '1000000', depositAtomic: '1000000' };
const observed = (fields: Partial<BuyerFunding> = {}): BuyerFunding => ({
  payer,
  network: DEVNET,
  balanceAtomic: '5000',
  channelRemainingAtomic: null,
  faucetAvailable: false,
  ...fields,
});
const renewal = (fields: Partial<BuyerFunding> = {}) =>
  observed({
    channelRemainingAtomic: '0',
    renewalDepositAtomic: '1000000',
    ...fields,
  });
const channel = (
  returnsAtomic: string,
): DesktopChannelList['channels'][number] => ({
  sellerNodeId: 'b'.repeat(64),
  seller: 'seller',
  channelId: payer,
  state: 'open',
  usedAtomic: '0',
  depositAtomic: returnsAtomic,
  depositPending: false,
  refundSettled: false,
  expiresAt: 1,
  returnsAtomic,
  withdrawDelaySeconds: 1,
  legacy: false,
  withdrawRequested: false,
  models: [],
  closedAt: null,
});
type Refusal = Parameters<typeof autoPickNotice>[0];
const notice = (
  available: Refusal['available'],
  observations: Refusal['observations'],
  {
    partial = false,
    channels = [] as DesktopChannelList['channels'] | null,
    policy: terms = auto as Refusal['policy'],
  } = {},
) =>
  autoPickNotice(
    { policy: terms, observations, available, partial },
    async () => channels && { channels, solLamports: null },
  );

void test('Auto says it could not check the channels only when a channel was not read', async () => {
  const unknown = SESSION_CODES.STATUS_UNKNOWN;
  for (const partial of [false, true]) {
    assert.equal(
      await notice(unknown, [observed({ channelBlocker: unknown })], {
        partial,
      }),
      PICK_NOTICE.AUTO_UNCHECKED,
    );
    assert.equal(
      await notice(null, [null], { partial }),
      PICK_NOTICE.AUTO_UNCHECKED,
    );
  }
  assert.equal(
    await notice(null, [observed({ balanceAtomic: null })]),
    undefined,
  );
  assert.equal(
    await notice(null, [null], { policy: { payer, maxAtomic: '1' } }),
    undefined,
  );
  assert.equal(await notice(SESSION_CODES.CLOSED, [observed()]), undefined);
});

void test('Auto blames the limit per answer only when the channels hold less than it', async () => {
  const below = renewal({ renewalDepositAtomic: '500000' });
  assert.equal(belowAnswerLimit(below, auto.maxAtomic), true);
  assert.equal(belowAnswerLimit(renewal(), auto.maxAtomic), false);
  assert.equal(
    await notice(FUNDING.channelLimit, [below]),
    PICK_NOTICE.AUTO_LIMIT,
  );
  for (const other of [
    observed({ poolLimited: true }),
    observed({ channelRemainingAtomic: '0' }),
  ])
    assert.equal(await notice(FUNDING.channelLimit, [below, other]), undefined);
});

void test('Auto asks for USDC only when closing every channel would not be enough', async () => {
  const short = [renewal()];
  assert.equal(await notice(false, short), PICK_NOTICE.AUTO_FUNDS);
  assert.equal(
    await notice(false, short, { channels: [channel('4999')] }),
    PICK_NOTICE.AUTO_FUNDS,
  );
  assert.equal(
    await notice(false, short, { channels: [channel('5000')] }),
    undefined,
  );
  assert.equal(
    await notice(false, short, {
      channels: [{ ...channel('5000'), state: 'closed', returnsAtomic: null }],
    }),
    PICK_NOTICE.AUTO_FUNDS,
  );
  assert.equal(await notice(false, short, { channels: null }), undefined);
  assert.equal(
    await notice(false, [renewal({ balanceAtomic: '10000' })]),
    undefined,
  );
});

void test('Auto says some sellers did not load when the loaded ones cannot answer', async () => {
  for (const available of [false, FUNDING.channelLimit] as const)
    assert.equal(
      await notice(available, [renewal()], { partial: true }),
      PICK_NOTICE.AUTO_PARTIAL,
    );
});

void test('every pick window shows its approved text and buttons', () => {
  const words = (kind: Parameters<typeof PickNotice>[0]['kind']) => {
    const props = { kind, close: nothing, run: nothing };
    return renderedText(PickNotice, props).join('\n');
  };
  for (const [kind, title, text, ...actions] of [
    [
      PICK_NOTICE.LIMIT,
      "This channel can't cover your limit",
      'Your channel with this seller holds less than "Most per answer". Lower that limit in Billing, or choose another seller.',
      'Open Billing',
      'Choose another seller',
    ],
    [
      PICK_NOTICE.AUTO_UNCHECKED,
      "Couldn't check your channels",
      "Auto needs that check before it can choose a seller. Your model didn't change. Try again, or choose a seller yourself.",
      'Try again',
      'Choose a seller',
    ],
    [
      PICK_NOTICE.AUTO_LIMIT,
      "Your channels can't cover your limit",
      'They hold less than "Most per answer", so Auto can\'t use them. Your model didn\'t change. Lower that limit in Billing, or choose a seller yourself.',
      'Open Billing',
      'Choose a seller',
    ],
    [
      PICK_NOTICE.AUTO_FUNDS,
      'Add USDC to use Auto',
      "Your channels are used up and your wallet can't cover a new deposit. Your model didn't change.",
      'Add funds',
    ],
    [
      PICK_NOTICE.AUTO_PARTIAL,
      "Some sellers didn't load",
      "The sellers that loaded can't answer with your channels right now. Your model didn't change. Try again.",
      'Try again',
    ],
  ] as const) {
    assert.deepEqual(PICK_NOTICE_COPY[kind], { title, text, actions });
    for (const part of [title, text, ...actions])
      assert.ok(words(kind).includes(part), part);
  }
});

void test('the menu names the author only when the model is not from its lab', () => {
  assert.equal(unofficialAuthor('acme-labs/gemma-3-4b'), 'acme-labs');
  assert.equal(unofficialAuthor('nvidia/Llama-3.1-Nemotron-70B'), 'nvidia');
  for (const id of [
    'google/gemma-3-4b',
    'Qwen/Qwen3-32B',
    'meta-llama/Llama-3.2-3B',
    'mistralai/Mistral-7B',
    'gemma-3-4b',
    'acme-labs/house-blend-7b',
  ])
    assert.equal(unofficialAuthor(id), undefined, id);
});
