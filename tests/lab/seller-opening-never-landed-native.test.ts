import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { getTransferSolInstruction } from '@solana-program/system';
import {
  AccountRole,
  address,
  decompileTransactionMessage,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  lamports,
  type TransactionSigner,
} from '@solana/kit';
import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

import {
  batchSellerBuyerPaths,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import { createBatchBuyer } from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { droppedDeposit } from '../support/dropped-deposit';
import { parsed } from '../support/shared-channel';

async function openedByTheBuyer(
  wire: string,
  payer: TransactionSigner,
  feePayer: string,
) {
  const message = decompileTransactionMessage(
    getCompiledTransactionMessageDecoder().decode(
      getTransactionDecoder().decode(Buffer.from(wire, 'base64')).messageBytes,
    ),
  );
  const open = message.instructions.find(
    ({ accounts }) =>
      accounts?.[0]?.address === payer.address &&
      accounts[1]?.address === feePayer,
  );
  assert.ok(open?.accounts);
  const signed = {
    address: payer.address,
    role: AccountRole.WRITABLE_SIGNER,
    signer: payer,
  };
  return { ...open, accounts: [signed, signed, ...open.accounts.slice(2)] };
}

void test('a deposit whose signature expired without landing frees the place, and another buyer takes it', async (t) => {
  const { chain, registry, session, second, held, expire } =
    await droppedDeposit(t);
  await session.tick();
  assert.equal((await held()).length, 1, 'still able to land');
  await expire();
  assert.equal(session.snapshot().channelId, '');
  assert.deepEqual(await held(), []);
  chain.drops = false;
  const next = await registry
    .backend(second.terms.buyerNodeId)
    .create(second.terms, second.payload);
  t.after(next.dispose);
  assert.equal((await next.open(second.payload)).state, SESSION_STATES.OPEN);
});

void test('an opening proven while an old empty read is on its way is not released', async (t) => {
  const { session, first, chain, land, afterRead } = await droppedDeposit(t);
  await session.tick();
  chain.expired = true;
  chain.slots = 200n;
  await session.tick();
  chain.slots++;
  chain.drops = false;
  afterRead(async () => {
    await land();
    await session.open(first.payload);
  });
  await session.tick().catch(() => undefined);
  assert.equal(session.snapshot().state, SESSION_STATES.OPEN);
});

void test('the same buyer opens a new channel after its lost deposit is released', async (t) => {
  const { rig, vm, chain, registry, session, first, expire } =
    await droppedDeposit(t);
  await session.tick();
  await expire();
  await session.dispose();
  chain.drops = false;
  chain.expired = false;
  chain.slots = 0n;
  const terms = { ...first.terms, expiresAt: first.terms.expiresAt + 1 };
  const hints = vm.hints();
  const buyer = await createBatchBuyer({
    terms,
    payer: first.payer,
    now: rig.now,
    paths: batchSessionPathsIn(
      { GYBLOS_HOME: join(rig.root, 'buyer-again') },
      'buyer',
    ),
    hints: async () => ({
      blockhash: hints.recentBlockhash,
      lastValidBlockHeight: hints.lastValidBlockHeight,
      slot: hints.recentSlot,
    }),
  });
  t.after(buyer.dispose);
  const payload = await buyer.open();
  const backend = registry.backend(terms.buyerNodeId);
  assert.ok(backend.renew);
  await backend.renew('', terms, payload);
  const next = await backend.create(terms, payload);
  t.after(next.dispose);
  const opened = await next.open(payload);
  assert.equal(opened.state, SESSION_STATES.OPEN);
  assert.equal(
    (await registry.list())[0]?.stored.snapshot.channelId,
    opened.channelId,
  );
});

void test('a transaction of someone else that names the channel does not keep the place', async (t) => {
  const { vm, session, held, expire, first } = await droppedDeposit(t);
  await session.tick();
  const { channelId } = session.snapshot();
  const transfer = getTransferSolInstruction({
    source: vm.feePayer,
    destination: address(first.terms.buyer),
    amount: lamports(1n),
  });
  await vm.send([
    {
      ...transfer,
      accounts: [
        ...transfer.accounts,
        { address: address(channelId), role: AccountRole.READONLY },
      ],
    },
  ]);
  await expire();
  assert.deepEqual(await held(), []);
});

void test('a channel the buyer opens itself at the same address does not keep the place', async (t) => {
  const { vm, chain, session, held, first, wire } = await droppedDeposit(t);
  await session.tick();
  const { channelId } = session.snapshot();
  await vm.send([
    getTransferSolInstruction({
      source: vm.feePayer,
      destination: first.payer.address,
      amount: lamports(100_000_000n),
    }),
  ]);
  await vm.send([
    await openedByTheBuyer(wire(), first.payer, vm.feePayer.address),
  ]);
  assert.ok(
    await vm.signer.getAccountInfo?.(channelId, vm.network),
    'the buyer has a channel at that address',
  );
  chain.expired = true;
  chain.slots = 200n;
  await assert.rejects(session.tick(), { code: SESSION_CODES.UNVERIFIED });
  assert.equal((await held()).length, 1, 'one read is not enough');
  chain.slots++;
  await session.tick();
  assert.deepEqual(await held(), []);
});

void test('one read that does not know the signature is not proof while the deposit can still land', async (t) => {
  const { chain, session, held, land, first } = await droppedDeposit(t);
  chain.expired = true;
  await session.tick();
  assert.equal((await held()).length, 1, 'the signature was never seen valid');
  chain.expired = false;
  await session.tick();
  chain.expired = true;
  chain.slots = -50n;
  await assert.rejects(session.tick(), { code: SESSION_CODES.UNVERIFIED });
  assert.equal((await held()).length, 1, 'an older bank proves nothing');
  chain.slots = 0n;
  chain.expired = false;
  await land();
  const opened = await session.open(first.payload);
  assert.equal(opened.state, SESSION_STATES.OPEN);
});

void test('a deposit that landed keeps its place although one read hides the channel', async (t) => {
  const { chain, session, held, land, first } = await droppedDeposit(t);
  await session.tick();
  await land();
  chain.expired = true;
  chain.hidden = true;
  chain.slots = 200n;
  await session.tick();
  await session.tick();
  assert.equal((await held()).length, 1, 'the same bank twice is one read');
  chain.hidden = false;
  chain.slots = 201n;
  await session.tick();
  chain.hidden = true;
  chain.slots = 202n;
  await session.tick();
  assert.equal((await held()).length, 1, 'a read that saw it starts again');
  chain.hidden = false;
  assert.equal((await session.open(first.payload)).state, SESSION_STATES.OPEN);
});

void test('a deposit still being confirmed keeps its place, and frees it as soon as that ends', async (t) => {
  let end = () => {};
  const { session, failed, held, expire } = await droppedDeposit(
    t,
    new Promise((resolve) => {
      end = resolve;
    }),
  );
  await session.tick();
  await expire();
  assert.equal((await held()).length, 1, 'the seller may still send it');
  await failed;
  end();
  for (let left = 50; left > 0 && (await held()).length > 0; left--) {
    await delay(20);
    await session.tick();
  }
  assert.deepEqual(await held(), []);
});

void test('a landed channel is still closed when the signature check cannot be read', async (t) => {
  const { chain, session, land, advance } = await droppedDeposit(t);
  await land();
  chain.drops = false;
  chain.unreadable = true;
  advance(25 * 60 * 60 * 1000);
  await session.tick();
  assert.equal(session.snapshot().state, SESSION_STATES.CLOSED);
});

for (const closing of [false, true])
  void test(`an opening stored before a restart is freed once its opening window ended${closing ? ', also when an older seller had started to close it' : ''}`, async (t) => {
    const { chain, rig, registry, session, open, first, advance } =
      await droppedDeposit(t);
    await session.dispose();
    await registry.dispose();
    if (closing) {
      const { state: path } = batchSellerBuyerPaths(
        rig.paths,
        first.terms.buyerNodeId,
      );
      const record = parsed(await readFile(path, 'utf8'));
      await writeFile(
        path,
        JSON.stringify({ ...record, state: SESSION_STATES.CLOSING }),
        { mode: 0o600 },
      );
      advance(25 * 60 * 60 * 1000);
    }
    const restarted = await open();
    t.after(() => restarted.dispose());
    const stored = await restarted
      .backend(first.terms.buyerNodeId)
      .create(first.terms);
    t.after(stored.dispose);
    const tick = () => (closing ? stored.tick().catch(() => 0) : stored.tick());
    chain.expired = true;
    chain.slots = BigInt(UPTO_CHANNEL_ACCOUNT.openSlotWindow);
    await tick();
    assert.equal((await restarted.list()).length, 1, 'the last slot can open');
    for (let slot = 0; slot < 2; slot++) {
      chain.slots += 1n;
      await tick();
    }
    assert.deepEqual(await restarted.list(), []);
  });

void test('an opening that never landed does not start to close after its last day, and is freed', async (t) => {
  const { chain, session, held, advance } = await droppedDeposit(t);
  await session.tick();
  advance(25 * 60 * 60 * 1000);
  await session.tick().catch(() => undefined);
  assert.equal(session.snapshot().state, SESSION_STATES.OPENING);
  assert.equal((await held()).length, 1, 'still able to land');
  chain.expired = true;
  for (chain.slots = 200n; chain.slots < 202n; chain.slots++)
    await session.tick().catch(() => undefined);
  assert.deepEqual(await held(), []);
});
