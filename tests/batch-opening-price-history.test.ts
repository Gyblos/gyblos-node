import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { createBatchBuyer } from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';
import { wirePricing } from './support/wire-pricing';

const OPENING_CHECKPOINT = 'gyblos:opening:transaction';
const CURRENT_PRICE = '038813000000000000';
const SDK_2_28_PRICE = '030100000000000000';

void test('an opening prepared before the price change resumes with its saved bytes', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.buyer.dispose();
  const interrupted = await createBatchBuyer({
    ...rig.buyerOptions,
    payer: {
      address: rig.buyerOptions.payer.address,
      async signTransactions() {
        throw new Error('Synthetic interruption');
      },
      async signMessages() {
        throw new Error('Synthetic interruption');
      },
    },
  });
  await assert.rejects(interrupted.open());
  await interrupted.dispose();
  const path = rig.buyerOptions.paths.state;
  const state = JSON.parse(await readFile(path, 'utf8'));
  const saved = JSON.parse(state.pending[OPENING_CHECKPOINT]);
  const message = Buffer.from(saved.message, 'base64').toString('hex');
  assert.equal(message.split(CURRENT_PRICE).length, 2);
  saved.message = Buffer.from(
    message.replace(CURRENT_PRICE, SDK_2_28_PRICE),
    'hex',
  ).toString('base64');
  state.pending[OPENING_CHECKPOINT] = JSON.stringify(saved);
  await writeFile(path, JSON.stringify(state));
  const resumed = await createBatchBuyer(rig.buyerOptions);
  t.after(resumed.dispose);
  const payload = JSON.parse(await resumed.open());
  assert.deepEqual(wirePricing(payload.deposit.transaction), {
    version: 0,
    prices: [1n],
  });
});

void test('an opening saved at a price Gyblos never used is refused', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.buyer.dispose();
  const interrupted = await createBatchBuyer({
    ...rig.buyerOptions,
    payer: {
      address: rig.buyerOptions.payer.address,
      async signTransactions() {
        throw new Error('Synthetic interruption');
      },
      async signMessages() {
        throw new Error('Synthetic interruption');
      },
    },
  });
  await assert.rejects(interrupted.open());
  await interrupted.dispose();
  const path = rig.buyerOptions.paths.state;
  const state = JSON.parse(await readFile(path, 'utf8'));
  const saved = JSON.parse(state.pending[OPENING_CHECKPOINT]);
  saved.message = Buffer.from(
    Buffer.from(saved.message, 'base64')
      .toString('hex')
      .replace(CURRENT_PRICE, '030200000000000000'),
    'hex',
  ).toString('base64');
  state.pending[OPENING_CHECKPOINT] = JSON.stringify(saved);
  await writeFile(path, JSON.stringify(state));
  const resumed = await createBatchBuyer(rig.buyerOptions);
  t.after(resumed.dispose);
  await assert.rejects(resumed.open(), { code: SESSION_CODES.BINDING });
});
