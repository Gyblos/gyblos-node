import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';

import { CACHE_USAGE_OPTION, CONTROL_LIMITS } from '@gyblos/protocol/constants';

import { batchOfferFixture } from '../support/batch-iroh-offer';
import { sessionRig } from '../support/batch-session';

void test('cache quotes stay within the signed lifetime when the clock advances between reads', async (t) => {
  const rig = await sessionRig();
  t.after(async () => {
    await rig.dispose();
    await rm(rig.root, { recursive: true, force: true });
  });
  let at = rig.now();
  const offers = await batchOfferFixture(rig.terms, rig.owner, () => ++at);
  const signed = await offers.quote(1, { options: [CACHE_USAGE_OPTION] });
  assert.equal(
    signed.offer.expiresAt - signed.offer.issuedAt,
    CONTROL_LIMITS.quoteLifetimeMs,
  );
  assert.deepEqual(signed.offer.options, [CACHE_USAGE_OPTION]);
});
