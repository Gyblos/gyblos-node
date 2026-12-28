import assert from 'node:assert/strict';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { FILE_MODES } from '@gyblos/config';
import {
  batchSellerBuyerPaths,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import {
  createBatchBuyer,
  openBatchSellerRegistry,
} from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';

import { batchOfferFixture } from './batch-iroh-offer';
import { sellerRegistryRig } from './seller-session-registry';

type RigOptions = NonNullable<Parameters<typeof sellerRegistryRig>[1]>;

export async function sellerPlaces(t: TestContext, options: RigOptions = {}) {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await sellerRegistryRig(1, {
    depositAtomic: '10000',
    ...options,
    now: () => now,
  });
  t.after(rig.dispose);
  let checking: (() => unknown) | undefined;
  let sending: (() => unknown) | undefined;
  let refusals = 0;
  let brokenClose = false;
  const signer = {
    ...rig.vm.signer,
    getAccountInfo: async (
      ...args: Parameters<NonNullable<typeof rig.vm.signer.getAccountInfo>>
    ) => {
      const step = checking;
      checking = undefined;
      await step?.();
      return rig.vm.signer.getAccountInfo!(...args);
    },
    simulateTransaction: async (
      ...args: Parameters<NonNullable<typeof rig.vm.signer.simulateTransaction>>
    ) => {
      if (refusals > 0) {
        refusals -= 1;
        throw new Error('Synthetic refused simulation');
      }
      return rig.vm.signer.simulateTransaction!(...args);
    },
    sendTransaction: async (
      ...args: Parameters<typeof rig.vm.signer.sendTransaction>
    ) => {
      const step = sending;
      sending = undefined;
      await step?.();
      return rig.vm.signer.sendTransaction(...args);
    },
  };
  const offers = await batchOfferFixture(
    rig.buyers[0]!.terms,
    rig.vm.seller,
    rig.now,
  );
  const start = async () => {
    const registry = await openBatchSellerRegistry({
      ...rig.options,
      signer,
      maxSessions: 1,
    });
    const host = await startSellerSessionHost({
      registry: {
        ...registry,
        backend(peer) {
          const backend = registry.backend(peer);
          return {
            ...backend,
            async create(...args) {
              const session = await backend.create(...args);
              return {
                ...session,
                async dispose() {
                  await session.dispose();
                  if (brokenClose) throw new Error('Synthetic close failure');
                },
              };
            },
          };
        },
      },
      description: rig.buyers[0]!.terms,
      owner: rig.buyers[0]!.terms.owner,
      nodeId: rig.buyers[0]!.terms.sellerNodeId,
      now: rig.now,
      offers: () => [offers.live],
    });
    return { registry, host };
  };
  let seller = await start();
  const stop = async () => {
    await seller.host.close();
    await seller.registry.dispose();
  };
  t.after(stop);
  const request = async (index: number) => {
    const { terms, payload } = rig.buyers[index]!;
    const own = await batchOfferFixture(terms, rig.vm.seller, rig.now);
    return parseBatchChannelRequest({
      version: BATCH_CHANNEL.version,
      requestId: 'aa'.repeat(16),
      method: BATCH_METHODS.OPEN,
      params: { quote: await own.quote(1), terms, payload },
    });
  };
  const paths = (index: number) =>
    batchSellerBuyerPaths(rig.paths, rig.buyers[index]!.terms.buyerNodeId);
  return {
    rig,
    request,
    paths,
    async returning(index: number) {
      const first = rig.buyers[index]!;
      const session = await seller.registry
        .backend(first.terms.buyerNodeId)
        .create(first.terms, first.payload);
      await session.open(first.payload);
      await session.close();
      await session.dispose();
      const terms = {
        ...first.terms,
        expiresAt: first.terms.expiresAt + 1000,
      };
      const hints = rig.vm.hints();
      const buyer = await createBatchBuyer({
        terms,
        payer: first.payer,
        now: rig.now,
        paths: batchSessionPathsIn(
          { GYBLOS_HOME: join(rig.root, 'returning') },
          'buyer',
        ),
        hints: async () => ({
          blockhash: hints.recentBlockhash,
          lastValidBlockHeight: hints.lastValidBlockHeight,
          slot: hints.recentSlot,
        }),
      });
      rig.buyers[index] = { ...first, terms, payload: await buyer.open() };
      await buyer.dispose();
    },
    async moveToSingleSessionFile(index: number) {
      await stop();
      const { legacy } = rig.paths;
      await mkdir(legacy.directory, { recursive: true, mode: 0o700 });
      await rename(paths(index).state, legacy.state);
      await rm(rig.paths.children, { recursive: true, force: true });
      await rm(rig.paths.state, { force: true });
      seller = await start();
    },
    seller: () => seller,
    whileChecking: (step: () => unknown) => {
      checking = step;
    },
    beforeCheck: (count: number, step: () => unknown) => {
      let left = count;
      const next = () => {
        checking = next;
        left -= 1;
        if (left === 0) {
          checking = undefined;
          return step();
        }
        return undefined;
      };
      checking = next;
    },
    breakClose: (broken: boolean) => {
      brokenClose = broken;
    },
    refuseSimulations: (count: number) => {
      refusals = count;
    },
    whileSending: (step: () => unknown) => {
      sending = step;
    },
    open: async (index: number, signal = new AbortController().signal) =>
      seller.host.service.exchange(
        await request(index),
        rig.buyers[index]!.terms.buyerNodeId,
        signal,
      ),
    free: () => seller.registry.permits('cd'.repeat(32)),
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
    async restartWithIndex(index: number) {
      await stop();
      const { terms } = rig.buyers[index]!;
      await writeFile(
        rig.paths.state,
        JSON.stringify({
          version: 1,
          entries: [
            { buyerNodeId: terms.buyerNodeId, legacy: false, prepared: terms },
          ],
        }),
        { mode: FILE_MODES.privateFile },
      );
      seller = await start();
    },
    async restart() {
      await stop();
      seller = await start();
    },
    async killedAfterReserving(index: number) {
      const { terms, payload } = rig.buyers[index]!;
      const session = await seller.registry
        .backend(terms.buyerNodeId)
        .create(terms, payload);
      const files = [rig.paths.state, paths(index).state];
      const left = await Promise.all(files.map((file) => readFile(file)));
      await session.dispose();
      await stop();
      await mkdir(paths(index).directory, { recursive: true, mode: 0o700 });
      for (const [at, file] of files.entries())
        await writeFile(file, left[at]!, { mode: FILE_MODES.privateFile });
      seller = await start();
    },
  };
}
