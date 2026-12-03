import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BUYER_API_KEYS,
  parseBuyerApiKeysSnapshot,
} from '@gyblos/protocol/buyer-api-keys';

const scope = {
  network: 'synthetic-network',
  mint: '1'.repeat(32),
  payer: '2'.repeat(32),
};

void test('a version-one owner snapshot may omit digest prefixes from an older buyer', () => {
  const snapshot = parseBuyerApiKeysSnapshot({
    version: BUYER_API_KEYS.VERSION,
    scope,
    blocked: false,
    keys: [
      {
        id: '00000000-0000-4000-8000-000000000002',
        name: 'Coding tools',
        limitAtomic: '100',
        spentAtomic: '30',
        settledAtomic: '30',
        approvedAtomic: '0',
        reservedAtomic: '0',
        revoked: false,
      },
    ],
  });
  assert.equal(snapshot.keys[0]?.digestPrefix, undefined);
});
