import assert from 'node:assert/strict';
import test from 'node:test';

import { fundedQuestion } from '@gyblos/buyer/paid-answer';

import { line, names, reserve } from './support/question-line';

void test('six questions of a key whose limit one of them holds wait for it and are all answered', async (t) => {
  const buyer = await line(t);
  const all = names('a', 6);
  for (const name of all) buyer.price.set(name, '90');
  const asked = await buyer.askInOrder(all);
  assert.deepEqual(buyer.started, ['a0']);
  for (let index = 0; index < all.length; index++) {
    const [key] = (await buyer.keys.snapshot()).keys;
    assert.equal(key!.reservedAtomic, '90');
    assert.equal(key!.spentAtomic, String(index));
    await buyer.end(buyer.started[index]!);
    await buyer.settle();
  }
  const answers = await Promise.all(asked.map(({ answer }) => answer));
  assert.deepEqual(
    answers.map(({ status }) => status),
    Array(6).fill(200),
  );
  assert.equal(buyer.most(), 1);
});

void test('a question that a key could not pay without its other questions is refused at once', async (t) => {
  const buyer = await line(t);
  buyer.price.set('a0', '90');
  buyer.price.set('a1', '101');
  const [first, second] = await buyer.askInOrder(['a0', 'a1']);
  const refused = await second!.answer;
  assert.equal(refused.status, 400);
  assert.match(refused.body, /spend limit cannot cover/u);
  await buyer.end('a0');
  assert.equal((await first!.answer).status, 200);
});

void test('a question that waits for the limit of its key leaves its turn to another key', async (t) => {
  const buyer = await line(t, 2);
  for (const name of ['a0', 'a1']) buyer.price.set(name, '90');
  const held = await buyer.askInOrder(['a0', 'a1'], buyer.secrets[0]);
  const [other] = await buyer.askInOrder(['b0'], buyer.secrets[1]);
  assert.deepEqual(buyer.started, ['a0', 'b0']);
  await buyer.end('b0');
  assert.equal((await other!.answer).status, 200);
  held[1]!.call.destroy();
  await buyer.settle();
  await buyer.end('a0');
  assert.equal((await held[0]!.answer).status, 200);
  await buyer.settle();
  assert.deepEqual(buyer.started, ['a0', 'b0']);
  assert.equal((await buyer.keys.snapshot()).keys[0]!.reservedAtomic, '0');
});

void test('looking at what a key has left makes no question wait while the limit is enough for it', async (t) => {
  const { keys } = await line(t);
  const [key] = (await keys.snapshot()).keys;
  await keys.operation(key!.id).reserve(reserve('a0', '40'));
  const permission = keys.operation(key!.id);
  const funded = fundedQuestion(
    {
      manager: {
        questionFor: () => ({ maxTokens: 10, inputTokens: async () => 1 }),
      },
      config: {},
      permission,
    },
    { messages: [], maxTokens: 10 },
    {
      selection: { modelId: 'synthetic', variant: null, quantization: null },
    },
  );
  assert.equal(permission.ceiling('60'), '60');
  assert.equal(funded.keyAtomic?.(), '60');
  assert.equal(permission.returned(), undefined);
  assert.equal(permission.ceiling('61'), '60');
  assert.equal(funded.keyAtomic?.(), '60');
  assert.ok(permission.returned());
});
