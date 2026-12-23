import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { CHAT_FAILURE } from '@gyblos/desktop/chat-archive-model';
import { createX402Handlers } from '@gyblos/desktop/x402-handlers';
import { X402_ACTION } from '@gyblos/desktop/x402-model';
import { BUYER_API, type BuyerSellerChoice } from '@gyblos/protocol/buyer-api';

import { batchDeferred } from './support/batch-deferred';
import { devnetClient } from './support/desktop-network';
import { budget, policy, reply, token } from './support/desktop-paid-chat';

const PRICES = { inputAtomicPerMtok: '20', outputAtomicPerMtok: '80' };
const LISTED_MS = 1000;

async function slowPreparation(
  t: TestContext,
  read: (listed: BuyerSellerChoice) => Promise<BuyerSellerChoice | undefined>,
) {
  const sent: BuyerSellerChoice[] = [];
  const ledger = budget();
  const listed: BuyerSellerChoice = {
    modelId: policy.model,
    variant: null,
    quantization: null,
    owner: policy.payer,
    nodeId: 'a'.repeat(64),
    contextTokens: 2048,
    ...PRICES,
    expiresAt: 0,
  };
  const client = devnetClient(ledger, async (url, options) => {
    const { pathname } = new URL(String(url));
    if (options?.method !== 'POST')
      return Response.json(
        { ...policy, depositAtomic: '10000', lifetimeMs: 3600000 },
        {
          headers: {
            [BUYER_API.PAID_PREPARATION_HEADER]:
              BUYER_API.PAID_PREPARATION_PATH,
          },
        },
      );
    if (pathname === BUYER_API.PAID_PREPARATION_PATH) {
      await delay(Math.max(0, listed.expiresAt - Date.now()) + 1);
      return new Response(null, { status: 204 });
    }
    sent.push(JSON.parse(String(options.body))[BUYER_API.SELLER_CHOICE_FIELD]);
    return Response.json(reply());
  });
  t.after(() => client.close());
  await client.connect('http://127.0.0.1:8090/v1/chat/completions', token);
  await client.authorize('1000');
  listed.expiresAt = Date.now() + LISTED_MS;
  let reads = 0;
  const frame = {};
  const handler = createX402Handlers(
    client,
    ledger,
    { contents: frame, mainFrame: () => frame, destroyed: () => false },
    async () => {},
    undefined,
    undefined,
    undefined,
    () => (reads++ ? read(listed) : { ...listed }),
  );
  const asked = handler({ sender: frame, senderFrame: frame }, [
    {
      action: X402_ACTION.SEND,
      id: 'waited',
      prompt: 'Hello',
      offerId: 'b'.repeat(64),
      model: policy.model,
      policyId: client.policy()?.policyId,
      shownPrices: PRICES,
    },
  ]);
  return { asked, client, ledger, sent };
}

void test('a question whose listing expires while the buyer prepares is sent on the renewed listing', async (t) => {
  const { asked, sent } = await slowPreparation(t, async (listed) => ({
    ...listed,
    expiresAt: Date.now() + 60_000,
  }));
  const result = await asked;
  assert.equal(result.error, undefined);
  assert.equal(result.reply?.text, 'Hello from the model');
  assert.equal(sent.length, 1);
  assert.ok(sent[0]!.expiresAt > Date.now());
});

void test('a listing renewed at a higher price during the wait is refused before sending', async (t) => {
  const { asked, ledger, sent } = await slowPreparation(t, async (listed) => ({
    ...listed,
    inputAtomicPerMtok: '2000',
    expiresAt: Date.now() + 60_000,
  }));
  const result = await asked;
  assert.equal(result.reply, undefined);
  assert.ok(result.error);
  assert.deepEqual(sent, []);
  assert.equal((await ledger.summary()).blocked, false);
});

void test('a listing its seller did not renew during the wait asks for a new selection', async (t) => {
  const { asked, ledger, sent } = await slowPreparation(
    t,
    async () => undefined,
  );
  assert.equal((await asked).failureReason, CHAT_FAILURE.STALE_OFFER);
  assert.deepEqual(sent, []);
  assert.equal((await ledger.summary()).blocked, false);
});

void test('Stop while the listing is read again sends nothing', async (t) => {
  const reading = batchDeferred<void>();
  const release = batchDeferred<void>();
  const { asked, client, ledger, sent } = await slowPreparation(
    t,
    async (listed) => {
      reading.resolve();
      await release.promise;
      return { ...listed, expiresAt: Date.now() + 60_000 };
    },
  );
  await Promise.race([reading.promise, asked]);
  assert.equal(client.stop('waited'), true);
  release.resolve();
  assert.equal((await asked).reply, undefined);
  assert.deepEqual(sent, []);
  assert.equal((await ledger.summary()).blocked, false);
});
