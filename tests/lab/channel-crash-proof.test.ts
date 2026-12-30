import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';

import { isBatchPayload } from '@x402/svm';

import { sessionRig } from '../support/batch-session';
import { crashOpeningProof, crashProfile } from './channel-crash-proof';

void test('R01 defaults to the post-send validator cut and can require real local settlement for every cut', () => {
  const standard = crashProfile(undefined);
  assert.ok(standard.validator('after send'));
  assert.ok(!standard.validator('before seller intent'));
  for (const cut of ['before seller intent', 'after send', 'after ledger'])
    assert.ok(crashProfile('all').validator(cut));
});

void test('R01 rejects an unknown validator selection instead of silently reducing coverage', () => {
  assert.throws(() => crashProfile('unknown'));
});

void test('R01 a change of channel, transaction or amount invalidates the opening witness', async (t) => {
  const rig = await sessionRig({ maxInFlight: 2 });
  t.after(async () => {
    try {
      await rig.dispose();
    } finally {
      await rm(rig.root, { recursive: true, force: true });
    }
  });
  const opening: unknown = JSON.parse(await rig.buyer.open(undefined, true));
  assert.ok(
    isBatchPayload(opening) && opening.type === 'deposit' && opening.voucher,
  );
  const { deposit, voucher } = opening;
  const verified = crashOpeningProof(opening);
  for (const change of [
    { voucher: { ...voucher, channelId: 'different' } },
    { deposit: { ...deposit, amount: '0' } },
    { deposit: { ...deposit, transaction: 'other' } },
  ])
    assert.ok(!crashOpeningProof({ ...opening, ...change }).equals(verified));
});
