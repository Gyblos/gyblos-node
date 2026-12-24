// Normal seller startup carries the resolved config.toml capacity into its payment construction port.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { ROLE_FILES } from '@gyblos/config';
import { rolePath } from '@gyblos/node/roles';
import { OFFER_PRICING_KINDS, P2P_ROLES } from '@gyblos/protocol/constants';

import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { sessionProductHost } from '../support/session-product-host';

void test(
  'product startup passes config.toml max_sessions to its financial services',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const host = await sessionProductHost(
      OFFER_PRICING_KINDS.PAID,
      undefined,
      undefined,
      { maxSessions: 2 },
    );
    t.after(host.close);
    assert.equal(host.servedMaxSessions(), 2);
    assert.equal(host.engine.attempts(), 0);
    assert.deepEqual(host.finance.calls, []);
  },
);

void test(
  'a seller that answers several requests at once says how many in its status file',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const host = await sessionProductHost(
      OFFER_PRICING_KINDS.PAID,
      undefined,
      undefined,
      { maxConcurrentRequests: 2 },
    );
    t.after(host.close);
    const status: unknown = JSON.parse(
      await readFile(rolePath(P2P_ROLES.SELLER, ROLE_FILES.status), 'utf8'),
    );
    assert.equal(
      (status as { maxConcurrentRequests?: number }).maxConcurrentRequests,
      2,
    );
  },
);
