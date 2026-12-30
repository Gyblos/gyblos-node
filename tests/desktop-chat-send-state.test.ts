import assert from 'node:assert/strict';
import { test } from 'node:test';

import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { MAINNET, MAINNET_USDC } from '@gyblos/config/network';
import { chatSendState } from '@gyblos/desktop/chat-send-state';
import { autoFundingAvailable } from '@gyblos/desktop/funding-model';
import { channelBlockerMessage } from '@gyblos/node/buyer-channel-message';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { policy as base } from './support/desktop-paid-chat';

type Props = Parameters<typeof chatSendState>[0];

function cast<T>(value: unknown): T {
  return value as T;
}

void test('a paid chat with no seller picked asks for a seller before sending', () => {
  const model = cast<Props['model']>({
    id: 'synthetic-model',
    name: 'Synthetic model',
    free: false,
    input: 0,
    output: 0,
  });
  const x402 = cast<NonNullable<Props['x402']>>({
    state: {
      policy: {
        policyId: 'synthetic-policy',
        model: 'synthetic-model',
        maxAtomic: '100',
      },
      channels: [],
      summary: { active: false },
    },
  });
  const state = chatSendState({
    x402,
    model,
    models: [model],
    confirmedPolicy: undefined,
    funding: null,
    loading: false,
    reasoning: null,
  });
  assert.equal(
    state.limitNotice,
    'Choose a seller in the model menu before sending.',
  );
});

void test('a pick still being checked holds the question back, also with an earlier model chosen', () => {
  const checking = 'Checking channel funds…';
  for (const automatic of [false, true]) {
    const model = cast<Props['model']>({
      id: 'earlier-model',
      name: 'Earlier model',
      automatic,
      free: false,
    });
    const props = {
      x402: cast<NonNullable<Props['x402']>>({
        state: {
          policy: { policyId: 'synthetic-policy', maxAtomic: '100' },
          channels: [],
          summary: { active: false },
        },
      }),
      model,
      models: [model],
      confirmedPolicy: 'synthetic-policy',
      funding: null,
      loading: false,
      reasoning: null,
    };
    assert.equal(chatSendState({ ...props, checking }).limitNotice, checking);
    assert.notEqual(
      chatSendState({ ...props, checking: '' }).limitNotice,
      checking,
    );
  }
});

const policy = {
  ...base,
  network: MAINNET,
  mint: MAINNET_USDC,
  model: WELCOME_NODES[0].id,
  depositAtomic: '1000000',
  lifetimeMs: 3600000,
};
const UNCHECKED =
  "We couldn't check your channel with this seller. Try again in a minute, or choose another seller.";
const credit = {
  network: MAINNET,
  payer: policy.payer,
  balanceAtomic: '0',
  channelRemainingAtomic: null,
  faucetAvailable: false,
  welcome: true,
} as const;
function send(funding: Props['funding'], blocked = false) {
  const model = {
    id: 'offer',
    offerId: 'offer',
    name: policy.model,
    free: false,
    input: 1,
    output: 2,
  };
  const summary = {
    active: true,
    blocked,
    policy,
    limitAtomic: '100',
    spentAtomic: '100',
  };
  return chatSendState({
    model,
    models: [model],
    confirmedPolicy: policy.policyId,
    loading: false,
    funding,
    reasoning: null,
    x402: cast<NonNullable<Props['x402']>>({ state: { policy, summary } }),
  });
}
void test('welcome credit needs no renewal capacity but keeps uncertain channels blocked', () => {
  const capped = { ...credit, channelBlocker: SESSION_CODES.LIMIT };
  assert.equal(autoFundingAvailable(policy, [capped]), true);
  assert.equal(send(capped).channelNotice, undefined);
  const unknown = { ...credit, channelBlocker: SESSION_CODES.STATUS_UNKNOWN };
  assert.equal(
    autoFundingAvailable(policy, [unknown]),
    SESSION_CODES.STATUS_UNKNOWN,
  );
  assert.equal(send(unknown).channelNotice, UNCHECKED);
});
void test('the composer says a channel could not be checked and keeps every other reason', () => {
  assert.equal(send(null).channelNotice, UNCHECKED);
  const closed = { ...credit, channelBlocker: SESSION_CODES.CLOSED };
  assert.equal(
    send(closed).channelNotice,
    channelBlockerMessage(SESSION_CODES.CLOSED),
  );
});
void test('a spent USDC budget only blocks wallet spending and pending review still blocks credit', () => {
  assert.equal(send(credit).limitNotice, undefined);
  assert.ok(send({ ...credit, welcome: undefined }).limitNotice);
  assert.ok(send(credit, true).limitNotice);
});
