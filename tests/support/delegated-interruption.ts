import assert from 'node:assert/strict';

import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import {
  BUYER_CHANNEL_DIAGNOSTICS,
  PAID_BUYER_CODES,
} from '@gyblos/node/constants';
import { bounded } from '@gyblos/node/operation';
import {
  BUYER_KEY_CODES,
  type BuyerApiKeysSnapshot,
} from '@gyblos/protocol/buyer-api-keys';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { readDiagnostics } from '@gyblos/runtime/diagnostics';

import { acceptanceWait } from './acceptance-wait';
import { batchDeferred } from './batch-deferred';
import type { sessionProductHost } from './session-product-host';

export const interruptedCases = [
  [
    'restart',
    'restarting a delegated buyer charges exactly the finalized signed prefix after a visible cut',
  ],
  [
    'live',
    'a live delegated fetch recovers automatically across a finalized visible cut',
  ],
  [
    'desktop',
    'an owner explicitly choosing Free can repeat an interrupted paid prompt',
  ],
  [
    'cooperative',
    'a delegated buyer restarted after a cooperative close keeps exactly the finalized signed prefix charged',
  ],
  [
    'held',
    'a delegated follow-up cannot send while the interrupted close still owns the channel',
  ],
  [
    'absent',
    'a delegated follow-up cannot send without evidence of the interrupted settlement',
  ],
] as const;

type Finance = Awaited<ReturnType<typeof sessionProductHost>>['finance'];

export function interruptedClose(
  finance: Finance,
  scenario: (typeof interruptedCases)[number][0],
) {
  if (scenario !== 'live' && scenario !== 'held' && scenario !== 'absent')
    return undefined;
  const started = batchDeferred<void>();
  const release = batchDeferred<void>();
  let hold: AbortSignal | undefined;
  const refused = async () => {
    const directory = rolePathIn(
      process.env,
      P2P_ROLES.BUYER,
      ROLE_FILES.diagnostics,
    );
    const { component, operation, code } = BUYER_CHANNEL_DIAGNOSTICS;
    return (await readDiagnostics(directory, { component, operation })).some(
      (row) => row.code === code,
    );
  };
  finance.refuseClose(async () => {
    started.resolve();
    if (scenario === 'held') {
      hold = AbortSignal.timeout(10000);
      await bounded(release.promise, hold);
    }
  });
  return {
    release() {
      finance.refuseClose(false);
      release.resolve();
    },
    async wait() {
      const deadline = AbortSignal.timeout(10000);
      await bounded(started.promise, deadline);
      if (scenario === 'held') return;
      await acceptanceWait(refused, deadline);
      assert.equal(finance.settled.size, 0);
    },
    async finishHeld() {
      assert.ok(hold);
      hold.throwIfAborted();
      assert.equal(await refused(), false);
      release.resolve();
      await acceptanceWait(refused, hold);
    },
  };
}

export async function assertBlockedFollowup(
  response: Response,
  absent: boolean,
  finance: Finance,
  snapshot: BuyerApiKeysSnapshot,
  dispatches: number,
) {
  assert.equal(response.status, 503);
  assert.partialDeepStrictEqual(await response.json(), {
    error: {
      code: absent ? BUYER_KEY_CODES.REVIEW : PAID_BUYER_CODES.UNRESOLVED,
    },
  });
  assert.equal(dispatches, 1);
  assert.deepEqual(finance.calls, ['deposit']);
  assert.equal(finance.approvals(), 1);
  assert.equal(finance.settled.size, absent ? 0 : 1);
  assert.equal(snapshot.blocked, absent);
  assert.equal(snapshot.keys[0]?.reservedAtomic, absent ? '269' : '0');
  assert.equal(snapshot.keys[0]?.settledAtomic, absent ? '0' : '136');
  assert.equal(snapshot.keys[0]?.spentAtomic, absent ? '0' : '136');
}
