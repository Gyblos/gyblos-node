import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { record } from '@gyblos/gateway/contract';
import { verifyFreeCreditGrant } from '@gyblos/protocol/free-credit';

import { seller } from './support/free-credits-fixture';
import {
  reportBody,
  reserveBody,
  USE_A,
} from './support/free-credits-usage-helpers';
import { asMap, sampleChat } from './support/gateway';
import { openGateway } from './support/gateway-open';
import { promotionIssuer } from './support/gateway-promotion-issuer';

const model = WELCOME_NODES[0].id;
const chat = { ...sampleChat, model };
const claim = { confirm: true, models: [model] };

async function setup(t: TestContext, age = '2017-07-10T12:00:00Z') {
  const service = promotionIssuer(t);
  const { buyerNode } = service;
  const grants: string[] = [];
  let announced = buyerNode;
  let invalidPrice = false;
  const f = await openGateway(
    t,
    async (_, command, body) => {
      if (command === 'models')
        return Response.json({
          buyerNode: announced,
          models: [
            { id: sampleChat.model, trial: false },
            {
              id: model,
              trial: true,
              prices: {
                inputAtomicPerMtok: '1000',
                outputAtomicPerMtok: '2000',
                ...(invalidPrice && { cachedInputAtomicPerMtok: '0' }),
              },
            },
          ],
        });
      assert.equal(command, 'chat');
      assert.ok(record(body));
      if (body.model === sampleChat.model) assert.ok(!('promotion' in body));
      else {
        assert.ok(record(body.chat) && body.chat.model === model);
        assert.ok(
          record(body.promotion) && typeof body.promotion.grant === 'string',
        );
        grants.push(body.promotion.grant);
      }
      return Response.json({
        choices: [{ message: { content: 'ok' } }],
        usage: {
          prompt_tokens: 7,
          completion_tokens: 3,
          prompt_tokens_details: {
            cached_tokens: body.model === sampleChat.model ? 0 : 5,
          },
        },
      });
    },
    age,
  );
  const config = Object.assign(f.env, {
    SHARED_BUYERS: JSON.stringify([
      { ...f.slot, buyerNode, promotions: [model] },
    ]),
    PROMOTION_SIGNING_KEY: service.signingKey,
    PROMOTION_CREDITS: { fetch: service.fetch },
  });
  return {
    ...f,
    config,
    service,
    grants,
    invalidPrice() {
      invalidPrice = true;
    },
    drift() {
      announced = '00'.repeat(32);
    },
  };
}

void test('one explicit grant per GitHub identity follows its keys while a shared buyer spends independent signed grants', async (t) => {
  const f = await setup(t);
  const { credit, grantPublicKey } = f.service;
  const a = await f.join(341);
  const b = await f.join(342);
  assert.deepEqual(credit.dump('credit_grants'), []);
  assert.equal((await a.chat()).status, 200);
  assert.equal((await a.chat(chat)).status, 402);
  const receipt = await asMap(await a.consoleCall('trial', claim));
  assert.equal(receipt.state, 'granted');
  assert.equal(receipt.remaining, 5000000);
  assert.ok(!('grant' in receipt));
  const otherKey = await f.join(341);
  assert.deepEqual(await asMap(await otherKey.consoleCall('trial')), receipt);
  assert.deepEqual(
    (await asMap(await b.consoleCall('trial'))).state,
    'eligible',
  );
  assert.equal((await b.chat(chat)).status, 402);
  assert.equal((await b.consoleCall('trial', claim)).status, 200);
  assert.equal(credit.dump('credit_grants').length, 2);
  assert.equal((await otherKey.chat(chat)).status, 200);
  assert.equal((await b.chat(chat)).status, 200);
  assert.equal(f.grants.length, 2);
  const [first, second] = await Promise.all(
    f.grants.map((value) => verifyFreeCreditGrant(value, grantPublicKey)),
  );
  assert.ok(first && second);
  assert.equal(first.buyer, second.buyer);
  assert.notEqual(first.grantId, second.grantId);
  const catalog = await asMap(await a.api('models'));
  assert.ok(Array.isArray(catalog.data));
  assert.deepEqual(
    catalog.data.filter(record).map((row) => row.funding),
    ['free', 'welcome'],
  );
  const [free, welcome] = catalog.data.filter(record);
  assert.equal(free?.cachedInputMicrosPerMillion, undefined);
  assert.equal(welcome?.cachedInputMicrosPerMillion, undefined);
  assert.equal(welcome?.inputMicrosPerMillion, 1000);
  assert.equal(welcome?.outputMicrosPerMillion, 2000);
  credit.terms.designatedSellers[0] = seller.address;
  const use = await reserveBody(f.grants[0]!, {
    modelId: model,
    cachedInput: 0,
  });
  assert.equal((await credit.post('/v1/grants/reserve', use)).status, 200);
  assert.equal(
    (
      await credit.post(
        '/v1/grants/report',
        await reportBody(USE_A, 7, seller, seller.address, 3, 5),
      )
    ).status,
    200,
  );
  assert.equal((await asMap(await a.consoleCall('trial'))).remaining, 4999995);
  assert.equal((await asMap(await b.consoleCall('trial'))).remaining, 5000000);
  assert.equal((await a.chat()).status, 200);
  assert.equal((await asMap(await a.consoleCall('trial'))).remaining, 4999995);
  const summary = await asMap(await a.consoleCall('summary'));
  for (const item of [catalog, receipt, summary]) {
    for (const secret of [
      ...f.grants,
      f.service.buyerNode,
      f.service.signingKey,
    ])
      assert.ok(!JSON.stringify(item).includes(secret));
  }
  assert.equal(
    f.db.raw.prepare('SELECT count(*) AS n FROM managed_calls').get()?.n,
    0,
  );
});

void test('a slot with a changed buyer identity cannot claim and a disconnected issuer never blocks zero-price calls', async (t) => {
  const f = await setup(t);
  const a = await f.join(491);
  f.drift();
  assert.equal((await a.consoleCall('trial', claim)).status, 503);
  assert.deepEqual(f.service.credit.dump('credit_grants'), []);
  f.config.PROMOTION_CREDITS.fetch = async () => {
    throw Error('offline');
  };
  assert.equal((await a.chat()).status, 200);
});

void test('ineligible accounts keep their free access without allocating a campaign place', async (t) => {
  const f = await setup(t, new Date(Date.now() - 60000).toISOString());
  const a = await f.join(379);
  assert.equal(
    (await asMap(await a.consoleCall('trial', claim))).state,
    'young',
  );
  assert.deepEqual(f.service.credit.dump('credit_grants'), []);
  assert.equal((await a.chat()).status, 200);
});

void test('simultaneous welcome confirmations recover the same balance and cannot charge a free request', async (t) => {
  const f = await setup(t);
  const a = await f.join(625);
  const both = await Promise.all([
    a.consoleCall('trial', claim),
    a.consoleCall('trial', claim),
  ]);
  assert.deepEqual(
    await Promise.all(
      both.map(async (response) => (await asMap(response)).state),
    ),
    ['granted', 'granted'],
  );
  assert.equal(f.service.credit.dump('credit_grants').length, 1);
  const repeated = await asMap(await a.consoleCall('trial', claim));
  assert.equal(repeated.state, 'granted');
  f.config.PROMOTION_CREDITS.fetch = async () => {
    throw Error('offline');
  };
  assert.equal((await a.chat(chat)).status, 503);
  assert.equal((await a.chat()).status, 200);
  assert.deepEqual(f.grants, []);
});

void test('the claim must still match the promotional models the user reviewed before pinning a buyer', async (t) => {
  const f = await setup(t);
  const a = await f.join(343);
  const preview = await asMap(await a.consoleCall('trial'));
  assert.deepEqual(preview.models, [model]);
  const stale = await a.consoleCall('trial', {
    confirm: true,
    models: [WELCOME_NODES[1].id],
  });
  assert.equal(stale.status, 409);
  assert.equal((await a.consoleCall('trial', { confirm: true })).status, 400);
  assert.deepEqual(f.service.credit.dump('credit_grants'), []);
  assert.equal(
    f.db.raw.prepare('SELECT buyer_node FROM promotion_members').get()
      ?.buyer_node,
    null,
  );
  assert.equal((await a.consoleCall('trial', claim)).status, 200);
});

void test('a campaign-only pool needs an issuer before it can open registration', async (t) => {
  const f = await openGateway(t);
  f.env.SHARED_BUYERS = JSON.stringify([
    { ...f.slot, buyerNode: '45'.repeat(32), models: [], promotions: [model] },
  ]);
  assert.equal(
    (await asMap(await f.request('/api/console/device'))).open,
    undefined,
  );
  f.env.SHARED_BUYERS = JSON.stringify([
    { ...f.slot, buyerNode: '45'.repeat(32), promotions: [model] },
  ]);
  assert.equal(
    (await asMap(await f.request('/api/console/device'))).open,
    true,
  );
});

void test('web invitations change the active workspace while the GitHub account keeps its only grant', async (t) => {
  const f = await setup(t);
  const first = await f.join(717);
  f.env.ACCOUNTS = JSON.stringify([
    { login: 'web', id: '717', managedOnly: true },
  ]);
  const invited = await f.join(717);
  assert.equal((await first.chat(chat)).status, 401);
  const claimed = await asMap(await invited.consoleCall('trial', claim));
  assert.equal(claimed.state, 'granted');
  assert.equal((await invited.chat(chat)).status, 200);
  f.env.ACCOUNTS = '[]';
  assert.equal((await invited.chat(chat)).status, 401);
  assert.deepEqual(await asMap(await first.consoleCall('trial')), claimed);
  assert.equal((await first.chat(chat)).status, 200);
  assert.equal(f.grants[0], f.grants[1]);
  assert.equal(f.service.credit.dump('credit_grants').length, 1);
});

void test('a pre-quote cached input rate cannot qualify a campaign or hide free models', async (t) => {
  const f = await setup(t);
  const user = await f.join(812);
  f.invalidPrice();
  assert.equal((await user.consoleCall('trial', claim)).status, 503);
  assert.deepEqual(f.service.credit.dump('credit_grants'), []);
  const catalog = await asMap(await user.api('models'));
  assert.ok(Array.isArray(catalog.data));
  assert.deepEqual(
    catalog.data.filter(record).map((row) => row.funding),
    ['free'],
  );
});

void test('free and sponsored models report cache reads separately for a shared account', async (t) => {
  const f = await setup(t);
  const a = await f.join(351);
  assert.equal((await a.consoleCall('trial', claim)).status, 200);
  assert.equal((await a.chat()).status, 200);
  assert.equal((await a.chat(chat)).status, 200);
  const summary = await asMap(await a.consoleCall('summary'));
  assert.ok(Array.isArray(summary.byModel) && Array.isArray(summary.recent));
  for (const rows of [summary.byModel, summary.recent]) {
    const entries = rows.filter(record);
    assert.equal(
      entries.find((item) => item.model === sampleChat.model)
        ?.cachedInputTokens,
      0,
    );
    assert.equal(
      entries.find((item) => item.model === model)?.cachedInputTokens,
      5,
    );
  }
  assert.ok(Array.isArray(summary.byKey));
  const [key] = summary.byKey.filter(record);
  assert.equal(key?.cachedInputTokens, 5);
  assert.equal(key?.cacheReportedInputTokens, 14);
  assert.equal(key?.cacheReportedRequests, 2);
});
