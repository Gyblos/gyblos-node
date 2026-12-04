import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { batchSessionPathsIn } from '@gyblos/config';
import { bounded } from '@gyblos/node/buyer-operation';
import { SESSION_VERDICTS } from '@gyblos/node/constants';
import {
  BATCH_CHANNEL_STATUS,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API, parseBuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  BUYER_KEY_CODES,
  parseBuyerApiKeysReply,
} from '@gyblos/protocol/buyer-api-keys';
import { MODEL_IDS, P2P_ROLES } from '@gyblos/protocol/constants';
import {
  controlAtomic,
  controlObject,
} from '@gyblos/protocol/control-validation';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from '../support/batch-deferred';
import { HTTP_MULTI } from '../support/http-multiseller-constants';
import { httpMultiHttpObservation } from '../support/http-multiseller-http';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { buyerClient } from '../support/session-product-client';
import { sessionProductHost } from '../support/session-product-host';

const SKIPPED_SCENARIOS =
  'isolated synthetic fixtures only; the real Desktop and OpenCode binaries and any live network run are skipped';
const deadline = () => AbortSignal.timeout(30000);
const paths = () => batchSessionPathsIn(process.env, P2P_ROLES.BUYER);

type Host = Awaited<ReturnType<typeof sessionProductHost>>;
type Owner = (url: URL, init?: RequestInit) => Promise<Response>;

async function twoClients(
  t: TestContext,
  budget?: {
    depositAtomic: string;
    renewalBudgetAtomic: string;
    beforeDeposit?: () => Promise<void>;
  },
) {
  const request = globalThis.fetch;
  const host = await sessionProductHost(
    undefined,
    undefined,
    undefined,
    undefined,
    budget,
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
  const session = controlObject(payment.session, [
    'approvedAtomic',
    'cumulativeAtomic',
    'depositAtomic',
  ]);
  return { payment, session };
}

async function refuseUnsent(response: Response, code: string) {
  assert.equal(response.status, 400, await response.clone().text());
  const reply = await response.json();
  assert.equal(reply.error?.code, code);
  assert.equal(reply.error?.[BUYER_API.NEVER_SENT_FIELD], true);
}

async function channelBlocker(
  host: Host,
  owner: Owner,
  stored: NonNullable<Awaited<ReturnType<typeof inspectBatchSession>>>,
) {
  const policy = parseBuyerApiPolicy(
    await (
      await owner(new URL(BUYER_API.STATUS_PATH, host.buyer().url))
    ).json(),
  );
  const checked = await owner(
    new URL(BUYER_API.CHANNEL_ELIGIBILITY_PATH, host.buyer().url),
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'if-match': '"' + policy.policyId + '"',
      },
      body: JSON.stringify({
        nodeId: stored.terms.sellerNodeId,
        owner: stored.terms.owner,
        modelId: policy.model,
        variant: null,
        quantization: null,
        contextTokens: 2048,
        expiresAt: Date.now() + 60000,
        inputAtomicPerMtok: '1',
        outputAtomicPerMtok: '1',
      }),
    },
  );
  assert.equal(checked.status, 200, await checked.clone().text());
  return (await checked.json()).blocker;
}

void test(
  `issue #586 paid-channel recovery acceptance, ${SKIPPED_SCENARIOS}: a healthy baseline funds one channel for two buyer-endpoint clients with per-key attribution and no abandoned reservations`,
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 90000 },
  async (t) => {
    const { host, first, second } = await twoClients(t);
    const one = await first.ask(64, deadline());
    assert.equal(one.status, 200, await one.clone().text());
    const two = await second.ask(64, deadline());
    assert.equal(two.status, 200, await two.clone().text());
    const paidOne = paymentOf(await one.json());
    const paidTwo = paymentOf(await two.json());
    assert.equal(paidOne.payment.verdict, SESSION_VERDICTS.APPROVED);
    assert.equal(paidTwo.payment.verdict, SESSION_VERDICTS.APPROVED);
    assert.equal(paidOne.payment.recorded, true);
    assert.equal(paidTwo.payment.recorded, true);
    const stored = await inspectBatchSession(paths());
    assert.ok(stored?.snapshot.channelId);
    assert.equal(stored.terms.depositAtomic, paidOne.session.depositAtomic);
    assert.equal(paidTwo.session.depositAtomic, paidOne.session.depositAtomic);
    assert.ok(
      BigInt(controlAtomic(paidTwo.session.cumulativeAtomic)) >=
        BigInt(controlAtomic(paidOne.session.cumulativeAtomic)),
    );
    assert.deepEqual(host.finance.calls, ['deposit']);
    assert.equal(host.engine.attempts(), 2);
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
  `issue #586 paid-channel recovery acceptance, ${SKIPPED_SCENARIOS}: a channel settled between turns refuses both clients unsent with the evidenced reason, zero new deposits or dispatches, across restart`,
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 90000 },
  async (t) => {
    const { host, first, second } = await twoClients(t);
    const opened = await first.ask(64, deadline());
    assert.equal(opened.status, 200, await opened.clone().text());
    const stored = await inspectBatchSession(paths());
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
      await channelBlocker(host, first.owner, stored),
      SESSION_CODES.CLOSED,
    );
    const calls = [...host.finance.calls];
    const attempts = host.engine.attempts();
    await refuseUnsent(await second.ask(64, deadline()), SESSION_CODES.CLOSED);
    await host.restartBuyer();
    assert.equal(
      await channelBlocker(host, first.owner, stored),
      SESSION_CODES.CLOSED,
    );
    await refuseUnsent(await first.ask(64, deadline()), SESSION_CODES.CLOSED);
    assert.deepEqual(host.finance.calls, calls);
    assert.equal(host.engine.attempts(), attempts);
    const snapshot = await keysSnapshot(host, first.owner);
    assert.equal(snapshot.blocked, false);
    for (const key of snapshot.keys) assert.equal(key.reservedAtomic, '0');
  },
);

void test(
  `issue #586 paid-channel recovery acceptance, ${SKIPPED_SCENARIOS}: an uncertain outcome keeps the spending block on both clients with no automatic paid replay, across restart`,
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 90000 },
  async (t) => {
    const { host, first, second } = await twoClients(t);
    const opened = await first.ask(64, deadline());
    assert.equal(opened.status, 200, await opened.clone().text());
    host.finance.loseAcknowledgment();
    const uncertain = await second.ask(64, deadline());
    assert.equal(uncertain.status, 503, await uncertain.clone().text());
    const lost = await uncertain.json();
    assert.equal(lost.error?.code, PAID_EXECUTION_CODES.INTERNAL);
    assert.equal(lost.error?.[BUYER_API.NEVER_SENT_FIELD], false);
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
    assert.equal(
      snapshot.keys.filter((key) => key.reservedAtomic === '10000').length,
      1,
      'the uncertain reservation is retained at its full ceiling',
    );
  },
);

void test(
  `issue #586 paid-channel recovery acceptance, ${SKIPPED_SCENARIOS}: concurrent sends under one replacement authorization fund at most one channel and dispatch each question once`,
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 90000 },
  async (t) => {
    const opening = batchDeferred<void>();
    const release = batchDeferred<void>();
    let deposited = 0;
    const { host, request, first, second } = await twoClients(t, {
      depositAtomic: '10000',
      renewalBudgetAtomic: '30000',
      beforeDeposit: async () => {
        if (++deposited === 2) {
          opening.resolve();
          await bounded(release.promise, AbortSignal.timeout(60000));
        }
      },
    });
    const opened = await first.ask(64, deadline());
    assert.equal(opened.status, 200, await opened.clone().text());
    const stored = await inspectBatchSession(paths());
    assert.ok(stored?.snapshot.channelId);
    const retired = stored.snapshot.channelId;
    const advanced = new Set([retired]);
    const original = host.finance.observeChannel;
    host.finance.observeChannel = async (...args) =>
      advanced.has(args[2]) ? BATCH_CHANNEL_STATUS.ADVANCED : original(...args);
    host.finance.settled.set(retired, {
      channelId: retired,
      chargedAtomic: stored.snapshot.cumulativeAtomic,
      refundedAtomic: String(
        BigInt(stored.terms.depositAtomic) -
          BigInt(stored.snapshot.cumulativeAtomic),
      ),
      transaction: 'syntheticConfirmedClose',
    });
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
          max_completion_tokens: 64,
        }),
      });
    const probes = ['client-a', 'client-b'].map((marker) => ({
      marker,
      probe: httpMultiHttpObservation(host, marker),
    }));
    const racing = Promise.all([
      askMarked(first.delegated, 'client-a').then(async (response) => ({
        status: response.status,
        body: await response.json(),
      })),
      askMarked(second.delegated, 'client-b').then(async (response) => ({
        status: response.status,
        body: await response.json(),
      })),
    ]);
    try {
      await bounded(
        Promise.all([
          opening.promise,
          ...probes.map(({ probe }) => probe.arrived),
        ]),
        AbortSignal.timeout(60000),
      );
      release.resolve();
      const outcomes = await racing;
      const served = outcomes.filter((outcome) => outcome.status === 200);
      const refused = outcomes.filter((outcome) => outcome.status !== 200);
      assert.equal(served.length, 1);
      assert.equal(refused.length, 1);
      assert.equal(refused[0]?.body.error?.code, SESSION_CODES.CLOSED);
      assert.equal(refused[0]?.body.error?.[BUYER_API.NEVER_SENT_FIELD], true);
      assert.equal(
        served[0]?.body[PAID_BUYER.paymentField]?.verdict,
        SESSION_VERDICTS.APPROVED,
      );
    } finally {
      release.resolve();
      await Promise.allSettled([racing]);
      for (const { probe } of probes) probe.dispose();
    }
    assert.equal(
      host.finance.calls.filter((call) => call === 'deposit').length,
      2,
      'the concurrent sends fund exactly one replacement channel',
    );
    assert.equal(host.engine.attempts(), 2);
    const replaced = await inspectBatchSession(paths());
    assert.ok(replaced?.snapshot.channelId);
    assert.notEqual(replaced.snapshot.channelId, retired);
    assert.equal(replaced.priorSpentAtomic, stored.snapshot.cumulativeAtomic);
    const snapshot = await keysSnapshot(host, first.owner);
    assert.equal(snapshot.blocked, false);
    assert.equal(
      snapshot.keys.filter((key) => BigInt(key.spentAtomic) > 0n).length,
      1,
    );
    for (const key of snapshot.keys) assert.equal(key.reservedAtomic, '0');
  },
);
