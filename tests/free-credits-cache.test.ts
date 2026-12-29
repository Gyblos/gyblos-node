import assert from 'node:assert/strict';
import test from 'node:test';

import { CREDIT_CODES } from '@gyblos/free-credits/constants';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import {
  FREE_CREDIT,
  FREE_EXECUTION_CODES,
  OFFER_PRICING_KINDS,
} from '@gyblos/protocol/constants';
import {
  FreeCreditError,
  parseFreeCreditReportPayload,
  parseFreeCreditUsePayload,
  signFreeCreditMessage,
  verifyFreeCreditMessage,
} from '@gyblos/protocol/free-credit';
import {
  matchFreeExecutionResponse,
  welcomeUse,
} from '@gyblos/protocol/free-execution';
import { signingBytes } from '@gyblos/protocol/signing';
import vectors from '@gyblos/protocol/vectors/free-credit-cache.json' with { type: 'json' };

import { buyer, seller } from './support/free-credit-protocol-keys';
import {
  BUDGET,
  claimedFixture,
  remaining,
  reportBody,
  reserveBody,
  USE_A,
  USE_B,
} from './support/free-credits-usage-helpers';
import { welcomeFixture } from './support/welcome-spending';

const { reservePath, reportPath } = FREE_CREDIT;
const reportWithCache = (cachedInputTokens: number) =>
  reportBody(USE_A, 10, seller, seller.address, 1, cachedInputTokens);

void test('credit cache signatures bind the optional unit price and the reported input subset with distinct domains', async () => {
  for (const kind of ['use', 'reserve', 'report'] as const) {
    const signer = kind === 'use' ? buyer : seller;
    const vector = vectors[kind];
    assert.equal(
      Buffer.from(signingBytes(vector.domain, vector.payload)).toString('hex'),
      vector.signingBytesHex,
    );
    assert.equal(
      await signFreeCreditMessage(kind, vector.payload, signer.signer),
      vector.signature,
    );
    assert.ok(
      await verifyFreeCreditMessage(
        kind,
        vector.payload,
        signer.address,
        vector.signature,
      ),
    );
    const legacy = await signer.signer(
      signingBytes(FREE_CREDIT.messages[kind], vector.payload),
    );
    assert.equal(
      await verifyFreeCreditMessage(
        kind,
        vector.payload,
        signer.address,
        Buffer.from(legacy).toString('base64'),
      ),
      false,
    );
  }
});

void test('a cache-priced promotion keeps the full reservation, rounds the weighted total once and releases unused credit exactly once', async (t) => {
  const { credit, grant } = await claimedFixture();
  t.after(() => credit.sqlite.raw.close());
  const terms = {
    input: 400_000,
    cachedInput: 10_000,
    output: 400_000,
    maxUsdMicros: 5,
  };
  const body = await reserveBody(grant, terms);
  assert.equal((await credit.post(reservePath, body)).status, 200);
  assert.equal(remaining(credit), BUDGET - 5);
  assert.equal((await credit.post(reservePath, body)).status, 409);
  assert.equal(
    (
      await credit.post(
        reportPath,
        await reportBody(USE_A, 20, seller, seller.address, 1, 1),
      )
    ).body.error,
    CREDIT_CODES.USAGE_EXCEEDS_RESERVATION,
  );
  assert.equal(remaining(credit), BUDGET - 5);
  const report = await reportWithCache(9);
  const { status, body: refund } = await credit.post(reportPath, report);
  assert.equal(status, 200);
  assert.equal(refund.refundedUsdMicros, 4);
  assert.equal((await credit.post(reportPath, report)).status, 409);
  assert.equal(remaining(credit), BUDGET - 1);
  const [row] = credit.dump('credit_reservations');
  assert.equal(row?.cached_input_usd_micros_per_million, 10_000);
  assert.equal(row?.actual_usd_micros, 1);
});

void test('a zero rate discounts all cached input and zero measured reads cost the regular input rate', async (t) => {
  const { credit, grant } = await claimedFixture();
  t.after(() => credit.sqlite.raw.close());
  for (const [useId, cached] of [
    [USE_A, 10],
    [USE_B, 0],
  ] as const) {
    assert.equal(
      (
        await credit.post(
          reservePath,
          await reserveBody(grant, { useId, cachedInput: 0 }),
        )
      ).status,
      200,
    );
    const report = await reportBody(
      useId,
      10,
      seller,
      seller.address,
      0,
      cached,
    );
    assert.equal((await credit.post(reportPath, report)).status, 200);
    assert.equal(remaining(credit), BUDGET - (10 - cached));
  }
});

void test('credit use and report parsers reject invalid cache rates and counts, even explicit undefined', async (t) => {
  const { credit, grant } = await claimedFixture();
  t.after(() => credit.sqlite.raw.close());
  const { use } = await reserveBody(grant, { input: 10 });
  const report = {
    useId: USE_A,
    seller: seller.address,
    inputTokens: 10,
    outputTokens: 1,
  };
  for (const wrong of [
    undefined,
    null,
    1.5,
    -1,
    11,
    '0',
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.throws(
      () =>
        parseFreeCreditUsePayload({
          ...use,
          cachedInputUsdMicrosPerMillion: wrong,
        }),
      FreeCreditError,
    );
    if (wrong !== null)
      assert.throws(
        () =>
          parseFreeCreditReportPayload({ ...report, cachedInputTokens: wrong }),
        FreeCreditError,
      );
  }
  assert.equal(
    parseFreeCreditUsePayload({ ...use, cachedInputUsdMicrosPerMillion: 10 })
      .cachedInputUsdMicrosPerMillion,
    10,
  );
  assert.equal(
    parseFreeCreditReportPayload({ ...report, cachedInputTokens: 10 })
      .cachedInputTokens,
    10,
  );
});

void test('altered or removed cache terms and malformed reports cannot change the original credit hold', async (t) => {
  const { credit, grant } = await claimedFixture();
  t.after(() => credit.sqlite.raw.close());
  const cached = await reserveBody(grant, { cachedInput: 1 });
  const ordinary = await reserveBody(grant);
  for (const use of [
    ordinary.use,
    { ...cached.use, cachedInputUsdMicrosPerMillion: 2 },
  ]) {
    const altered = await credit.post(reservePath, { ...cached, use });
    assert.equal(altered.body.error, CREDIT_CODES.BUYER_SIGNATURE_INVALID);
  }
  const mixed = await credit.post(reservePath, {
    ...cached,
    sellerSignature: ordinary.sellerSignature,
  });
  assert.equal(mixed.body.error, CREDIT_CODES.SELLER_SIGNATURE_INVALID);
  assert.equal(remaining(credit), BUDGET);
  assert.equal((await credit.post(reservePath, cached)).status, 200);
  const report = await reportWithCache(4);
  const zero = await reportWithCache(0);
  assert.equal(
    (await credit.post(reportPath, { ...zero, cachedInputTokens: null })).body
      .error,
    CREDIT_CODES.SELLER_SIGNATURE_INVALID,
  );
  assert.equal(
    (await credit.post(reportPath, { ...report, cachedInputTokens: 11 }))
      .status,
    400,
  );
  assert.equal(
    (await credit.post(reportPath, { ...report, cachedInputTokens: 5 })).body
      .error,
    CREDIT_CODES.SELLER_SIGNATURE_INVALID,
  );
  assert.equal(
    (await credit.post(reportPath, await reportBody(USE_A, 10))).status,
    400,
  );
  assert.equal(remaining(credit), BUDGET - cached.use.maxUsdMicros);
  assert.equal((await credit.post(reportPath, report)).status, 200);
  const second = await reserveBody(grant, { useId: USE_B });
  assert.equal((await credit.post(reservePath, second)).status, 200);
  for (const count of [1, 0, null]) {
    const mixedReport = await reportBody(
      USE_B,
      10,
      seller,
      seller.address,
      0,
      count,
    );
    assert.equal((await credit.post(reportPath, mixedReport)).status, 400);
  }
  assert.equal(remaining(credit), BUDGET - 8 - second.use.maxUsdMicros);
});

for (const [cached, price, cost] of [
  [4, '0', 14],
  [0, '0', 18],
  [undefined, '0', 18],
  [4, undefined, 18],
] as const) {
  void test(`welcome engine usage settles ${cached ?? 'unreported'} cache reads at ${price ?? 'the regular price'}`, async (t) => {
    const { live, credit, serve, request, peer } = await welcomeFixture(
      false,
      false,
      false,
      undefined,
      { price },
    );
    t.after(() => credit.sqlite.raw.close());
    const requests = t.mock.method(credit, 'post');
    const auth = request.credit;
    assert.ok(auth);
    assert.equal(
      welcomeUse(request.quote, auth.grant).cachedInputUsdMicrosPerMillion,
      Number(price ?? request.quote.offer.prices.inputAtomicPerMtok),
    );
    const generate = live.engine.generate;
    live.engine.generate = async (input) => {
      const answer = await generate(input);
      return {
        ...answer,
        usage: {
          ...answer.usage,
          inputTokens: 5,
          ...(cached === undefined ? {} : { cachedInputTokens: cached }),
        },
      };
    };
    const response = await serve().respond(
      request,
      peer,
      new AbortController().signal,
    );
    assert.ok(response.result);
    const result = await matchFreeExecutionResponse(response, request);
    assert.equal(result.usage.cachedInputTokens, cached);
    const posted = requests.mock.calls.find(
      (call) => call.arguments[0] === reportPath,
    )?.arguments[1];
    assert.ok(
      posted && typeof posted === 'object' && 'cachedInputTokens' in posted,
    );
    assert.equal(posted.cachedInputTokens, cached ?? null);
    assert.equal(remaining(credit), BUDGET - cost);
    const [row] = credit.dump('credit_reservations');
    assert.equal(row?.reserved_usd_micros, 1000);
    assert.equal(row?.actual_usd_micros, cost);
  });
}

void test('an unsolicited cached input count does not match an ordinary welcome quote', async (t) => {
  const { live, credit, serve, request, peer } = await welcomeFixture();
  const generate = live.engine.generate;
  live.engine.generate = async (input) => {
    const answer = await generate(input);
    return {
      ...answer,
      usage: { ...answer.usage, inputTokens: 5, cachedInputTokens: 4 },
    };
  };
  t.after(() => credit.sqlite.raw.close());
  const response = await serve().respond(
    request,
    peer,
    new AbortController().signal,
  );
  assert.ok(response.result);
  assert.ok(!Object.hasOwn(response.result.usage, 'cachedInputTokens'));
  assert.equal(
    credit.dump('credit_reservations')[0]?.cached_input_usd_micros_per_million,
    null,
  );
  assert.equal(remaining(credit), BUDGET - 18);
  const result = {
    ...response.result,
    usage: { ...response.result.usage, cachedInputTokens: 1 },
  };
  await assert.rejects(
    matchFreeExecutionResponse({ ...response, result }, request),
    { code: FREE_EXECUTION_CODES.BINDING },
  );
});

void test('a seller refuses a stale signed cache rate before holding credit or running inference', async (t) => {
  const { live, credit, calls, serve, request, peer } = await welcomeFixture(
    false,
    false,
    false,
    undefined,
    { price: '0' },
  );
  t.after(() => credit.sqlite.raw.close());
  assert.equal(live.offer.kind, OFFER_PRICING_KINDS.PAID);
  live.offer.prices.cachedInputAtomicPerMtok = '1';
  const response = await serve().respond(
    request,
    peer,
    new AbortController().signal,
  );
  assert.equal(response.error?.code, FREE_EXECUTION_CODES.UNSUPPORTED);
  assert.deepEqual(calls, []);
  assert.equal(remaining(credit), BUDGET);
});

void test('a failed cache-priced generation releases its hold without any delivered text', async (t) => {
  const { live, credit, serve, request, peer, calls } = await welcomeFixture(
    false,
    false,
    false,
    undefined,
    { price: '0' },
  );
  t.after(() => credit.sqlite.raw.close());
  live.engine.generate = async () => {
    throw new Error('synthetic engine failure');
  };
  const response = await serve().respond(
    request,
    peer,
    new AbortController().signal,
  );
  assert.ok(response.error);
  assert.deepEqual(calls, [reservePath, reportPath]);
  assert.equal(remaining(credit), BUDGET);
  assert.equal(credit.dump('credit_reservations')[0]?.actual_usd_micros, 0);
});

for (const lost of [true, false]) {
  void test(`a cached report retry after a lost ${lost ? 'reply' : 'request'} never repeats generation or releases an unknown hold`, async (t) => {
    const { credit, serve, request, peer, calls, dropReports } =
      await welcomeFixture(false, lost, false, undefined, { price: '0' });
    t.after(() => credit.sqlite.raw.close());
    if (!lost) dropReports();
    const response = await serve().respond(
      request,
      peer,
      new AbortController().signal,
    );
    assert.deepEqual(calls, [reservePath, 'generate', reportPath, reportPath]);
    assert.equal(Boolean(response.result), lost);
    assert.equal(remaining(credit), BUDGET - (lost ? 18 : 1000));
    assert.equal(
      credit.dump('credit_reservations')[0]?.actual_usd_micros,
      lost ? 18 : null,
    );
  });
}

for (const price of ['0', undefined])
  void test(`a cut credit answer never costs more than the finished one at ${price ?? 'the regular'} cache rate`, async (t) => {
    const spend = async (cut: boolean) => {
      const f = await welcomeFixture(false, false, false, undefined, { price });
      t.after(() => f.credit.sqlite.raw.close());
      const generate = f.live.engine.generate;
      f.live.engine.generate = async (input) => {
        const answer = await generate(input);
        await input.onText?.(answer.text);
        if (cut) throw new Error('synthetic disconnect');
        const { inputTokens } = answer.usage;
        return {
          ...answer,
          usage: { ...answer.usage, cachedInputTokens: inputTokens },
        };
      };
      const response = await f
        .serve()
        .stream(
          f.request,
          f.peer,
          new AbortController().signal,
          async () => {},
        );
      assert.equal(Boolean(response.error), cut);
      const [row] = f.credit.dump('credit_reservations');
      return Number(row?.actual_usd_micros);
    };
    const finished = await spend(false);
    const cut = await spend(true);
    assert.ok(cut > 0);
    assert.ok(cut <= finished, `${cut} is above ${finished}`);
  });

void test('a cut credit answer reports no more reads than its reported input', async (t) => {
  const f = await welcomeFixture(false, false, false, undefined, {
    price: '0',
  });
  t.after(() => f.credit.sqlite.raw.close());
  f.live.meter = DECLARED_METER;
  const requests = t.mock.method(f.credit, 'post');
  f.live.engine.generate = async (input) => {
    input.onRunningUsage?.({ inputTokens: 1_000 });
    await input.onText?.('ok');
    throw new Error('synthetic disconnect');
  };
  await f
    .serve()
    .stream(f.request, f.peer, new AbortController().signal, async () => {});
  const report = requests.mock.calls.find(
    (call) => call.arguments[0] === reportPath,
  )?.arguments[1];
  const { inputTokens, cachedInputTokens } = parseFreeCreditReportPayload(
    Object.fromEntries(
      Object.entries(report ?? {}).filter(([key]) => key !== 'sellerSignature'),
    ),
  );
  assert.ok(inputTokens > 1);
  assert.equal(cachedInputTokens, inputTokens);
});
