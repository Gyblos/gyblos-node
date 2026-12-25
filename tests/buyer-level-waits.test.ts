import assert from 'node:assert/strict';
import test from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import {
  BUYER_SELECTION_CODES,
  SELLER_FAILURE_PHASES,
} from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { selectAtLevel } from '@gyblos/buyer/level-selection';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { CONTROL_CODES, REASONING_LEVELS } from '@gyblos/protocol/constants';

import { request } from './support/seller-selection-fixture';

const { HIGH, OFF } = REASONING_LEVELS;
const { NO_CANDIDATES, RATE_LIMITED } = SELLER_SELECTION_CODES;
type Select = Parameters<typeof selectAtLevel>[0];
const LIMIT_MS = 30_000;
const ended = {
  [NO_CANDIDATES]: new FreeSelectionFailure({ ok: false, code: NO_CANDIDATES }),
  [RATE_LIMITED]: new FreeSelectionFailure({
    ok: false,
    code: RATE_LIMITED,
    cooldownUntil: LIMIT_MS,
  }),
};

for (const [ending, code] of [
  ['no seller answers without reasoning', NO_CANDIDATES],
  ['the seller without reasoning is at its limit', RATE_LIMITED],
] as const)
  void test(`a seller that is busy at a level is still waited for when ${ending}`, async () => {
    const pauses: number[] = [];
    const wait = busyWait(parseBuyerRoutingPolicy(undefined), {
      random: () => 0,
      pause: async (ms) => void pauses.push(ms),
    });
    const busy = new FreeSelectionFailure({
      ok: false,
      code: BUYER_SELECTION_CODES.NO_OFFER,
    });
    const choose = selectAtLevel(async (...[, options, , , wanted]) => {
      const turn = options.renewal!.wait;
      const heard = turn.watching(options.onSellerFailure);
      if (wanted.reasoning === HIGH) {
        heard.onSellerFailure({
          nodeId: 'B',
          phase: SELLER_FAILURE_PHASES.QUOTE,
          code: CONTROL_CODES.BUSY,
          reasoning: HIGH,
        });
        heard.unserved(new Map(), new Map());
        throw busy;
      }
      if (code === RATE_LIMITED) turn.limited(LIMIT_MS);
      throw ended[code];
    });
    const { signal } = new AbortController();
    const failure = await choose(
      { config: {} } as Parameters<Select>[0],
      { renewal: listingRenewal(1, wait) } as Parameters<Select>[1],
      new Set(),
      signal,
      { ...request({ reasoning: HIGH }), lowestReasoning: OFF },
    ).catch((error: unknown) => error);
    assert.ok(failure instanceof FreeSelectionFailure);
    assert.deepEqual([...wait.busyNow()], ['B']);
    assert.equal(await wait.turn(failure, signal), true);
    assert.deepEqual(pauses, [250]);
  });
