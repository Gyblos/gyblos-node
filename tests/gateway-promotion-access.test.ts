import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';

import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { record } from '@gyblos/gateway/contract';
import { verifyFreeCreditClaim } from '@gyblos/protocol/free-credit';
import { publicAddressFromHex } from '@gyblos/protocol/public-validation';

import { asMap, sampleChat } from './support/gateway';
import { openGateway, sharedSlot } from './support/gateway-open';

const model = WELCOME_NODES[0].id;
const chat = { ...sampleChat, model };
const buyerNode = '23'.repeat(32);

void test('shared welcome requires a confirmed claim, verified GitHub age and an available promotional offer', async (t) => {
  const f = await openGateway(
    t,
    async (_, command) => {
      assert.equal(command, 'models');
      return Response.json({ buyerNode, models: [{ id: model, trial: true }] });
    },
    '2018-04-30T00:00:00Z',
  );
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const seen: boolean[] = [];
  Object.assign(f.env, {
    SHARED_BUYERS: JSON.stringify([
      { ...f.slot, models: [], buyerNode, promotions: [model] },
    ]),
    PROMOTION_SIGNING_KEY: privateKey
      .export({ format: 'der', type: 'pkcs8' })
      .toString('base64'),
    PROMOTION_CREDITS: {
      fetch: async (request: Request) => {
        const body: unknown = await request.json();
        assert.ok(record(body) && typeof body.claimToken === 'string');
        const { claimToken } = body;
        const claim = await verifyFreeCreditClaim(
          claimToken,
          publicAddressFromHex(
            publicKey
              .export({ format: 'der', type: 'spki' })
              .subarray(-32)
              .toString('hex'),
          ),
        );
        assert.equal(claim.createdAt, Date.parse('2018-04-30T00:00:00Z'));
        assert.equal(claim.accountId, 700);
        assert.equal(claim.buyer, publicAddressFromHex(buyerNode));
        seen.push(claim.claim);
        return Response.json({
          status: 'eligible',
          valueUsdMicros: 5000000,
          grantTtlDays: 30,
        });
      },
    },
  });
  const user = await f.join(700);
  assert.equal(
    (await asMap(await user.consoleCall('summary'))).promotions,
    true,
  );
  assert.equal(seen.length, 0);
  assert.equal((await user.consoleCall('trial', {})).status, 400);
  assert.deepEqual(await asMap(await user.consoleCall('trial')), {
    state: 'eligible',
    models: [model],
  });
  assert.deepEqual(seen, [false]);
  assert.equal((await user.chat(chat)).status, 402);
  assert.deepEqual([...seen], [false]);
});

void test('shared slots reject unknown, duplicate or mixed free and promotional assignments', async (t) => {
  const f = await openGateway(t);
  for (const slots of [
    [{ ...f.slot, buyerNode, promotions: ['unlisted'] }],
    [{ ...f.slot, buyerNode, promotions: [model, model] }],
    [
      { ...f.slot, buyerNode, promotions: [model] },
      { ...sharedSlot('free-b'), models: [model] },
    ],
    [{ ...f.slot, models: [], promotions: [] }],
  ]) {
    f.env.SHARED_BUYERS = JSON.stringify(slots);
    assert.equal(
      (await asMap(await f.request('/api/console/device'))).open,
      undefined,
    );
  }
});

void test('an unusable campaign signer or service disables campaign-only signup and preserves free supply', async (t) => {
  const f = await openGateway(t);
  const sponsored = { ...f.slot, buyerNode, promotions: [model] };
  const wrong = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    .privateKey.export({ format: 'der', type: 'pkcs8' })
    .toString('base64');
  const valid = generateKeyPairSync('ed25519')
    .privateKey.export({ format: 'der', type: 'pkcs8' })
    .toString('base64');
  let calls = 0;
  const service = {
    fetch: async () => {
      calls++;
      return new Response(null, { status: 503 });
    },
  };
  const cases = [
    ['%', service],
    ['AAAA', service],
    [wrong, service],
    [valid, 'credits'],
    [valid, { fetch: true }],
  ] as const;
  for (const [i, [key, credits]] of cases.entries()) {
    Object.assign(f.env, {
      SHARED_BUYERS: JSON.stringify([{ ...sponsored, models: [] }]),
      PROMOTION_SIGNING_KEY: key,
      PROMOTION_CREDITS: credits,
    });
    const access = await asMap(await f.request('/api/console/device'));
    assert.equal(access.open, undefined);
    assert.equal(access.github, undefined);
    assert.equal((await f.request('/api/console/github', {})).status, 403);
    f.env.SHARED_BUYERS = JSON.stringify([sponsored]);
    const user = await f.join(760 + i);
    const summary = await asMap(await user.consoleCall('summary'));
    assert.equal(summary.promotions, undefined);
    assert.equal((await user.chat()).status, 200);
    assert.equal(calls, 0);
  }
});
