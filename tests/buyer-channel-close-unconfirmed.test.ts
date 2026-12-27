import assert from 'node:assert/strict';
import test from 'node:test';

import { openingRefusal } from '@gyblos/node-app/buyer-channel-close-cli';
import { WITHDRAW_STEPS } from '@gyblos/node/buyer-withdraw';

import {
  DOCS,
  explain,
  offline,
  opened,
  run,
} from './support/channel-close-cli';

void test('a close the chain has not confirmed is not reported as requested', async (t) => {
  const f = await opened(t);
  const result = run(f, ['34343434', '--yes'], {
    pool: offline(f),
    mainnet: true,
    withdraw: async (id) => ({
      channelId: id,
      step: WITHDRAW_STEPS.CLOSE_REQUESTED,
      transaction: 'synthetic-signature',
      confirmed: false,
      retryAfterSeconds: 905,
      settlement: null,
      failure: null,
      failurePhase: null,
    }),
  });
  assert.equal(await result.code, 2);
  assert.deepEqual(result.err, []);
  assert.equal(
    result.out.join(''),
    explain(15) +
      'Seller 34343434 did not answer, so the buyer closes the channel on chain itself, as `gyblos buyer withdraw` does.\n' +
      'The close was sent, but the chain has not confirmed it, so it may not have been accepted. A running buyer (`gyblos buyer start` or the desktop app) checks it and finishes the close; `gyblos buyer channels` shows when the channel is closed.\n' +
      DOCS,
  );
});

void test('a close refused while the channel opens says what finishes the opening', () => {
  assert.match(openingRefusal('1a2b3c4d'), /still opening; nothing was closed/);
  assert.match(openingRefusal('1a2b3c4d'), /`gyblos buyer start`/);
  assert.match(openingRefusal('1a2b3c4d'), /`gyblos buyer withdraw`/);
});
