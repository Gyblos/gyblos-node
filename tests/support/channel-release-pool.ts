import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import { openBatchBuyerPool } from '@gyblos/payments-upto/batch-session';

import { sessionRig } from './batch-session';
import { current, sourcePeer } from './channel-beta';
import { blockIntent } from './session-block-intent';

export const candidate = { ...current, openBatchBuyerPool };

export function releasedPoolWriter() {
  return sourcePeer(
    'beta21',
    candidate,
    `export { openBatchBuyerPool } from '@gyblos/payments-upto/batch-session';`,
  );
}

export async function digest(home: string) {
  const hash = createHash('sha256');
  const directory = batchPoolPathsIn({ GYBLOS_HOME: home }).directory;
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name).slice(directory.length + 1),
    )
    .sort();
  assert.ok(files.length >= 2);
  for (const file of files) {
    hash.update(JSON.stringify(file));
    hash.update(
      createHash('sha256')
        .update(await readFile(join(directory, file)))
        .digest(),
    );
  }
  return hash.digest('hex');
}

export async function createPool(
  api: typeof candidate,
  home: string,
  uncertain: boolean,
  depositAtomic = '10000',
) {
  const now = Date.now();
  const rig = await sessionRig({ clock: () => now, depositAtomic });
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => rm(rig.root, { force: true, recursive: true }));
  await rig.dispose();
  const { terms } = rig;
  const paths = batchPoolPathsIn({ GYBLOS_HOME: home });
  const pool = await api.openBatchBuyerPool({
    paths,
    totalDepositAtomic: terms.depositAtomic,
    now: rig.now,
    backend: async () => assert.fail('No external payment backend'),
  });
  cleanup.defer(() => pool.dispose());
  await pool.allocate(terms);
  const wallet = await api.createBatchBuyer({
    ...rig.buyerOptions,
    paths: batchPoolChannelPaths(paths, terms.sellerNodeId),
  });
  cleanup.defer(() => wallet.dispose());
  const seller = await api.createBatchSeller(rig.sellerOptions);
  cleanup.defer(() => seller.dispose());
  await seller.open(await wallet.open());
  for (const sequence of [1, 2]) {
    const request = rig.request(sequence);
    await pool.begin(terms.sellerNodeId, request.requestId);
    await wallet.beginBlocks(request);
    await seller.reserveBlocks(request, terms.buyerNodeId);
    const intent = blockIntent(
      request,
      0,
      '40',
      true,
      wallet.snapshot().cumulativeAtomic,
    );
    await seller.checkpoint(intent);
    const voucher = await wallet.approveBlock(intent, '40');
    await seller.acceptBlock(intent, voucher, terms.buyerNodeId);
    await wallet.acknowledgeBlock(intent);
    assert.equal(await pool.resolve(terms.sellerNodeId), true);
  }
  assert.deepEqual(rig.calls, ['deposit']);
  assert.equal(wallet.snapshot().cumulativeAtomic, '80');
  if (uncertain) {
    const request = rig.request(3);
    await pool.begin(terms.sellerNodeId, request.requestId);
    await wallet.beginBlocks(request);
  }
  const [entry] = await pool.list();
  assert.equal(entry?.uncertain, uncertain);
  assert.equal(entry?.stored?.blockWindow, undefined);
  return {
    ok: true,
    version: 1,
    data: {
      channels: [
        {
          sellerNodeId: terms.sellerNodeId,
          seller: terms.owner,
          channelId: wallet.snapshot().channelId,
          state: uncertain
            ? BUYER_CHANNEL_STATES.UNCERTAIN
            : BUYER_CHANNEL_STATES.OPEN,
          usedAtomic: '80',
          depositAtomic: terms.depositAtomic,
          depositPending: false,
          refundSettled: false,
          expiresAt: terms.expiresAt,
          returnsAtomic: uncertain ? null : String(BigInt(depositAtomic) - 80n),
          withdrawDelaySeconds: terms.withdrawDelaySeconds,
          legacy: false,
          models: [],
          closedAt: null,
        },
      ],
    },
  };
}
