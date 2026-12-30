import assert from 'node:assert/strict';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { CREDIT_CODES } from '@gyblos/free-credits/constants';
import { createPromotionBudget } from '@gyblos/node/free-offers';
import { FREE_CREDIT, FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import {
  creditOfferDigest,
  signFreeCreditClaim,
} from '@gyblos/protocol/free-credit';

import {
  buyer,
  claimGrant,
  config,
  fixture,
  OLD_ACCOUNT,
  seller,
  stranger,
  T0,
} from './support/free-credits-fixture';
import {
  BUDGET,
  remaining,
  reportBody,
  reserveBody,
  USE_A,
  USE_B,
  USE_C,
} from './support/free-credits-usage-helpers';
import { promotionIssuer } from './support/gateway-promotion-issuer';
import { welcomeFixture } from './support/welcome-spending';

const { reservePath, reportPath } = FREE_CREDIT;

async function gatewayClaim(t: TestContext) {
  const pilot = promotionIssuer(t, [buyer.address], T0);
  const { gateway } = pilot.credit.terms;
  assert.ok(gateway);
  const credit = fixture({ config: config({ gateway }) });
  t.after(() => credit.sqlite.raw.close());
  const claimToken = await signFreeCreditClaim(
    {
      accountId: 101,
      createdAt: Date.parse(OLD_ACCOUNT),
      issuedAt: T0,
      offerDigest: await creditOfferDigest(credit.terms),
      buyer: buyer.address,
      claim: true,
    },
    pilot.issuer.signer,
  );
  const reply = await credit.post(FREE_CREDIT.claimPath, { claimToken });
  assert.equal(reply.status, 200);
  const grant = reply.body.grant;
  assert.ok(typeof grant === 'string');
  return { credit, grant, user: buyer };
}

void test('a gateway grant requires the signed cache rate and a matching report even after a retry', async (t) => {
  const { credit, grant } = await gatewayClaim(t);
  const body = await reserveBody(grant, { cachedInput: 0 });
  const ordinary = await reserveBody(grant);
  const changed = await credit.post(reservePath, {
    ...body,
    use: ordinary.use,
  });
  assert.equal(changed.body.error, CREDIT_CODES.BUYER_SIGNATURE_INVALID);
  const mixed = await credit.post(reservePath, {
    ...body,
    sellerSignature: ordinary.sellerSignature,
  });
  assert.equal(mixed.body.error, CREDIT_CODES.SELLER_SIGNATURE_INVALID);
  assert.equal(remaining(credit), BUDGET);
  assert.equal((await credit.post(reservePath, body)).status, 200);
  assert.equal((await credit.post(reservePath, body)).status, 409);
  const downgraded = await reportBody(USE_A, 10);
  assert.equal((await credit.post(reportPath, downgraded)).status, 400);
  assert.equal(remaining(credit), BUDGET - body.use.maxUsdMicros);
  const report = await reportBody(USE_A, 10, seller, seller.address, 0, 4);
  assert.equal((await credit.post(reportPath, report)).status, 200);
  assert.equal((await credit.post(reportPath, report)).status, 409);
  assert.equal(remaining(credit), BUDGET - 6);
});

async function offers(t: TestContext, home: string) {
  const claim = await gatewayClaim(t);
  const { credit } = claim;
  const gateway = await welcomeFixture(
    false,
    false,
    false,
    undefined,
    { price: '0' },
    claim,
  );
  const desktop = await welcomeFixture(
    false,
    false,
    false,
    undefined,
    undefined,
    {
      credit,
      grant: await claimGrant(credit, stranger, 102),
      user: stranger,
    },
  );
  const open = () =>
    createPromotionBudget(
      { GYBLOS_HOME: home },
      () => T0,
      () => {},
    );
  return {
    credit,
    gateway,
    desktop,
    open,
    async serve(
      offer: typeof gateway,
      requestId: string,
      limit: number,
      budget = open(),
    ) {
      offer.live.offer.promotionBudgetUsdMicros = limit;
      const request = await offer.ask({ requestId });
      return offer
        .serve(undefined, budget)
        .respond(request, offer.peer, t.signal);
    },
  };
}

void test('a gateway cache discount releases the unused private seller hold once for a desktop buyer after restart', async (t) => {
  await using home = await mkdtempDisposable(join(tmpdir(), 'promotion-'));
  const { credit, gateway, desktop, serve } = await offers(t, home.path);
  const posted = t.mock.method(credit, 'post');
  const engine = gateway.live.engine;
  const generate = engine.generate.bind(engine);
  engine.generate = async (input) => {
    const answer = await generate(input);
    return {
      ...answer,
      usage: { ...answer.usage, inputTokens: 5, cachedInputTokens: 4 },
    };
  };
  const reply = await serve(gateway, USE_A, 39);
  assert.equal(reply.result?.usage.cachedInputTokens, 4);
  assert.deepEqual(gateway.calls, [reservePath, 'generate', reportPath]);
  const request = posted.mock.calls[0]?.arguments[1];
  assert.ok(request && typeof request === 'object');
  assert.deepEqual(Object.keys(request).sort(), [
    'grant',
    'sellerSignature',
    'use',
    'useSignature',
  ]);
  const [stored] = credit.dump('credit_reservations');
  assert.equal(stored?.reserved_usd_micros, 1000);
  assert.equal(stored?.actual_usd_micros, 14);
  assert.equal(stored?.cached_input_usd_micros_per_million, 0);
  assert.equal(
    (await serve(desktop, USE_B, 39)).error?.code,
    FREE_EXECUTION_CODES.DAILY_CAP,
  );
  assert.deepEqual(desktop.calls, []);
  assert.equal((await serve(desktop, USE_C, 40)).result?.text, 'answer');
  const balances = credit
    .dump('credit_grants')
    .map((row) => row.remaining_usd_micros);
  assert.deepEqual(balances.sort(), [BUDGET - 18, BUDGET - 14]);
});

void test('a gateway grant and a desktop grant racing for one model share one local seller limit', async (t) => {
  await using home = await mkdtempDisposable(join(tmpdir(), 'promotion-'));
  const { credit, gateway, desktop, open, serve } = await offers(t, home.path);
  const budget = open();
  const replies = await Promise.all([
    serve(gateway, USE_A, 26, budget),
    serve(desktop, USE_B, 26, budget),
  ]);
  assert.equal(
    replies.filter((reply) => reply.result?.text === 'answer').length,
    1,
  );
  assert.equal(
    replies.filter(
      (reply) => reply.error?.code === FREE_EXECUTION_CODES.DAILY_CAP,
    ).length,
    1,
  );
  assert.equal(credit.dump('credit_reservations').length, 1);
  assert.equal(
    credit
      .dump('credit_grants')
      .filter((row) => row.remaining_usd_micros === BUDGET).length,
    1,
  );
});
