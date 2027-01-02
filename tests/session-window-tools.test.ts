import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { recountedMeter } from '@gyblos/node/free-meter';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { TOOL_CHOICES } from '@gyblos/protocol/tools';

import {
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';
import { multisellerLoopback } from './support/multiseller-session';

void test('a window refuses callable tools before funding or reserving and accepts tool choice none', async (t) => {
  const f = await multisellerLoopback(
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    true,
    2,
  );
  const offers = f.offers[0]!;
  configureBlockEngine(offers);
  const meter = { ...blockTestMeter, output: (text: string) => text.length };
  offers.live.meter = recountedMeter(meter);
  offers.live.engine.supportsTools = () => true;
  const pool = createBuyerSessionPool({
    ...f.options,
    meter,
    openingSupportsBlocks: true,
  });
  t.after(async () => {
    await pool.close();
    await f.close();
  });
  const quote = (id: number) => offers.quote(id, { blockWindow: 2 });
  const input = {
    ...offers.input,
    tools: [{ name: 'get_time', parameters: '{"type":"object"}' }],
  };
  const connect = t.mock.method(f.options.endpoint, 'connect');
  const reserve = t.mock.method(f.a.seller(), 'reserveBlocks');
  await assert.rejects(
    pool.execute(
      await quote(1),
      { ...input, toolChoice: TOOL_CHOICES.AUTO },
      t.signal,
    ),
    { code: PAID_EXECUTION_CODES.UNSUPPORTED },
  );
  await assert.rejects(pool.execute(await quote(3), input, t.signal), {
    code: PAID_EXECUTION_CODES.UNSUPPORTED,
  });
  assert.equal(connect.mock.callCount(), 0);
  assert.equal(reserve.mock.callCount(), 0);
  assert.deepEqual(await f.options.inspect(), []);
  assert.deepEqual(f.a.calls, []);
  assert.equal(offers.generations(), 0);
  await pool.execute(
    await quote(2),
    { ...input, toolChoice: TOOL_CHOICES.NONE },
    t.signal,
  );
  assert.equal(offers.generations(), 1);
  assert.equal(reserve.mock.callCount(), 1);
  assert.deepEqual(f.a.calls, ['deposit']);
});
