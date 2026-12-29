import assert from 'node:assert/strict';
import { mkdtempDisposable, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { FREE_EXECUTION_ADMISSION } from '@gyblos/core/constants';
import { FREE_EXECUTION_CODES, P2P_ROLES } from '@gyblos/protocol/constants';

import { BUDGET, remaining } from './support/free-credits-usage-helpers';
import { welcomeFixture } from './support/welcome-spending';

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
    return false;
  });
  const response = await refused.respond(request, peer, context.signal);
  assert.equal(response.error?.code, FREE_EXECUTION_CODES.LIMIT);
  assert.deepEqual(reservations, [[live.offer.modelId, BUDGET, 1000]]);
  assert.deepEqual(calls, []);
  assert.equal(remaining(credit), BUDGET);
});

void test('per-model UTC budgets serialize concurrent reservations, survive restart and refuse clock rollback or corrupt state', async () => {
  const { createPromotionBudget } = await import('@gyblos/node/free-offers');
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
  assert.deepEqual(
    await Promise.all([
      reserve('one', 500, 250),
      reserve('one', 500, 250),
      reserve('one', 500, 1),
      reserve('two', 500, 500),
    ]),
    [true, true, false, true],
  );
  assert.equal(await open()('one', 500, 1), false);
  assert.equal(await open()('two', 500, 1), false);
  now += FREE_EXECUTION_ADMISSION.utcDayMs;
  assert.equal(await open()('one', 500, 1), true);
  now -= FREE_EXECUTION_ADMISSION.utcDayMs;
  assert.equal(await reserve('two', 500, 500), false);
  const file = rolePathIn(env, P2P_ROLES.SELLER, ROLE_FILES.promotionBudget);
  assert.ok((await readFile(file, 'utf8')).includes('one'));
  await writeFile(file, 'synthetic-private-canary');
  assert.equal(await open()('two', 500, 1), false);
  assert.equal(await readFile(file, 'utf8'), 'synthetic-private-canary');
  assert.match(JSON.stringify(diagnostics), /CREDIT_BUDGET_FAILED/);
  assert.doesNotMatch(JSON.stringify(diagnostics), /synthetic-private-canary/);
});
