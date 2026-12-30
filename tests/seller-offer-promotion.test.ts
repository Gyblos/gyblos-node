import assert from 'node:assert/strict';
import {
  mkdtemp,
  mkdtempDisposable,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { replyError } from '@gyblos/buyer/chat-errors';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { FREE_EXECUTION_ADMISSION } from '@gyblos/core/constants';
import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
import {
  NEVER_SENT_REASON,
  neverSentReasonOf,
} from '@gyblos/desktop/never-sent';
import { createPromotionBudget } from '@gyblos/node/free-offers';
import {
  FREE_CREDIT,
  FREE_EXECUTION_CODES,
  P2P_ROLES,
} from '@gyblos/protocol/constants';
import { signFreeCreditGrant } from '@gyblos/protocol/free-credit';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { policy } from './support/desktop-stream';
import { buyer, stranger } from './support/free-credits-fixture';
import { BUDGET, remaining } from './support/free-credits-usage-helpers';
import { welcomeFixture } from './support/welcome-spending';

const MOST = 26;

void test('a designated paid offer requires an explicit positive promotion budget before any reservation', async (context) => {
  for (const amount of [undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const { live, calls, serve, request, peer, credit } =
      await welcomeFixture();
    context.after(() => credit.sqlite.raw.close());
    if (amount === undefined) delete live.offer.promotionBudgetUsdMicros;
    else live.offer.promotionBudgetUsdMicros = amount;
    const response = await serve().respond(
      request,
      peer,
      new AbortController().signal,
    );
    assert.equal(response.error?.code, FREE_EXECUTION_CODES.UNSUPPORTED);
    assert.deepEqual(calls, []);
    assert.equal(remaining(credit), BUDGET);
  }
});

void test('a denied daily budget stops a signed claim before the Worker and engine', async (context) => {
  const { live, calls, serve, request, peer, credit } = await welcomeFixture();
  context.after(() => credit.sqlite.raw.close());
  const reservations: unknown[] = [];
  const refused = serve(undefined, async (...args) => {
    reservations.push(args);
    return undefined;
  });
  const response = await refused.respond(request, peer, context.signal);
  const { code } = response.error ?? {};
  assert.equal(code, FREE_EXECUTION_CODES.DAILY_CAP);
  assert.deepEqual(reservations, [[live.offer.modelId, BUDGET, MOST]]);
  assert.deepEqual(calls, []);
  assert.equal(remaining(credit), BUDGET);
});

async function budgetHome(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'promotion-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { GYBLOS_HOME: home };
  const file = rolePathIn(env, P2P_ROLES.SELLER, ROLE_FILES.promotionBudget);
  return {
    open: (now = Date.now) => createPromotionBudget(env, now, () => {}),
    async spent(model: string): Promise<unknown> {
      const saved = await readFile(file, 'utf8').catch(() => '{"totals":{}}');
      return JSON.parse(saved).totals[model] ?? 0;
    },
  };
}

async function spending(t: TestContext) {
  const f = await welcomeFixture();
  t.after(() => f.credit.sqlite.raw.close());
  const home = await budgetHome(t);
  const service = f.serve(undefined, home.open());
  return {
    ...f,
    askWith: f.ask,
    ask: (requestId: string, maxAtomic = '1000', grant?: string) =>
      f.ask({ requestId, maxAtomic }, grant),
    answer: async (request: unknown) => {
      const reply = await service.respond(request, f.peer, t.signal);
      return reply.error?.code ?? reply.result?.text;
    },
    spent: () => home.spent(f.live.offer.modelId),
  };
}

const useId = (index: number) => index.toString(16).padStart(32, '0');

void test('a grant the credit service never signed spends no budget and reveals none', async (t) => {
  const { live, calls, ask, answer, spent } = await spending(t);
  const forged = await signFreeCreditGrant(
    {
      version: FREE_CREDIT.version,
      grantId: useId(9),
      buyer: buyer.address,
      valueUsdMicros: BUDGET,
      issuedAt: 1,
    },
    stranger.signer,
    stranger.address,
  );
  for (const [index, limit] of [MOST - 1, MOST, BUDGET].entries()) {
    live.offer.promotionBudgetUsdMicros = limit;
    const request = await ask(useId(index + 1), '1000', forged);
    assert.equal(await answer(request), FREE_EXECUTION_CODES.UNSUPPORTED);
    assert.equal(await spent(), 0);
  }
  assert.deepEqual(calls, []);
});

void test('only a definite refusal of the credit service returns the budget', async (t) => {
  const refusal = (status: number) => () => new Response(null, { status });
  const lost = () => {
    throw new Error('synthetic timeout');
  };
  const cases: [string, () => Response, number][] = [
    ['invalid', refusal(400), 0],
    ['exhausted', refusal(402), 0],
    ['forbidden', refusal(403), 0],
    ['limited', refusal(429), 0],
    ['recorded', refusal(409), 0],
    ['unavailable', refusal(503), MOST],
    ['unreadable', () => new Response('{'), MOST],
    ['lost', lost, MOST],
  ];
  for (const [name, reply, kept] of cases) {
    const { ask, answer, spent, replyToReserve } = await spending(t);
    replyToReserve(reply);
    const code = await answer(await ask(useId(1)));
    assert.equal(code, FREE_EXECUTION_CODES.UNSUPPORTED, name);
    assert.equal(await spent(), kept, name);
  }
  const { ask, answer, spent, dropReports } = await spending(t);
  dropReports();
  assert.equal(
    await answer(await ask(useId(1))),
    FREE_EXECUTION_CODES.UNSUPPORTED,
  );
  assert.equal(await spent(), MOST);
});

void test('a use the credit service already recorded spends no budget when it comes back', async (t) => {
  const f = await spending(t);
  const { live, calls, request } = f;
  const ready = live.readiness();
  live.readiness = () => ({ ...ready, validUntil: Number.MAX_SAFE_INTEGER });
  const ids = [useId(1), useId(2), useId(3)];
  for (const id of ids) assert.equal(await f.answer(await f.ask(id)), 'answer');
  const own = await f.spent();
  assert.equal(own, 3 * 18);
  f.expire();
  assert.equal(
    await f.answer(await f.ask(useId(4))),
    FREE_EXECUTION_CODES.EXPIRED,
  );
  calls.length = 0;
  const issuedAt = request.quote.offer.expiresAt;
  for (const requestId of ids) {
    const repeated = await f.askWith({
      requestId,
      issuedAt,
      expiresAt: issuedAt + 30_000,
      maxAtomic: '1000',
    });
    assert.equal(await f.answer(repeated), FREE_EXECUTION_CODES.UNSUPPORTED);
    assert.equal(await f.spent(), own);
  }
  assert.deepEqual(
    calls,
    ids.map(() => FREE_CREDIT.reservePath),
  );
});

void test('a 20 dollar budget serves many short questions signed for 1 USDC each', async (t) => {
  const { live, credit, ask, answer, spent } = await spending(t);
  live.offer.promotionBudgetUsdMicros = 20_000_000;
  for (let index = 1; index <= 22; index++)
    assert.equal(await answer(await ask(useId(index), '1000000')), 'answer');
  assert.equal(await spent(), BUDGET - remaining(credit));
  assert.equal(await spent(), 22 * 18);
});

void test('a buyer sees an exhausted budget as the allowance of today, not as a long conversation', async (t) => {
  const { live, ask, answer } = await spending(t);
  live.offer.promotionBudgetUsdMicros = MOST - 1;
  const code = await answer(await ask(useId(1)));
  assert.equal(code, FREE_EXECUTION_CODES.DAILY_CAP);
  const sent = { status: 0, body: '' };
  const response = {
    writeHead(status: number) {
      sent.status = status;
      return response;
    },
    end(body: string) {
      sent.body = body;
    },
  } as unknown as ServerResponse;
  replyError(
    response,
    new FreeClientError(code, true, true),
    classifyPaidError,
  );
  assert.equal(sent.status, 503);
  const { error } = JSON.parse(sent.body);
  assert.equal(error.code, FREE_EXECUTION_CODES.DAILY_CAP);
  assert.equal(
    error.message,
    'The seller has reached its free allowance for today.',
  );
  assert.equal(neverSentReasonOf(code), NEVER_SENT_REASON.FREE_ALLOWANCE);
  assert.equal(
    desktopBuyerFailure(error, policy).message,
    'The seller has reached its free allowance. Try another model or come back later.',
  );
  assert.equal(
    await answer(await ask(useId(2), String(MOST - 1))),
    FREE_EXECUTION_CODES.LIMIT,
  );
});

void test('returned budget counts once, survives a restart and never reaches another day', async (t) => {
  const { open, spent } = await budgetHome(t);
  let now = 1_800_000_000_000;
  const clock = () => now;
  const reserve = open(clock);
  const [first, second] = await Promise.all([
    reserve('one', 500, 300),
    reserve('one', 500, 200),
  ]);
  assert.ok(first && second);
  await Promise.all([first(300), first(300), second(50), second(500)]);
  assert.equal(await spent('one'), 0);
  const kept = await reserve('one', 500, 400);
  assert.ok(kept);
  assert.ok(await open(clock)('one', 500, 100));
  await kept(150);
  assert.equal(await spent('one'), 350);
  now += FREE_EXECUTION_ADMISSION.utcDayMs;
  assert.ok(await open(clock)('one', 500, 500));
  await kept(250);
  assert.equal(await spent('one'), 500);
  assert.equal(await open(clock)('one', 500, 1), undefined);
});

void test('per-model UTC budgets serialize concurrent reservations, survive restart and refuse clock rollback or corrupt state', async () => {
  await using home = await mkdtempDisposable(join(tmpdir(), 'promotion-'));
  const env = { GYBLOS_HOME: home.path };
  let now = 1_800_000_000_000;
  const diagnostics: unknown[] = [];
  const open = () =>
    createPromotionBudget(
      env,
      () => now,
      (record) => {
        diagnostics.push(record);
        throw new Error('synthetic diagnostic error');
      },
    );
  const reserve = open();
  const first = await Promise.all([
    reserve('one', 500, 250),
    reserve('one', 500, 250),
    reserve('one', 500, 1),
    reserve('two', 500, 500),
  ]);
  assert.deepEqual(first.map(Boolean), [true, true, false, true]);
  assert.ok(!(await open()('one', 500, 1)));
  assert.ok(!(await open()('two', 500, 1)));
  now += FREE_EXECUTION_ADMISSION.utcDayMs;
  assert.ok(await open()('one', 500, 1));
  now -= FREE_EXECUTION_ADMISSION.utcDayMs;
  assert.ok(!(await reserve('two', 500, 500)));
  const file = rolePathIn(env, P2P_ROLES.SELLER, ROLE_FILES.promotionBudget);
  assert.ok((await readFile(file, 'utf8')).includes('one'));
  await writeFile(file, 'synthetic-private-canary');
  assert.ok(!(await open()('two', 500, 1)));
  assert.equal(await readFile(file, 'utf8'), 'synthetic-private-canary');
  assert.match(JSON.stringify(diagnostics), /CREDIT_BUDGET_FAILED/);
  assert.doesNotMatch(JSON.stringify(diagnostics), /synthetic-private-canary/);
});
