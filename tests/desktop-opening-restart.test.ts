// Simulates losing the desktop HTTP connection on either side of inference authorization.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { X402Budget } from '@gyblos/desktop/x402-budget';
import { createX402Handlers } from '@gyblos/desktop/x402-handlers';
import { X402_ACTION } from '@gyblos/desktop/x402-model';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { batchDeferred } from './support/batch-deferred';
import { devnetClient } from './support/desktop-network';
import { policy, token } from './support/desktop-paid-chat';

for (const dispatched of [false, true]) {
  void test(`restarted desktop reconciles the exact opening with inference dispatched = ${dispatched}`, async () => {
    const environment = {
      GYBLOS_HOME: await mkdtemp(join(tmpdir(), 'gyb-opening-')),
    };
    let saved: string | undefined;
    const files = {
      read: async () => saved,
      write: async (text: string) => {
        saved = text;
      },
    };
    const ledger = new X402Budget(files, desktopOpening(environment));
    const intent = randomUUID();
    await ledger.reserve('message-id', policy, intent);
    if (dispatched) await desktopOpening(environment).consume(intent);
    const restarted = new X402Budget(files, desktopOpening(environment));
    assert.equal((await restarted.summary()).blocked, dispatched);
    await assert.rejects(desktopOpening(environment).consume(intent));
    if (!dispatched) {
      await restarted.reserve('next-message', policy, randomUUID());
      await assert.rejects(desktopOpening(environment).consume(intent));
    }
  });
}

const paidAuto = {
  ...policy,
  paidAuto: true,
  autoRoutes: [
    { id: policy.model, modelId: policy.model, maxTokens: policy.maxTokens },
  ],
  depositAtomic: '1000000',
  lifetimeMs: 3600000,
};
for (const unsent of [true, false])
  void test(`Stop between the channel and the question ${unsent ? 'leaves nothing in doubt when the buyer proves it was not sent' : 'keeps the doubt when the buyer cannot prove it'}`, async () => {
    const opening = desktopOpening({
      GYBLOS_HOME: await mkdtemp(join(tmpdir(), 'gyb-stop-')),
    });
    let saved: string | undefined;
    const budget = new X402Budget(
      {
        read: async () => saved,
        write: async (text) => {
          saved = text;
        },
      },
      opening,
    );
    const opened = batchDeferred<void>();
    const client = devnetClient(budget, async (url, options) => {
      if (options?.method !== 'POST')
        return Response.json(paidAuto, {
          headers: {
            [BUYER_API.CANCEL_QUEUED_HEADER]: BUYER_API.CANCEL_QUEUED_PATH,
          },
        });
      if (String(url).endsWith(BUYER_API.CANCEL_QUEUED_PATH))
        return new Response(null, { status: unsent ? 204 : 403 });
      const body = JSON.parse(String(options.body));
      await opening.consume(body[BUYER_API.OPENING_INTENT_FIELD], {
        channelId: '1'.repeat(32),
        requestId: 'aa'.repeat(16),
        sellerNodeId: 'bb'.repeat(32),
        baseAtomic: '0',
      });
      opened.resolve();
      return new Promise<Response>((_resolve, reject) =>
        options.signal?.addEventListener('abort', () =>
          reject(options.signal?.reason),
        ),
      );
    });
    await client.connect(
      'http://127.0.0.1:8090/v1/chat/completions',
      token,
      true,
    );
    await client.authorize('1000');
    const asked = client.send(
      'stopped',
      'synthetic',
      undefined,
      BUYER_API.AUTO,
    );
    await opened.promise;
    client.stop('stopped');
    await assert.rejects(asked);
    const summary = await budget.summary();
    assert.equal(summary.blocked, false);
    assert.equal(summary.uncertain?.length ?? 0, unsent ? 0 : 1);
  });

void test('the app permission sends a question again only while the app has not taken it back', async () => {
  const opening = desktopOpening({
    GYBLOS_HOME: await mkdtemp(join(tmpdir(), 'gyb-rearm-')),
  });
  const intent = randomUUID();
  await opening.arm(intent);
  assert.equal(await opening.rearm(intent), false);
  await opening.consume(intent);
  assert.equal(await opening.rearm(intent), true);
  assert.equal(await opening.armed(intent), true);
  await opening.consume(intent);
  assert.equal(await opening.rearm(intent), true);
  assert.equal(await opening.retire(intent), true);
  assert.equal(await opening.rearm(intent), false);
  await assert.rejects(opening.consume(intent));

  const refused = randomUUID();
  await opening.arm(refused);
  await opening.consume(refused);
  await opening.declined(refused);
  assert.equal(await opening.rearm(refused), false);
  await assert.rejects(opening.consume(refused));
  assert.equal(await opening.rearm(intent), false);
});

void test('Payments checks the finalized charge for the original dispatched chat after restart', async () => {
  const environment = {
    GYBLOS_HOME: await mkdtemp(join(tmpdir(), 'gyb-review-')),
  };
  let saved: string | undefined;
  const files = {
    read: async () => saved,
    write: async (text: string) => {
      saved = text;
    },
  };
  const opening = desktopOpening(environment);
  const intent = randomUUID();
  const binding = {
    channelId: '1'.repeat(32),
    requestId: 'aa'.repeat(16),
    sellerNodeId: 'bb'.repeat(32),
    baseAtomic: '0',
  };
  await new X402Budget(files, opening).reserve('message-id', policy, intent);
  await opening.consume(intent, binding);
  const restarted = new X402Budget(files, opening);
  const unavailable = async () => undefined;
  assert.deepEqual(
    await Promise.all([
      restarted.review(unavailable),
      restarted.review(unavailable),
    ]),
    [false, false],
  );
  const doubted = await restarted.summary();
  assert.equal(doubted.blocked, false);
  assert.deepEqual(
    doubted.uncertain?.map((item) => item.id),
    ['message-id'],
  );
  assert.equal(
    await restarted.review(async (ref) => {
      assert.deepEqual(ref, binding);
      return { chargeAtomic: '0', transaction: '1'.repeat(64) };
    }),
    true,
  );
  const settled = await restarted.summary();
  assert.equal(settled.blocked, false);
  assert.deepEqual(settled.uncertain ?? [], []);
});

void test('Payments records the confirmed desktop charge when another seller still needs review', async (t) => {
  const opening = desktopOpening({
    GYBLOS_HOME: await mkdtemp(join(tmpdir(), 'gyb-paid-review-')),
  });
  let saved: string | undefined;
  const files = {
    read: async () => saved,
    write: async (text: string) => {
      saved = text;
    },
  };
  const intent = randomUUID();
  await new X402Budget(files, opening).reserve(
    'reviewed-message',
    policy,
    intent,
  );
  await opening.consume(intent, {
    channelId: '1'.repeat(32),
    requestId: 'aa'.repeat(16),
    sellerNodeId: 'bb'.repeat(32),
    baseAtomic: '0',
  });
  const budget = new X402Budget(files, opening);
  const client = devnetClient(budget);
  t.mock.method(client, 'policy', () => policy);
  const reconcile = t.mock.method(client, 'reconcileReviewedPool', async () => {
    assert.equal((await budget.summary()).blocked, false);
    throw new Error('a different channel is unresolved');
  });
  const frame = {};
  const handle = createX402Handlers(
    client,
    budget,
    { contents: frame, mainFrame: () => frame, destroyed: () => false },
    async () => {},
    {
      start: async () => {},
      review: async () => ({ chargeAtomic: '1', transaction: '1'.repeat(64) }),
    },
  );
  const result = await handle({ sender: frame, senderFrame: frame }, [
    { action: X402_ACTION.REVIEW },
  ]);
  assert.equal(reconcile.mock.callCount(), 1);
  assert.equal(result.summary.blocked, false);
  assert.equal(result.summary.records.at(-1)?.chargeAtomic, '1');
  assert.match(result.error ?? '', /payment is confirmed/i);
  reconcile.mock.mockImplementation(async () => {});
  const checked = await handle({ sender: frame, senderFrame: frame }, [
    { action: X402_ACTION.REVIEW },
  ]);
  assert.equal(reconcile.mock.callCount(), 2);
  assert.equal(checked.error, undefined);
  assert.equal(checked.summary.records.length, result.summary.records.length);
});

void test('retiring a desktop request cannot race an authorized channel switch', async () => {
  const env = { GYBLOS_HOME: await mkdtemp(join(tmpdir(), 'gyb-switch-')) };
  const permission = desktopOpening(env);
  const id = randomUUID();
  await permission.arm(id);
  await permission.whileArmed(id, async () => {
    await assert.rejects(permission.retire(id));
  });
  assert.equal(await permission.retire(id), true);
  await assert.rejects(
    permission.whileArmed(id, async () =>
      assert.fail('retired channel switch'),
    ),
  );
});
