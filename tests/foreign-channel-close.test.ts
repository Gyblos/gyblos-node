import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  batchSessionObserver,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { markedLandedRig } from './support/batch-absence';
import { withRpc } from './support/unsent-opening';

type Page = { slot: bigint }[];

void test('the close of a channel that another opening created is refused on every reading', async (t) => {
  const rig = await markedLandedRig(t);
  await rig.financial.seller().close();
  const paths = rig.options.paths.legacy;
  const journal = await inspectBatchSession(paths);
  assert.ok(journal);
  const { rpc } = rig.options;
  assert.ok(rpc);
  const observer = batchSessionObserver({
    terms: rig.financial.terms,
    paths,
    rpcUrl: 'http://127.0.0.1:9',
    rpc: withRpc(rpc, {
      getSignaturesForAddress: (
        ...args: Parameters<typeof rpc.getSignaturesForAddress>
      ) => ({
        send: async () => {
          const page: Page = [
            ...(await rpc.getSignaturesForAddress(...args).send()),
          ];
          return page.slice(0, -1);
        },
      }),
    }),
  });
  const { channelId } = journal.snapshot;
  for (const reading of ['first', 'second'])
    await assert.rejects(
      observer.status(channelId, new AbortController().signal),
      { code: SESSION_CODES.UNVERIFIED },
      reading,
    );
});
