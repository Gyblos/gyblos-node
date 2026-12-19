import assert from 'node:assert/strict';
import { test } from 'node:test';

import { channelAction } from '@gyblos/core/channel-reconcile';
import { CHANNEL_ACTIONS } from '@gyblos/core/constants';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { NOW, row } from './support/buyer-idle-rows';

const prepared = row('prepared', { openingPending: true, cumulative: '0' });
const returned = row('returned', {
  state: SESSION_STATES.CLOSED,
  cumulative: '0',
  openingPending: true,
});
assert.ok(returned.stored);
returned.stored.openingReturned = true;
returned.stored.settled = true;

for (const [name, entry, action] of [
  [
    'prepared channel closed by seller needs proof',
    prepared,
    CHANNEL_ACTIONS.PROBE,
  ],
  [
    'opening sent but never seen needs absence evidence even after expiry',
    row('absent', { openingPending: true, expiresAt: 0 }),
    CHANNEL_ACTIONS.PROBE,
  ],
  [
    'OPENING_RETURNED with a stored refund needs pool credit',
    returned,
    CHANNEL_ACTIONS.CREDIT,
  ],
  [
    'used channel idle-closed by the seller needs a settlement read',
    row('idle'),
    CHANNEL_ACTIONS.OBSERVE,
  ],
  [
    'expired channel is observed before withdrawal',
    row('expired', { expiresAt: NOW }),
    CHANNEL_ACTIONS.OBSERVE,
  ],
  [
    'uncertain payment with seller gone stays blocked after expiry',
    row('uncertain', { expiresAt: 0, uncertain: true }),
    CHANNEL_ACTIONS.HOLD,
  ],
  [
    're-keyed or gone seller does not cancel the courtesy window',
    row('gone', { expiresAt: NOW - 1 }),
    CHANNEL_ACTIONS.OBSERVE,
  ],
  [
    'expired after courtesy requires recovery if still unsettled',
    row('late', { expiresAt: 0 }),
    CHANNEL_ACTIONS.RECOVER,
  ],
  [
    'a pending request keeps the journal locked',
    row('held', { requestId: 'request' }),
    CHANNEL_ACTIONS.HOLD,
  ],
  [
    'a recently active channel avoids an RPC read',
    row('warm', { lastActivity: NOW }),
    CHANNEL_ACTIONS.HOLD,
  ],
] as const) {
  void test(name, () => {
    assert.equal(channelAction(entry, NOW), action);
  });
}
