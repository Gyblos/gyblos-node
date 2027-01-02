import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { record } from '@gyblos/gateway/contract';

import { asMap, sampleChat } from './support/gateway';
import { listing, paidInput, paidReply } from './support/gateway-managed';
import { openGateway } from './support/gateway-open';

async function rig(t: TestContext) {
  const calls: string[] = [];
  const state = { free: 200 };
  const f = await openGateway(t, async (account, command) => {
    if (command === 'models')
      return Response.json({
        models: [{ id: sampleChat.model, trial: false }],
      });
    calls.push(account.id);
    if (account.id.startsWith('managed-')) return Response.json(paidReply());
    return Response.json(
      { choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } },
      { status: state.free },
    );
  });
  const seller = listing();
  Object.assign(f.env, {
    CREDITS_ENABLED: '1',
    TOPUPS_ENABLED: '1',
    MANAGED_BUYERS: JSON.stringify([seller]),
  });
  const fund = (amount: number) =>
    f.db.raw
      .prepare(
        "INSERT INTO credit_ledger(operation,owner,kind,ref,proof,amount,available,held,created) SELECT 'topup/x',id,'topup','x','x',?,?,0,1 FROM user",
      )
      .run(amount, amount);
  return { ...f, calls, state, fund, seller: 'managed-' + seller.seller };
}
const listed = async (response: Response) => {
  const { data } = await asMap(response);
  assert.ok(Array.isArray(data));
  return data.filter(record).map(({ id, funding }) => [id, funding]);
};

void test('a public account sees free and paid models together and only a spending key can use the paid one', async (t) => {
  const f = await rig(t);
  const plain = await f.join(41);
  const free = [sampleChat.model, 'free'];
  const paid = [paidInput.model, 'credits'];
  assert.deepEqual(await listed(await plain.api('models')), [free]);
  assert.deepEqual(await listed(await plain.consoleCall('models')), [
    free,
    paid,
  ]);
  assert.equal((await plain.chat()).status, 200);
  assert.equal((await plain.chat(paidInput)).status, 403);
  const { creditsEnabled, shared } = await asMap(
    await plain.consoleCall('summary'),
  );
  assert.equal(creditsEnabled, true);
  assert.equal(shared, true);
  const spend = await f.join(41, 10, true);
  assert.deepEqual(await listed(await spend.api('models')), [free, paid]);
  assert.equal((await spend.chat(paidInput)).status, 402);
  assert.deepEqual(f.calls, [f.slot.id]);
});

void test('a free failure never uses credit and a paid request never uses a free buyer', async (t) => {
  const f = await rig(t);
  const user = await f.join(42, 10, true);
  f.fund(5_000_000);
  const balance = async () =>
    (await asMap(await user.consoleCall('credits'))).availableMicros;
  f.state.free = 503;
  assert.notEqual((await user.chat()).status, 200);
  assert.equal(await balance(), 5_000_000);
  assert.ok(f.calls.every((id) => id === f.slot.id));
  f.calls.length = 0;
  assert.equal((await user.chat(paidInput)).status, 200);
  assert.deepEqual(f.calls, [f.seller]);
  assert.equal(await balance(), 4_999_800);
});

void test('selling credit never opens registration by itself', async (t) => {
  const f = await rig(t);
  const user = await f.join(43, 10, true);
  f.env.OPEN_SIGNUP = 'existing';
  assert.equal(await f.signIn(44), undefined);
  assert.equal((await user.api('models')).status, 200);
  for (const mode of ['0', 'invited', '']) {
    f.env.OPEN_SIGNUP = mode;
    assert.equal((await user.api('models')).status, 401);
  }
});

void test('a bridge secret cannot serve both a free buyer and a paid seller', async (t) => {
  const f = await rig(t);
  const user = await f.join(45, 10, true);
  f.fund(5_000_000);
  const shared = { ...listing(), secret: f.slot.secret };
  Object.assign(f.env, { MANAGED_BUYERS: JSON.stringify([shared]) });
  assert.equal((await user.chat(paidInput)).status, 503);
  assert.equal((await user.chat()).status, 200);
  assert.deepEqual(f.calls, [f.slot.id]);
});
