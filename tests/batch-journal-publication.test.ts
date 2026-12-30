import assert from 'node:assert/strict';
import {
  copyFile,
  link,
  mkdir,
  readdir,
  readFile,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { generateKeyPairSigner } from '@solana/kit';

import { FILE_MODES } from '@gyblos/config';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
  batchSellerBuyerPaths,
  batchSellerPathsIn,
} from '@gyblos/config/home-payments';
import {
  inspectBatchPool,
  openBatchBuyerPool,
  openBatchSellerRegistry,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { privateTemporaryPath } from '@gyblos/runtime/private-file';

import { sessionRig } from './support/batch-session';

const REFUSED = { code: SESSION_CODES.UNAVAILABLE };
const names = async (path: string) => (await readdir(dirname(path))).sort();

async function cutPool(t: TestContext, width?: number) {
  const rig = await sessionRig();
  t.after(rig.dispose);
  const paths = batchPoolPathsIn({ GYBLOS_HOME: join(rig.root, 'pool') });
  const open = () =>
    openBatchBuyerPool({
      paths,
      totalDepositAtomic: '2000',
      now: rig.now,
      backend: async () => {
        throw new Error('No financial construction required');
      },
    });
  const pool = await open();
  await pool.allocate(rig.terms, width);
  await pool.dispose();
  const index: { entries: { ready: boolean }[] } = JSON.parse(
    await readFile(paths.state, 'utf8'),
  );
  index.entries[0]!.ready = false;
  await writeFile(paths.state, JSON.stringify(index));
  const { state } = batchPoolChannelPaths(paths, rig.terms.sellerNodeId);
  return { rig, paths, state, open };
}

async function cutRegistry(t: TestContext, width?: number) {
  const { rig, state: journal } = await cutPool(t, width);
  const paths = batchSellerPathsIn({ GYBLOS_HOME: join(rig.root, 'seller') });
  const { buyerNodeId } = rig.terms;
  const { state } = batchSellerBuyerPaths(paths, buyerNodeId);
  await mkdir(dirname(state), {
    recursive: true,
    mode: FILE_MODES.privateDirectory,
  });
  await copyFile(journal, state);
  await writeFile(
    paths.state,
    JSON.stringify({
      version: 1,
      entries: [
        {
          buyerNodeId,
          legacy: false,
          prepared: rig.terms,
          preparedWindow: width,
        },
      ],
    }),
    { mode: FILE_MODES.privateFile },
  );
  const signer = await generateKeyPairSigner();
  const open = () =>
    openBatchSellerRegistry({
      ...rig.sellerOptions,
      paths,
      authorizer: signer,
      feePayer: signer,
      rpcUrl: 'http://127.0.0.1:9',
      maxSessions: 2,
    });
  return { state, open, buyerNodeId };
}

void test('a buyer pool finishes the journal that a stop left with two names, and reading it does not', async (t) => {
  const { paths, state, open } = await cutPool(t);
  await link(state, privateTemporaryPath(state));
  const left = await names(state);
  assert.equal(left.length, 2);
  const [row] = await inspectBatchPool(paths);
  assert.equal(row?.ready, false);
  assert.deepEqual(await names(state), left);
  const pool = await open();
  assert.equal((await pool.list()).length, 1);
  await pool.dispose();
  assert.equal((await names(state)).length, 1);
});

void test('a seller registry opens with the journal that a stop left with two names', async (t) => {
  const { state, open } = await cutRegistry(t);
  await link(state, privateTemporaryPath(state));
  const registry = await open();
  await registry.dispose();
});

void test('R01 a buyer preserves the four-slot journal across an interrupted publication', async (t) => {
  const { state, open } = await cutPool(t, 4);
  const before = await readFile(state, 'utf8');
  assert.partialDeepStrictEqual(JSON.parse(before), { maxInFlight: 4 });
  await link(state, privateTemporaryPath(state));
  assert.equal((await names(state)).length, 2);
  for (let restart = 0; restart < 2; restart++) {
    const pool = await open();
    await pool.dispose();
    assert.equal(await readFile(state, 'utf8'), before);
    assert.equal((await names(state)).length, 1);
  }
});

void test('R01 a seller releases its never-funded four-slot preparation after interrupted publication', async (t) => {
  const { state, open, buyerNodeId } = await cutRegistry(t, 4);
  const temporary = privateTemporaryPath(state);
  await link(state, temporary);
  for (let restart = 0; restart < 2; restart++) {
    const registry = await open();
    try {
      assert.deepEqual(await registry.list(), []);
      assert.equal(await registry.permits(buyerNodeId), true);
      assert.equal(await registry.backend(buyerNodeId).inspect(), undefined);
    } finally {
      await registry.dispose();
    }
    for (const path of [state, temporary])
      await assert.rejects(readFile(path), { code: 'ENOENT' });
  }
});

for (const [store, cut] of [
  ['buyer pool', cutPool],
  ['seller registry', cutRegistry],
] as const)
  void test(`a ${store} still refuses a journal with a foreign second name and keeps both`, async (t) => {
    const { state, open } = await cut(t);
    await link(state, join(dirname(state), 'copy.json'));
    const left = await names(state);
    await assert.rejects(open(), REFUSED);
    assert.deepEqual(await names(state), left);
  });
