// Free execution over several offers: each offer spends its own token caps, single use spans the whole
// seller, and an offer warmed later is served from then on. Synthetic offers and quotes from the real
// control service; no engines, files or network.
import assert from 'node:assert/strict';
import test from 'node:test';

import { createControlQuote } from '@gyblos/core/control-quotes';
import { FreeSellerLedger } from '@gyblos/core/free-admission';
import { createSellerFreeOffers } from '@gyblos/node/free-offers';
import type { LiveSellerOffer } from '@gyblos/node/seller-offer-set';
import {
  FREE_CHAT_ROLES,
  FREE_CREDIT,
  FREE_EXECUTION,
  FREE_EXECUTION_CODES,
  OFFER_PRICING_KINDS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  signFreeCreditGrant,
  signFreeCreditMessage,
} from '@gyblos/protocol/free-credit';
import {
  buildFreeExecutionRequest,
  FreeExecutionError,
  verifyFreeExecutionRequest,
  welcomeUse,
} from '@gyblos/protocol/free-execution';
import { signOfferV2 } from '@gyblos/protocol/offer-v2';
import { publicAddressFromHex } from '@gyblos/protocol/public-validation';

import { controlFixture } from './support/control-fixture';
import { BUDGET, remaining } from './support/free-credits-usage-helpers';
import { publicFixture } from './support/public-records';
import {
  BUYER_NODE,
  offerControlFixture,
} from './support/seller-offer-control';
import { authorizeWelcome, welcomeFixture } from './support/welcome-spending';

async function fixture() {
  const run = await offerControlFixture();
  // 'hello' is 5 input tokens and 'answer' 6 output tokens; a request reserves 5 + maxTokens 10.
  run.a.live.offer = {
    ...run.a.live.offer,
    kind: OFFER_PRICING_KINDS.FREE,
    caps: { dailyTokenCap: 20, perBuyerCap: 20, maxOutputTokens: 4096 },
  };
  const offers: LiveSellerOffer[] = [run.a.live];
  const free = createSellerFreeOffers(() => offers, {
    owner: run.owner,
    nodeId: run.nodeId,
    now: () => run.now,
    ledger: new FreeSellerLedger(run.now - 1, 10),
  });
  const execute = async (live: LiveSellerOffer, id: number) => {
    const quoted = await run.quote(live, id);
    if (!('result' in quoted) || !quoted.result || !('offer' in quoted.result))
      throw new Error(JSON.stringify(quoted));
    const quote: SignedOfferV2 = quoted.result.offer;
    return free.respond(
      {
        version: FREE_EXECUTION.version,
        requestId: quote.offer.requestId,
        quote,
        input: {
          messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
          selection: quote.offer.selection,
          reasoning: quote.offer.reasoning,
          maxTokens: 10,
        },
      },
      BUYER_NODE,
      new AbortController().signal,
    );
  };
  return { ...run, offers, execute };
}

void test('one offer’s spent caps leave another offer’s untouched', async () => {
  const run = await fixture();
  run.offers.push(run.b.live);
  assert.equal((await run.execute(run.a.live, 1)).result?.text, 'answer');
  assert.equal(
    (await run.execute(run.a.live, 2)).error?.code,
    FREE_EXECUTION_CODES.DAILY_CAP,
  );
  const other = await run.execute(run.b.live, 3);
  assert.equal(other.error, undefined, JSON.stringify(other.error));
});

void test('a request id is single use across the seller’s offers', async () => {
  const run = await fixture();
  run.offers.push(run.b.live);
  assert.equal((await run.execute(run.a.live, 7)).error, undefined);
  assert.equal(
    (await run.execute(run.b.live, 7)).error?.code,
    FREE_EXECUTION_CODES.REPLAY,
  );
});

void test('a full seller refuses a free request without spending its id, its caps or its buyer place', async () => {
  const run = await fixture();
  const reserve = run.a.live.reserve;
  let full = true;
  run.a.live.reserve = () => (full ? undefined : reserve());
  assert.equal(
    (await run.execute(run.a.live, 1)).error?.code,
    FREE_EXECUTION_CODES.BUSY,
  );
  full = false;
  assert.equal((await run.execute(run.a.live, 1)).result?.text, 'answer');
});

void test('an offer not yet warmed is UNSUPPORTED, then served once it is added', async () => {
  const run = await fixture();
  assert.equal(
    (await run.execute(run.b.live, 1)).error?.code,
    FREE_EXECUTION_CODES.UNSUPPORTED,
  );
  run.offers.push(run.b.live);
  assert.equal((await run.execute(run.b.live, 2)).error, undefined);
});

void test('an offer’s caps survive while it leaves and rejoins the served offers', async () => {
  const run = await fixture();
  assert.equal((await run.execute(run.a.live, 1)).error, undefined);
  run.offers.splice(0);
  run.offers.push(run.a.live);
  assert.equal(
    (await run.execute(run.a.live, 2)).error?.code,
    FREE_EXECUTION_CODES.DAILY_CAP,
  );
});

void test('welcome spending reserves before inference, reports measured tokens and rejects replay', async () => {
  const { calls, credit, request, serve, peer, prices } =
    await welcomeFixture();
  const signal = new AbortController().signal;
  const service = serve();
  const response = await service.respond(request, peer, signal);
  assert.equal(response.result?.text, 'answer');
  assert.deepEqual(calls, [
    '/v1/grants/reserve',
    'generate',
    '/v1/grants/report',
  ]);
  const cost = Math.ceil(
    (5 * Number(prices.inputAtomicPerMtok) +
      6 * Number(prices.outputAtomicPerMtok)) /
      1000000,
  );
  assert.equal(remaining(credit), BUDGET - cost);
  assert.ok((await service.respond(request, peer, signal)).error);
  assert.equal(calls.length, 3);
});
void test('the same model on another node and a refused reservation never generate', async () => {
  const { calls, credit, request, serve, peer } = await welcomeFixture(true);
  const signal = new AbortController().signal;
  assert.ok((await serve(BUYER_NODE).respond(request, peer, signal)).error);
  assert.deepEqual(calls, []);
  assert.ok((await serve().respond(request, peer, signal)).error);
  assert.deepEqual(calls, ['/v1/grants/reserve']);
  assert.equal(remaining(credit), BUDGET);
});

void test('a priced quote on free transport requires credit signed by its authenticated buyer node', async () => {
  const source = await controlFixture();
  const buyer = publicFixture();
  const buyerNodeId = buyer.catalog.nodeId;
  source.request.params.buyerNodeId = buyerNodeId;
  source.context.remoteNodeId = buyerNodeId;
  const quote = await createControlQuote(
    source.request,
    source.context,
    source.ownerSigner,
  );
  const grant = await signFreeCreditGrant(
    {
      version: FREE_CREDIT.version,
      grantId: 'a'.repeat(32),
      buyer: publicAddressFromHex(buyerNodeId),
      valueUsdMicros: 1000,
      issuedAt: quote.offer.issuedAt,
    },
    source.ownerSigner,
    quote.offer.owner,
  );
  const credit = await authorizeWelcome(quote, grant, buyer.signer);
  const input = {
    messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
    maxTokens: 10,
  };
  const trust = {
    owner: quote.offer.owner,
    nodeId: quote.offer.nodeId,
    remoteNodeId: buyerNodeId,
    now: quote.offer.issuedAt,
  };
  const request = buildFreeExecutionRequest(quote, input, credit);
  assert.deepEqual(await verifyFreeExecutionRequest(request, trust), request);
  assert.throws(() => buildFreeExecutionRequest(quote, input));
  await assert.rejects(
    verifyFreeExecutionRequest(
      {
        ...request,
        credit: {
          grant,
          useSignature: await signFreeCreditMessage(
            'use',
            welcomeUse(quote, grant),
            source.ownerSigner,
          ),
        },
      },
      trust,
    ),
  );
  await assert.rejects(
    verifyFreeExecutionRequest(request, {
      ...trust,
      remoteNodeId: '3'.repeat(64),
    }),
  );
});
void test('a lost report reply repeats only the identical report and leaves one debit', async () => {
  const { serve, peer, credit, request, calls } = await welcomeFixture(
    false,
    true,
  );
  const result = await serve().respond(
    request,
    peer,
    new AbortController().signal,
  );
  assert.equal(result.result?.text, 'answer');
  assert.deepEqual(calls, [
    FREE_CREDIT.reservePath,
    'generate',
    FREE_CREDIT.reportPath,
    FREE_CREDIT.reportPath,
  ]);
  assert.equal(credit.dump('credit_reservations').length, 1);
  assert.equal(remaining(credit), BUDGET - 18);
});
void test('a rejected generation returns the entire welcome reservation', async () => {
  const { serve, peer, credit, request, live } = await welcomeFixture();
  live.engine.generate = async () => {
    throw new Error('synthetic');
  };
  assert.ok(
    (await serve().respond(request, peer, new AbortController().signal)).error,
  );
  assert.equal(remaining(credit), BUDGET);
  assert.equal(credit.dump('credit_reservations')[0]?.actual_usd_micros, 0);
});
void test('expiry during a welcome reservation cancels before generation and refunds', async () => {
  const { expire, serve, peer, credit, request, calls } =
    await welcomeFixture();
  expire();
  const response = await serve().respond(
    request,
    peer,
    new AbortController().signal,
  );
  assert.equal(response.error?.code, FREE_EXECUTION_CODES.EXPIRED);
  assert.deepEqual(calls, [FREE_CREDIT.reservePath, FREE_CREDIT.reportPath]);
  assert.equal(remaining(credit), BUDGET);
});

void test('denied reserve preserves replay protection and leaves the one daily peer slot available', async () => {
  const { ledger, request, serve, peer } = await welcomeFixture(true);
  const signal = new AbortController().signal;
  const service = serve();
  assert.ok((await service.respond(request, peer, signal)).error);
  assert.equal(
    (await service.respond(request, peer, signal)).error?.code,
    FREE_EXECUTION_CODES.REPLAY,
  );
  const offer = { ...request.quote.offer, buyerNodeId: BUYER_NODE };
  const ticket = ledger.admit(
    { ...request, quote: { ...request.quote, offer } },
    offer.issuedAt,
  );
  ticket.spend();
  ticket.start()();
});
void test('a welcome refund failure preserves the primary error and emits only bounded diagnostics', async () => {
  const { diagnostics, failReports, request, serve, peer, live } =
    await welcomeFixture();
  failReports();
  live.engine.generate = async () => {
    throw new FreeExecutionError(FREE_EXECUTION_CODES.LIMIT);
  };
  const response = await serve().respond(
    request,
    peer,
    new AbortController().signal,
  );
  assert.equal(response.error?.code, FREE_EXECUTION_CODES.LIMIT);
  assert.match(JSON.stringify(diagnostics), /report/u);
  assert.doesNotMatch(
    JSON.stringify(diagnostics),
    /secret|hello|grant|signature/iu,
  );
});
void test('a definitive report conflict cannot publish text', async () => {
  const { reject, serve, request, peer, calls } = await welcomeFixture();
  reject();
  const response = await serve().respond(
    request,
    peer,
    new AbortController().signal,
  );
  assert.ok(response.error);
  assert.equal(
    calls.filter((path) => path === FREE_CREDIT.reportPath).length,
    1,
  );
});
void test('metered cost beyond the signed bound cannot strand a reservation', async () => {
  const { live, serve, request, peer, credit } = await welcomeFixture();
  live.meter = {
    ...live.meter,
    usage: () => ({ outputTokens: 6, inputTokens: 1500 }),
  };
  const response = await serve().respond(
    request,
    peer,
    new AbortController().signal,
  );
  assert.equal(response.error?.code, FREE_EXECUTION_CODES.LIMIT);
  assert.equal(remaining(credit), BUDGET);
});

void test('welcome passes the signed reasoning level to the engine', async () => {
  const { live, serve, request, peer, credit } = await welcomeFixture(
    false,
    false,
    true,
  );
  const generate = live.engine.generate.bind(live.engine);
  let observed: unknown;
  live.engine.generate = async (input) => {
    observed = input.reasoning;
    return { ...(await generate(input)), reasoning: 'x' };
  };
  const response = await serve().respond(
    request,
    peer,
    new AbortController().signal,
  );
  assert.equal(response.result?.text, 'answer');
  assert.equal(observed, REASONING_LEVELS.LOW);
  assert.equal(Object.hasOwn(response.result ?? {}, 'reasoning'), false);
  assert.equal(credit.dump('credit_reservations').length, 1);
  assert.ok(remaining(credit) < BUDGET);
});
void test('welcome recovers a disconnected report body with one debit', async () => {
  const { serve, peer, credit, request, calls } = await welcomeFixture(
    false,
    'body',
  );
  const result = await serve().respond(
    request,
    peer,
    new AbortController().signal,
  );
  assert.equal(result.result?.text, 'answer');
  assert.deepEqual(calls, [
    FREE_CREDIT.reservePath,
    'generate',
    FREE_CREDIT.reportPath,
    FREE_CREDIT.reportPath,
  ]);
  assert.equal(remaining(credit), BUDGET - 18);
});
void test('welcome refunds when generation crosses the settlement cutoff', async () => {
  const { live, serve, peer, credit, request } = await welcomeFixture();
  let left = 40000;
  const generate = live.engine.generate.bind(live.engine);
  live.engine.generate = async (input) => {
    const result = await generate(input);
    left = 7000;
    return result;
  };
  const response = await serve().respond(
    request,
    peer,
    new AbortController().signal,
    undefined,
    () => left,
  );
  assert.equal(response.error?.code, FREE_EXECUTION_CODES.TIMEOUT);
  assert.equal(remaining(credit), BUDGET);
});
