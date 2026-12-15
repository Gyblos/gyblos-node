import assert from 'node:assert/strict';
import test from 'node:test';

import { guardConfirmedListing } from '@gyblos/buyer/confirmed-listing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

const OWNER = 'owner-a';
const NODE = 'node-a';
const MODEL = 'model-a';

void test('an automatic first paid question is refused when the index was read only in part, and records nothing', async () => {
  const recorded: unknown[] = [];
  const guard = {
    accept: false,
    pinned: false,
    read: async () => [],
    record: async (listing: unknown) => {
      recorded.push(listing);
    },
    held: new Map(),
  };
  const won = {
    nodeId: NODE,
    indexPartial: true,
    listed: [],
    quote: {
      offer: {
        owner: OWNER,
        selection: { modelId: MODEL, variant: 'base', quantization: 'q4' },
        model: { contextTokens: 8192 },
        prices: { inputAtomicPerMtok: '100', outputAtomicPerMtok: '200' },
      },
    },
  };
  await assert.rejects(
    guardConfirmedListing(guard, won),
    (error: unknown) =>
      error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.UNVERIFIED,
  );
  assert.deepEqual(recorded, []);
});
