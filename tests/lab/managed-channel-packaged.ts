import assert from 'node:assert/strict';
import { cp } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { listBuyerChannels } from '@gyblos/node/buyer-channels';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import { cliReaders } from '../support/channel-reader-cli';
import { desktopReaders } from '../support/channel-reader-desktop';
import { digest } from '../support/channel-release-pool';

export async function packagedSession(
  portfolio: string,
  channelId: string,
  approved: bigint,
  state: typeof BUYER_CHANNEL_STATES.OPEN | typeof BUYER_CHANNEL_STATES.CLOSED,
) {
  assert.ok(process.env.GYBLOS_LAB_CANDIDATE_CLI);
  await using resources = new AsyncDisposableStack();
  const cli = await cliReaders();
  const desktop = await desktopReaders(resources);
  const environment = { GYBLOS_HOME: portfolio };
  const observed = Date.now();
  if (state === BUYER_CHANNEL_STATES.CLOSED) {
    const [closed] = await listBuyerChannels(environment, observed);
    assert.equal(closed?.closedAt, observed);
  }
  const before = await digest(portfolio);
  const channels = await listBuyerChannels(environment, Date.now());
  assert.equal(channels.length, 1);
  const [item] = channels;
  assert.ok(item);
  assert.equal(item.channelId, channelId);
  assert.equal(item.state, state);
  assert.equal(
    item.closedAt,
    state === BUYER_CHANNEL_STATES.CLOSED ? observed : null,
  );
  assert.equal(item.depositAtomic, '1000000');
  assert.equal(item.usedAtomic, String(approved));
  assert.equal(item.returnsAtomic, String(1000000n - approved));
  const read = await cli(portfolio);
  assert.ok(
    isDeepStrictEqual(read, { ok: true, version: 1, data: { channels } }),
    'CLI balances must match the managed ledger',
  );
  for (const order of ['beta21', 'candidate'] as const) {
    await desktop(order, state, async (home) => {
      await cp(
        batchPoolPathsIn(environment).directory,
        batchPoolPathsIn({ GYBLOS_HOME: home }).directory,
        { recursive: true, errorOnExist: true, force: false },
      );
      assert.equal(await digest(home), before, state + ' copy differs');
    });
  }
  assert.equal(await digest(portfolio), before);
}
