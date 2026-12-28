import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import {
  getSignatureFromTransaction,
  getTransactionDecoder,
} from '@solana/kit';

import { openBatchSellerRegistry } from '@gyblos/payments-upto/batch-session';

import { sellerRegistryRig } from './seller-session-registry';

const NOW = 1_800_000_000_000;

export async function droppedDeposit(
  t: TestContext,
  confirming?: Promise<void>,
) {
  let now = NOW;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await sellerRegistryRig(1, { openingConfirmMs: 0 });
  t.after(rig.dispose);
  const { vm } = rig;
  const chain = {
    drops: true,
    hidden: false,
    slots: 0n,
    expired: false,
    unreadable: false,
  };
  const wires: string[] = [];
  const signer = {
    ...vm.signer,
    sendTransaction: async (
      ...args: Parameters<typeof vm.signer.sendTransaction>
    ) => {
      if (!chain.drops) return vm.signer.sendTransaction(...args);
      wires.push(args[0]);
      return getSignatureFromTransaction(
        getTransactionDecoder().decode(Buffer.from(args[0], 'base64')),
      );
    },
    confirmTransaction: async (
      ...args: Parameters<typeof vm.signer.confirmTransaction>
    ) => {
      if (chain.drops) {
        await confirming;
        throw new Error('synthetic confirmation timeout');
      }
      return vm.signer.confirmTransaction(...args);
    },
  };
  const base = rig.options.rpc;
  let reading: (() => Promise<unknown>) | undefined;
  const slot = () => vm.slot() + chain.slots;
  const rpc: typeof base = {
    ...base,
    isBlockhashValid: ((...args: Parameters<typeof base.isBlockhashValid>) => ({
      send: async () => {
        if (chain.unreadable) throw new Error('synthetic read failure');
        const found = await base.isBlockhashValid(...args).send();
        return {
          context: { slot: slot() },
          value: found.value && !chain.expired,
        };
      },
    })) as typeof base.isBlockhashValid,
    getAccountInfo: ((...args: Parameters<typeof base.getAccountInfo>) => ({
      send: async () => {
        const found = await base.getAccountInfo(...args).send();
        const step = reading;
        reading = undefined;
        await step?.();
        return {
          context: { slot: slot() },
          value: chain.hidden ? null : found.value,
        };
      },
    })) as typeof base.getAccountInfo,
  };
  const open = () =>
    openBatchSellerRegistry({
      ...rig.options,
      signer,
      rpc,
      now: () => now,
      maxSessions: 1,
      ...(confirming && { operationMs: 500 }),
    });
  const registry = await open();
  t.after(() => registry.dispose());
  const [first, second] = rig.buyers;
  assert.ok(first && second);
  const backend = registry.backend(first.terms.buyerNodeId);
  const session = await backend.create(first.terms, first.payload);
  t.after(session.dispose);
  let ended = false;
  const failed = assert
    .rejects(session.open(first.payload))
    .finally(() => (ended = true));
  if (confirming)
    while (wires.length === 0 && !ended)
      await new Promise((resolve) => setImmediate(resolve));
  else await failed;
  const held = async () =>
    (await registry.list()).map((row) => row.buyerNodeId);
  assert.equal(new Set(wires).size, 1, 'the deposit was sent and lost');
  assert.deepEqual(await held(), [first.terms.buyerNodeId]);
  return {
    rig,
    vm,
    chain,
    registry,
    open,
    backend,
    session,
    failed,
    first,
    second,
    held,
    advance: (ms: number) => (now += ms),
    async expire(ticking: { tick(): Promise<unknown> } = session) {
      chain.expired = true;
      chain.slots = 200n;
      await ticking.tick();
      chain.slots++;
      await ticking.tick();
    },
    afterRead: (step: () => Promise<unknown>) => {
      reading = step;
    },
    wire: () => wires[0]!,
    land: () => vm.signer.sendTransaction(wires[0]!, vm.network),
  };
}
