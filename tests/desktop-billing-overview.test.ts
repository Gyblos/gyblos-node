import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  paidDraftFromPolicy,
  paidModelsEditable,
  paidModelsStatus,
  paidSaveInput,
  paidTagText,
  type PaidPolicy,
} from '@gyblos/desktop/paid-models';
import { PAID_MODELS_STATUS } from '@gyblos/desktop/ui-constants';
import {
  emptyX402,
  paidChatSessionOpen,
  parseX402Result,
  X402_ACTION,
} from '@gyblos/desktop/x402-model';

const policy: PaidPolicy = {
  policyId: 'policy-1',
  maxAtomic: '10000',
  paidAuto: true,
  autoPrices: {
    inputAtomicPerMtok: '500000',
    outputAtomicPerMtok: '2000000',
  },
  autoRoutes: [{ id: 'route-1', modelId: 'qwen', maxTokens: 512 }],
};
const freePolicy: PaidPolicy = {
  policyId: 'policy-1',
  maxAtomic: '0',
  paidAuto: undefined,
  autoPrices: undefined,
  autoRoutes: [{ id: 'route-1', modelId: 'qwen', maxTokens: 512 }],
};

void test('the switch starts from the saved buyer policy and shows the usual defaults when nothing was saved', () => {
  assert.deepEqual(paidDraftFromPolicy(policy), {
    enabled: true,
    perAnswer: '0.01',
    input: '0.5',
    output: '2',
  });
  assert.deepEqual(paidDraftFromPolicy(freePolicy), {
    enabled: false,
    perAnswer: '0.01',
    input: '0.50',
    output: '2.00',
  });
  assert.deepEqual(paidDraftFromPolicy(null), {
    enabled: false,
    perAnswer: '0.01',
    input: '0.50',
    output: '2.00',
  });
});

void test('saving turned-on paid models sends the maximum per response and both prices as CONFIGURE_PAID', () => {
  const draft = {
    enabled: true,
    perAnswer: '0.02',
    input: '0.50',
    output: '2.00',
  };
  assert.deepEqual(paidSaveInput(freePolicy, draft), {
    action: X402_ACTION.CONFIGURE_PAID,
    policyId: 'policy-1',
    maxAtomic: '20000',
    autoPrices: {
      inputAtomicPerMtok: '500000',
      outputAtomicPerMtok: '2000000',
    },
  });
});

void test('turning paid models off sends null prices and keeps the saved maximum', () => {
  const draft = {
    enabled: false,
    perAnswer: '0.01',
    input: '0.5',
    output: '2',
  };
  assert.deepEqual(paidSaveInput(policy, draft), {
    action: X402_ACTION.CONFIGURE_PAID,
    policyId: 'policy-1',
    maxAtomic: '10000',
    autoPrices: null,
  });
});

void test('paid model drafts that cannot be saved produce no CONFIGURE_PAID input', () => {
  const on = {
    enabled: true,
    perAnswer: '0.01',
    input: '0.50',
    output: '2.00',
  };
  for (const invalid of [
    { ...on, perAnswer: '0' },
    { ...on, perAnswer: '' },
    { ...on, perAnswer: 'abc' },
    { ...on, perAnswer: '1.1234567' },
    { ...on, input: '0', output: '0' },
    { ...on, input: '' },
  ])
    assert.equal(
      paidSaveInput(freePolicy, invalid),
      null,
      JSON.stringify(invalid),
    );
  assert.equal(paidSaveInput(null, on), null);
});

void test('the paid models section reports why the switch cannot change', () => {
  assert.equal(
    paidModelsStatus({ policy: null, managed: true, sessionOpen: false }),
    PAID_MODELS_STATUS.UNAVAILABLE,
  );
  assert.equal(
    paidModelsStatus({ policy, managed: false, sessionOpen: false }),
    PAID_MODELS_STATUS.EXTERNAL,
  );
  assert.equal(
    paidModelsStatus({ policy, managed: true, sessionOpen: true }),
    PAID_MODELS_STATUS.SESSION,
  );
  assert.equal(
    paidModelsStatus({ policy, managed: false, sessionOpen: true }),
    PAID_MODELS_STATUS.EXTERNAL,
  );
  assert.equal(
    paidModelsStatus({ policy, managed: true, sessionOpen: false }),
    PAID_MODELS_STATUS.EDITABLE,
  );
});

void test('paid models stay read-only until the buyer discovers sellers openly', () => {
  assert.equal(
    paidModelsStatus({
      policy: { ...policy, autoRoutes: [] },
      managed: true,
      sessionOpen: false,
    }),
    PAID_MODELS_STATUS.NO_DISCOVERY,
  );
});

void test('an open paid chat session is the same condition the main process refuses to change', () => {
  const session = { ...emptyX402(), active: true };
  assert.equal(paidChatSessionOpen(emptyX402()), false);
  assert.equal(
    paidChatSessionOpen({
      ...session,
      limitAtomic: '0',
      spentAtomic: '0',
      policy: { maxAtomic: '0' },
    }),
    false,
  );
  assert.equal(
    paidChatSessionOpen({
      ...session,
      limitAtomic: '1000000',
      policy: { maxAtomic: '0' },
    }),
    true,
  );
  assert.equal(
    paidChatSessionOpen({
      ...session,
      spentAtomic: '5',
      policy: { maxAtomic: '0' },
    }),
    true,
  );
});

void test('the buyer status reports whether the connected buyer is managed by this app', () => {
  const summary = emptyX402();
  assert.equal(
    parseX402Result({ summary, policy: null, managed: true }).managed,
    true,
  );
  assert.equal(
    parseX402Result({ summary, policy: null, managed: 'yes' }).managed,
    undefined,
  );
  assert.equal(parseX402Result({ summary, policy: null }).managed, undefined);
});

void test('Billing → Overview shows balances, paid models and payment methods in that order, without the old spending cards', async () => {
  const payments = await readFile('apps/desktop/src/ui/Payments.tsx', 'utf8');
  const overview = payments.slice(
    payments.indexOf("tab === 'overview'"),
    payments.indexOf("tab === 'history'"),
  );
  const order = [
    'BillingBalance',
    'PaidModels',
    'ChannelsSummary',
    'Payment methods',
    'SellerRecovery',
  ].map((name) => overview.indexOf(name));
  assert.ok(
    order.every((index) => index >= 0),
    'every Overview section is rendered',
  );
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  );
  assert.doesNotMatch(overview, /SpendingOverview/);
  assert.equal(existsSync('apps/desktop/src/ui/SpendingOverview.tsx'), false);
});

void test('Billing → Overview reads the channel list once, shared by the balance cards, the channels row and the Channels tab', async () => {
  const payments = await readFile('apps/desktop/src/ui/Payments.tsx', 'utf8');
  assert.equal(payments.match(/useChannels\(/g)?.length, 1);
  assert.match(payments, /<BillingBalance[^>]*channels=\{channels\}/);
  assert.match(payments, /<ChannelsSummary[^>]*channels=\{channels\}/);
  assert.match(payments, /<ChannelsSummary[^>]*onTab=\{setTab\}/);
  assert.match(payments, /<BillingChannels[^>]*channels=\{channels\}/);
  const balance = await readFile(
    'apps/desktop/src/ui/BillingBalance.tsx',
    'utf8',
  );
  assert.doesNotMatch(balance, /Not available yet|cannot list open channels/);
  assert.doesNotMatch(balance, /'Checking channels…'|'No open channels\.'/);
});

void test('Billing polls the channel list only on Overview and Channels, and a failed first list call is recorded', async () => {
  const payments = await readFile('apps/desktop/src/ui/Payments.tsx', 'utf8');
  assert.match(
    payments,
    /const channelTab = \(tab: Tab\) => tab === 'overview' \|\| tab === 'channels';/,
  );
  assert.match(
    payments,
    /const channels = useChannels\(props\.notify, channelTab\(tab\), props\.x402\)/,
  );
  const hook = await readFile('apps/desktop/src/ui/useChannels.ts', 'utf8');
  assert.match(hook, /if \(!enabled\) return;/);
  assert.match(hook, /setFailed\(!next\);/);
  assert.match(hook, /return \{\s*list,\s*failed,\s*now,/);
});

void test('the Limits tab replaces the API key table with one row that opens API keys', async () => {
  const limits = await readFile(
    'apps/desktop/src/ui/SpendingLimits.tsx',
    'utf8',
  );
  assert.match(limits, /aria-label="API key limits"/);
  assert.match(limits, /label="Open API keys"/);
  assert.doesNotMatch(
    limits,
    /Manage keys|key-limit-table|<caption className="sr-only">API key limits/,
  );
});

void test('the chat budget dialog no longer carries its own Auto switch', async () => {
  const x402Payments = await readFile(
    'apps/desktop/src/ui/X402Payments.tsx',
    'utf8',
  );
  assert.doesNotMatch(x402Payments, /AutoSellerSettings/);
  assert.equal(existsSync('apps/desktop/src/ui/AutoSellerSettings.tsx'), false);
});

void test('a saved zero price stays zero in the draft instead of falling back to the default', () => {
  const draft = paidDraftFromPolicy({
    ...policy,
    autoPrices: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '2000000' },
  });
  assert.equal(draft.input, '0');
  assert.equal(draft.output, '2');
});

void test('paid model amounts ignore surrounding spaces, the same way the field validates them', () => {
  assert.deepEqual(
    paidSaveInput(policy, {
      enabled: true,
      perAnswer: ' 0.01 ',
      input: '0.50 ',
      output: ' 2.00',
    }),
    {
      action: X402_ACTION.CONFIGURE_PAID,
      policyId: policy.policyId,
      maxAtomic: '10000',
      autoPrices: {
        inputAtomicPerMtok: '500000',
        outputAtomicPerMtok: '2000000',
      },
    },
  );
});

void test('paid models cannot change while the buyer is busy, its budget is blocked or a save is running', () => {
  const idle = {
    status: PAID_MODELS_STATUS.EDITABLE,
    saving: false,
    busy: false,
    blocked: false,
  };
  assert.equal(paidModelsEditable(idle), true);
  assert.equal(paidModelsEditable({ ...idle, busy: true }), false);
  assert.equal(paidModelsEditable({ ...idle, blocked: true }), false);
  assert.equal(paidModelsEditable({ ...idle, saving: true }), false);
});

void test('an open paid chat session shows its finish row even when the buyer is external', async () => {
  const paidModels = await readFile(
    'apps/desktop/src/ui/PaidModels.tsx',
    'utf8',
  );
  assert.doesNotMatch(paidModels, /status === PAID_MODELS_STATUS\.SESSION &&/);
  assert.match(paidModels, /\{sessionOpen && </);
});

void test('the Overview keys Paid models by policy so a restarted buyer starts from its saved values', async () => {
  const payments = await readFile('apps/desktop/src/ui/Payments.tsx', 'utf8');
  assert.match(payments, /<PaidModels\s+key=\{/);
});

void test('the status bar follows the balance refresh that the Overview starts', async () => {
  const statusBalance = await readFile(
    'apps/desktop/src/ui/StatusBalance.tsx',
    'utf8',
  );
  assert.match(
    statusBalance,
    /useBuyerFunding\(\s*payer,\s*undefined,\s*!!payer,\s*\{\s*followRefresh: true,/,
  );
});

void test('the API key limits row does not claim keys share the chat spending limit', async () => {
  const limits = await readFile(
    'apps/desktop/src/ui/SpendingLimits.tsx',
    'utf8',
  );
  assert.doesNotMatch(limits, /inside the spending limit/);
});

void test('saved zero prices with paid models on stay zero instead of showing the defaults', () => {
  const draft = paidDraftFromPolicy({
    ...policy,
    autoPrices: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
  });
  assert.equal(draft.input, '0');
  assert.equal(draft.output, '0');
});

void test('Help supplies a payer for unreachable seller recovery only after wallet unlock', async () => {
  const view = await readFile('apps/desktop/src/ui/FundsRecovery.tsx', 'utf8');
  assert.match(view, /const ready = wallet.status === WALLET_STATUS.READY/);
  assert.match(
    view,
    /<SellerRecovery\s+payer=\{ready && wallet.address \? wallet.address : undefined\}/,
  );
});

void test('Billing never says free models only while paid channels are open', () => {
  const { EDITABLE, EXTERNAL, UNAVAILABLE } = PAID_MODELS_STATUS;
  assert.equal(paidTagText(EDITABLE, false, 0), 'Free models only');
  assert.equal(paidTagText(EDITABLE, false, 1), undefined);
  assert.equal(
    paidTagText(EDITABLE, false, null),
    undefined,
    'the channels were not read',
  );
  assert.equal(paidTagText(EDITABLE, true, 1), 'On');
  assert.equal(paidTagText(EXTERNAL, false, 1), 'Managed by your buyer');
  assert.equal(paidTagText(UNAVAILABLE, false, null), 'Buyer not started');
});
