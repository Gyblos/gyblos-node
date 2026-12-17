import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { questionMaximumAtomic } from '@gyblos/core/pricing-v2';
import { SESSION_VERDICTS } from '@gyblos/node/constants';
import { bounded } from '@gyblos/node/operation';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  BUYER_KEY_CODES,
  parseBuyerApiKeysReply,
} from '@gyblos/protocol/buyer-api-keys';
import { ENGINE_DONE_REASONS, MODEL_IDS } from '@gyblos/protocol/constants';
import {
  controlAtomic,
  controlObject,
} from '@gyblos/protocol/control-validation';
import type { EngineInput, EngineResult } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  type SessionCode,
} from '@gyblos/protocol/payment-session';

import { buyerChannel } from '../support/buyer-channel';
import { probeChannelEligibility } from '../support/channel-eligibility-probe';
import { HTTP_MULTI } from '../support/http-multiseller-constants';
import { httpMultiHttpObservation } from '../support/http-multiseller-http';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { PAID_ACCEPTANCE } from '../support/paid-acceptance-constants';
import { paidAcceptanceMeter } from '../support/paid-acceptance-engine';
import { retireChannelAsAdvanced } from '../support/retire-channel-advanced';
import { depositGate } from '../support/session-deposit-gate';
import { buyerClient } from '../support/session-product-client';
import { sessionProductHost } from '../support/session-product-host';

const deadline = () => AbortSignal.timeout(30000);

const LONG_ANSWER = {
  meter: paidAcceptanceMeter,
  observe: () => {},
  maxTokens: 4096,
  contextTokens: 8192,
};

type Host = Awaited<ReturnType<typeof sessionProductHost>>;
type Owner = (url: URL, init?: RequestInit) => Promise<Response>;
type Conversation = Parameters<typeof sessionProductHost>[2];

async function twoClients(
  t: TestContext,
  options?: {
    budget?: {
      depositAtomic: string;
      renewalBudgetAtomic: string;
      beforeDeposit?: () => Promise<void>;
    };
    conversation?: Conversation;
    outputPerMtok?: string;
  },
) {
  const request = globalThis.fetch;
  const host = await sessionProductHost(
    undefined,
    undefined,
    options?.conversation,
    undefined,
    options?.budget,
    options?.outputPerMtok,
  );
  t.after(host.close);
  const first = await buyerClient(host, request, '50000');
  const second = await buyerClient(host, request, '50000');
  return { host, request, first, second };
}

async function keysSnapshot(host: Host, owner: Owner) {
  const reply = await owner(new URL(BUYER_API_KEYS.PATH, host.buyer().url));
  assert.equal(reply.status, 200, await reply.clone().text());
  return parseBuyerApiKeysReply(await reply.json()).snapshot;
}

function paymentOf(value: unknown) {
  const row = controlObject(value, [
    'id',
    'object',
    'created',
    'model',
    'system_fingerprint',
    'choices',
    'usage',
    PAID_BUYER.paymentField,
    BUYER_API.EXECUTION_FIELD,
  ]);
  const payment = controlObject(row[PAID_BUYER.paymentField], [
    'verdict',
    'maxAtomic',
    'expectedAtomic',
    'chargedAtomic',
    'sellerAtomic',
    'feeAtomic',
    'refundedAtomic',
    'recorded',
    'session',
  ]);
  const input = payment.session;
  const session = controlObject(input, [
    'approvedAtomic',
    'cumulativeAtomic',
    'depositAtomic',
    ...(typeof input === 'object' &&
    input !== null &&
    Object.hasOwn(input, 'continuation')
      ? ['continuation']
      : []),
  ]);
  return { payment, session };
}

async function refuseUnsent(response: Response, code: SessionCode) {
  assert.equal(response.status, 400, await response.clone().text());
  const reply = await response.json();
  assert.equal(reply.error?.code, code);
  assert.equal(reply.error?.[BUYER_API.NEVER_SENT_FIELD], true);
}

void test(
  'healthy baseline shares one channel between two endpoint clients with per-key attribution and no abandoned reservations',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 90000 },
  async (t) => {
    let served = 0;
    const { host, first, second } = await twoClients(t, {
      conversation: {
        meter: paidAcceptanceMeter,
        observe: () => {},
        generate: async (input: EngineInput): Promise<EngineResult> => {
          served++;
          const text = served === 1 ? PAID_ACCEPTANCE.text : 'brief';
          await input.onText?.(text);
          return {
            text,
            finishReason: ENGINE_DONE_REASONS.STOP,
            usage: {
              inputTokens: 2,
              outputTokens: [...text].length,
              inputDurationNs: 0,
              outputDurationNs: 0,
              totalDurationNs: 0,
              loadDurationNs: 0,
            },
          };
        },
      },
    });
    const one = await first.ask(64, deadline());
    assert.equal(one.status, 200, await one.clone().text());
    const two = await second.ask(128, deadline());
    assert.equal(two.status, 200, await two.clone().text());
    const paidOne = paymentOf(await one.json());
    const paidTwo = paymentOf(await two.json());
    assert.equal(paidOne.payment.verdict, SESSION_VERDICTS.APPROVED);
    assert.equal(paidTwo.payment.verdict, SESSION_VERDICTS.APPROVED);
    assert.equal(paidOne.payment.recorded, true);
    assert.equal(paidTwo.payment.recorded, true);
    const stored = await buyerChannel();
    assert.ok(stored?.snapshot.channelId);
    assert.equal(stored.terms.depositAtomic, paidOne.session.depositAtomic);
    assert.equal(paidTwo.session.depositAtomic, paidOne.session.depositAtomic);
    assert.ok(
      BigInt(controlAtomic(paidTwo.session.cumulativeAtomic)) >=
        BigInt(controlAtomic(paidOne.session.cumulativeAtomic)),
    );
    assert.notEqual(
      paidTwo.session.approvedAtomic,
      paidOne.session.approvedAtomic,
    );
    assert.deepEqual(host.finance.calls, ['deposit']);
    assert.equal(served, 2);
    const snapshot = await keysSnapshot(host, first.owner);
    assert.equal(snapshot.blocked, false);
    assert.equal(snapshot.keys.length, 2);
    assert.equal(snapshot.keys[0]?.reservedAtomic, '0');
    assert.equal(snapshot.keys[1]?.reservedAtomic, '0');
    assert.equal(snapshot.keys[0]?.spentAtomic, paidOne.session.approvedAtomic);
    assert.equal(snapshot.keys[1]?.spentAtomic, paidTwo.session.approvedAtomic);
    assert.ok(BigInt(snapshot.keys[0]?.spentAtomic ?? '0') > 0n);
    assert.ok(BigInt(snapshot.keys[1]?.spentAtomic ?? '0') > 0n);
  },
);

void test(
  'a channel settled between turns refuses both clients unsent with the evidenced reason and no new deposits or dispatches, across restart',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 90000 },
  async (t) => {
    const { host, first, second } = await twoClients(t);
    const opened = await first.ask(64, deadline());
    assert.equal(opened.status, 200, await opened.clone().text());
    const stored = await buyerChannel();
    assert.ok(stored?.snapshot.channelId);
    const { channelId, cumulativeAtomic } = stored.snapshot;
    host.finance.settled.set(channelId, {
      channelId,
      chargedAtomic: cumulativeAtomic,
      refundedAtomic: String(
        BigInt(stored.terms.depositAtomic) - BigInt(cumulativeAtomic),
      ),
      transaction: 'syntheticIndependentClose',
    });
    assert.equal(
      (await probeChannelEligibility(host, first.owner, stored.terms)).blocker,
      SESSION_CODES.CLOSED,
    );
    const calls = [...host.finance.calls];
    const attempts = host.engine.attempts();
    await refuseUnsent(await second.ask(64, deadline()), SESSION_CODES.CLOSED);
    await host.restartBuyer();
    assert.equal(
      (await probeChannelEligibility(host, first.owner, stored.terms)).blocker,
      SESSION_CODES.CLOSED,
    );
    await refuseUnsent(await second.ask(64, deadline()), SESSION_CODES.CLOSED);
    await refuseUnsent(await first.ask(64, deadline()), SESSION_CODES.CLOSED);
    assert.deepEqual(host.finance.calls, calls);
    assert.equal(host.engine.attempts(), attempts);
    const snapshot = await keysSnapshot(host, first.owner);
    assert.equal(snapshot.blocked, false);
    for (const key of snapshot.keys) assert.equal(key.reservedAtomic, '0');
  },
);

void test(
  'an uncertain outcome keeps the spending block on both clients with no automatic paid replay, across restart',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 90000 },
  async (t) => {
    const { host, first, second } = await twoClients(t, {
      conversation: LONG_ANSWER,
      outputPerMtok: '2.34',
    });
    const opened = await first.ask(64, deadline());
    assert.equal(opened.status, 200, await opened.clone().text());
    host.finance.loseAcknowledgment();
    const uncertain = await second.ask(4096, deadline());
    assert.equal(uncertain.status, 503, await uncertain.clone().text());
    const lost = await uncertain.json();
    assert.equal(lost.error?.code, PAID_EXECUTION_CODES.INTERNAL);
    assert.equal(lost.error?.[BUYER_API.NEVER_SENT_FIELD], false);
    assert.deepEqual(host.finance.calls, ['deposit']);
    const calls = [...host.finance.calls];
    const attempts = host.engine.attempts();
    assert.equal(attempts, 2);
    for (const client of [second, first]) {
      const denied = await client.ask(64, deadline());
      assert.equal(denied.status, 503, await denied.clone().text());
      const reply = await denied.json();
      assert.equal(reply.error?.code, BUYER_KEY_CODES.REVIEW);
      assert.equal(reply.error?.[BUYER_API.NEVER_SENT_FIELD], true);
    }
    await host.restartBuyer();
    const denied = await second.ask(64, deadline());
    assert.equal(denied.status, 503, await denied.clone().text());
    const reply = await denied.json();
    assert.equal(reply.error?.code, BUYER_KEY_CODES.REVIEW);
    assert.equal(reply.error?.[BUYER_API.NEVER_SENT_FIELD], true);
    assert.deepEqual(host.finance.calls, calls);
    assert.equal(host.engine.attempts(), attempts);
    const snapshot = await keysSnapshot(host, first.owner);
    assert.equal(snapshot.blocked, true);
    assert.equal(snapshot.keys[0]?.reservedAtomic, '0');
    const bound = questionMaximumAtomic(
      PAID_ACCEPTANCE.inputTokens,
      4096,
      { inputAtomicPerMtok: '1040000', outputAtomicPerMtok: '2433600' },
      PAID_ACCEPTANCE.maxAtomic,
    );
    assert.ok(BigInt(bound) <= BigInt(PAID_ACCEPTANCE.maxAtomic));
    assert.equal(
      snapshot.keys.filter((key) => key.reservedAtomic === bound).length,
      1,
      'the uncertain reservation is retained at its question bound',
    );
  },
);

void test(
  'concurrent sends under one replacement authorization fund one replacement channel and refuse the other racer unsent',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 90000 },
  async (t) => {
    const gate = depositGate(2);
    const { host, request, first, second } = await twoClients(t, {
      budget: {
        depositAtomic: '10000',
        renewalBudgetAtomic: '30000',
        beforeDeposit: gate.beforeDeposit,
      },
      conversation: LONG_ANSWER,
      outputPerMtok: '2.34',
    });
    const opened = await first.ask(64, deadline());
    assert.equal(opened.status, 200, await opened.clone().text());
    const openedPaid = paymentOf(await opened.json());
    const stored = await buyerChannel();
    assert.ok(stored?.snapshot.channelId);
    const retired = stored.snapshot.channelId;
    const retire = retireChannelAsAdvanced(host);
    retire(stored);
    await host.restartBuyer();
    const askMarked = (secret: string, marker: string) =>
      request(host.buyer().url, {
        signal: deadline(),
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + secret,
          'content-type': 'application/json',
          [HTTP_MULTI.traceHeader]: marker,
        },
        body: JSON.stringify({
          model: MODEL_IDS.QWEN3_0_6B,
          messages: [{ role: 'user', content: marker }],
          max_completion_tokens: 4096,
        }),
      });
    const racers = [
      { client: first, marker: 'client-a' },
      { client: second, marker: 'client-b' },
    ];
    const probes = racers.map(({ marker }) => ({
      marker,
      probe: httpMultiHttpObservation(host, marker),
    }));
    const racing = Promise.all(
      racers.map(({ client, marker }) =>
        askMarked(client.delegated, marker).then(async (response) => ({
          marker,
          status: response.status,
          body: await response.json(),
        })),
      ),
    );
    try {
      await bounded(
        Promise.all([
          gate.opening.promise,
          ...probes.map(({ probe }) => probe.arrived),
        ]),
        AbortSignal.timeout(60000),
      );
      gate.release.resolve();
      const outcomes = await racing;
      const served = outcomes.filter((outcome) => outcome.status === 200);
      const refused = outcomes.filter((outcome) => outcome.status !== 200);
      assert.equal(served.length, 1);
      assert.equal(refused.length, 1);
      assert.equal(refused[0]?.body.error?.code, SESSION_CODES.CLOSED);
      assert.equal(refused[0]?.body.error?.[BUYER_API.NEVER_SENT_FIELD], true);
      const payment = paymentOf(served[0]?.body);
      assert.equal(payment.payment.verdict, SESSION_VERDICTS.APPROVED);
      const servedMarker = served[0]?.marker;
      const refusedMarker = refused[0]?.marker;
      const snapshot = await keysSnapshot(host, first.owner);
      assert.equal(snapshot.blocked, false);
      const openedAtomic = BigInt(
        controlAtomic(openedPaid.session.approvedAtomic),
      );
      const servedAtomic = BigInt(
        controlAtomic(payment.session.approvedAtomic),
      );
      assert.ok(servedAtomic > 0n);
      for (const racer of racers) {
        const index = racer.client === first ? 0 : 1;
        const key = snapshot.keys[index];
        assert.equal(key?.reservedAtomic, '0');
        const expected =
          (racer.client === first ? openedAtomic : 0n) +
          (racer.marker === servedMarker ? servedAtomic : 0n);
        assert.equal(key?.spentAtomic, String(expected));
        if (racer.marker === refusedMarker && racer.client === second)
          assert.equal(key?.spentAtomic, '0');
      }
    } finally {
      gate.release.resolve();
      await Promise.allSettled([racing]);
      for (const { probe } of probes) probe.dispose();
    }
    assert.equal(
      host.finance.calls.filter((call) => call === 'deposit').length,
      2,
      'one replacement deposit on top of the original channel',
    );
    assert.equal(host.engine.attempts(), 2);
    const replaced = await buyerChannel();
    assert.ok(replaced?.snapshot.channelId);
    assert.notEqual(replaced.snapshot.channelId, retired);
    assert.equal(replaced.priorSpentAtomic, stored.snapshot.cumulativeAtomic);
  },
);
