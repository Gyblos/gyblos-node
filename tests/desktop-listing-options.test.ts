import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import test from 'node:test';

import {
  guardConfirmedListing,
  listingGuardFor,
} from '@gyblos/buyer/confirmed-listing';
import { initializeBuyer } from '@gyblos/node/buyer-init';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { desktopListingOptions } from '../apps/buyer/src/desktop-listing-options';
import { answers, home, owner, role, sellerNodeId } from './support/buyer-init';

const MODEL = 'qwen3-0.6b';

void test('the desktop buyer reads its confirmed listings, so an automatic paid question refuses a rise', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  const options = desktopListingOptions(fixture.environment);
  assert.equal(
    await options.recordListing({
      owner,
      nodeId: sellerNodeId,
      modelId: MODEL,
      inputAtomicPerMtok: '500000',
      outputAtomicPerMtok: '1500000',
    }),
    'added',
  );
  assert.equal((await options.readListings()).length, 1);
  const guard = listingGuardFor(options, undefined, '1000000000', undefined);
  assert.ok(guard);
  await assert.rejects(
    guardConfirmedListing(guard, {
      nodeId: sellerNodeId,
      quote: {
        offer: {
          owner,
          selection: { modelId: MODEL, variant: null, quantization: null },
          model: { contextTokens: 8192 },
          prices: {
            inputAtomicPerMtok: '900000',
            outputAtomicPerMtok: '1500000',
          },
        },
      },
    } as unknown as Parameters<typeof guardConfirmedListing>[1]),
    (error: unknown) =>
      error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.PRICE_CHANGED,
  );
});
