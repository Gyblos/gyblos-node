import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { address, createSolanaRpc } from '@solana/kit';
import { toFacilitatorSvmSigner } from '@x402/svm';
import {
  UPTO_CHANNEL_ACCOUNT,
  UPTO_PROGRAM,
  uptoTokenAccount,
} from 'x402-upto-metered';

import {
  batchFacilitatorFor,
  batchSessionObserver,
  createBatchBuyer,
  createBatchSeller,
  type BatchBuyerOptions,
  type BatchSellerOptions,
} from '@gyblos/payments-upto/batch-session';
import { settlementShares } from '@gyblos/protocol/payment-binding';

import { batchChannelState } from '../support/batch-channel-state';
import { batchNativeFinancial } from '../support/batch-native';
import { validatorStartup } from './channel-validator-ports';
import { localHome, startLocal } from './offer-engines-local';

export async function validatorPeers(
  t: TestContext,
  buyerNodeId: string,
  sellerNodeId: string,
) {
  await using startup = await validatorStartup();
  const root = await localHome();
  const ledger = join(root, 'ledger');
  const f = await batchNativeFinancial(
    () => Math.floor(Date.now() / 1000) * 1000,
    { buyerNodeId, sellerNodeId },
    {
      home: root,
      depositAtomic: '1000000',
      signers: {
        funds: 2000000n,
      },
    },
  );
  await f.dispose();
  const { terms, vm } = f;
  const token = (owner: string) =>
    uptoTokenAccount(address(owner), vm.mint.address, TOKEN_PROGRAM_ADDRESS);
  const accounts = [vm.mint.address, vm.feePayer.address, vm.payer.address];
  for (const owner of [
    terms.buyer,
    terms.feePayer,
    terms.payTo,
    terms.treasury,
    UPTO_PROGRAM.treasuryOwners.mainnet,
  ])
    accounts.push(await token(owner));
  const { port, url } = startup;
  const args = [
    '--ledger',
    ledger,
    '--bind-address',
    '127.0.0.1',
    '--rpc-port',
    port,
    '--gossip-port',
    '18661',
    '--dynamic-port-range',
    '18290-18490',
    '--faucet-port',
    '18918',
    '--bpf-program',
    UPTO_PROGRAM.id,
    resolve('tests/fixtures/payment-channels-native.so'),
    '--quiet',
  ];
  const program = process.env.GYBLOS_LAB_TOKEN;
  assert.ok(program);
  assert.equal(
    createHash('sha256')
      .update(await readFile(program))
      .digest('hex'),
    '8190d3f7ceb6cb7a7a8d8924bff89f9f611e15ce1f806f2b6237f3311a98f697',
  );
  args.push('--bpf-program', TOKEN_PROGRAM_ADDRESS, program);
  for (const key of accounts) {
    const account = await vm.accountInfo(key, vm.network);
    assert.ok(account);
    const path = join(root, key + '.json');
    await writeFile(
      path,
      JSON.stringify({
        pubkey: key,
        account: {
          ...account,
          lamports: Number(account.lamports),
          executable: false,
          space: Buffer.from(account.data[0]!, 'base64').length,
          rentEpoch: 0,
        },
      }),
      { mode: 0o600 },
    );
    args.push('--account', key, path);
  }
  const child = await startLocal(t, root, port, 'solana-test-validator', args, {
    COPYFILE_DISABLE: '1',
  });
  const rpc = createSolanaRpc(url);
  for (let i = 0; i < 100; i++) {
    assert.equal(child.exitCode, null, 'validator exited during startup');
    if (
      (await rpc
        .getHealth()
        .send()
        .catch(() => undefined)) === 'ok'
    )
      break;
    await delay(200);
  }
  for (let i = 0; i < 200; i++) {
    if ((await rpc.getSlot({ commitment: 'finalized' }).send()) >= 2n) break;
    await delay(200);
  }
  const genesis = await rpc.getGenesisHash().send();
  const read = async (id: string) =>
    (
      await rpc
        .getAccountInfo(address(id), {
          encoding: 'base64',
          commitment: 'confirmed',
        })
        .send()
    ).value;
  assert.ok((await read(UPTO_PROGRAM.id))?.executable);
  const balance = async (owner: string) =>
    BigInt(
      (
        await rpc
          .getTokenAccountBalance(await token(owner), {
            commitment: 'confirmed',
          })
          .send()
      ).value.amount,
    );
  assert.equal(await balance(terms.buyer), 2000000n);
  const state = batchChannelState(
    async (id) => {
      const value = await read(id);
      if (!value) return null;
      return { owner: value.owner, data: [value.data[0], 'base64'] };
    },
    { network: vm.network, rentPayer: vm.feePayer.address },
  );
  const signer = toFacilitatorSvmSigner(vm.feePayer, { defaultRpcUrl: url });
  const observerRpc = new Proxy(rpc, {
    get(target, key) {
      if (key !== 'getGenesisHash') return Reflect.get(target, key);
      return () => ({
        send: async () => {
          assert.equal(child.exitCode, null);
          assert.equal(await rpc.getGenesisHash().send(), genesis);
          return vm.network.slice('solana:'.length) + '111111111111';
        },
      });
    },
  });
  const observerFor = (
    factory: typeof batchSessionObserver,
    side: 'buyer' | 'seller',
  ) =>
    factory({
      terms,
      paths: side === 'buyer' ? f.buyerOptions.paths : f.sellerOptions.paths,
      rpcUrl: url,
      rpc: observerRpc,
    });
  const buyerOptions: BatchBuyerOptions = {
    ...f.buyerOptions,
    hints: async () => {
      const latest = await rpc
        .getLatestBlockhash({ commitment: 'finalized' })
        .send();
      return {
        slot: String(latest.context.slot),
        blockhash: latest.value.blockhash,
        lastValidBlockHeight: String(latest.value.lastValidBlockHeight),
      };
    },
    chainDeposit: async (id) => {
      const found = await state(id);
      return (
        found && {
          open: found.status === UPTO_CHANNEL_ACCOUNT.statuses.OPEN,
          depositAtomic: found.depositAtomic,
          blockHeight: await rpc.getBlockHeight().send(),
        }
      );
    },
  };
  function sellerFor(factory: typeof batchSessionObserver): BatchSellerOptions {
    const observer = observerFor(factory, 'seller');
    return {
      ...f.sellerOptions,
      operationMs: 80000,
      pollMs: 120000,
      idleMs: 600000,
      unusedIdleMs: 600000,
      facilitator: batchFacilitatorFor(signer, terms),
      observeOpening: observer.openingProven,
      chainStatus: async (id) => {
        const found = await state(id);
        return (
          found && {
            status: found.status,
            settled: BigInt(found.settledAtomic),
            slot: await rpc.getSlot().send(),
          }
        );
      },
      chainDeposit: async (id) => (await state(id))?.depositAtomic,
      observe: async (id) => {
        const found = await state(id);
        if (found?.status !== UPTO_CHANNEL_ACCOUNT.statuses.DISTRIBUTED)
          return undefined;
        const until = performance.now() + 70000;
        const latest = (
          await rpc
            .getSignaturesForAddress(address(id), { commitment: 'confirmed' })
            .send()
        ).find((row) => row.err === null);
        assert.ok(latest);
        while (
          !(
            await rpc
              .getSignaturesForAddress(address(id), { commitment: 'finalized' })
              .send()
          ).some(
            (row) => row.err === null && row.signature === latest.signature,
          )
        ) {
          assert.ok(performance.now() < until);
          await delay(250);
        }
        const shares = settlementShares(
          found.settledAtomic,
          terms.protocolFeeBps,
        );
        assert.equal(
          await balance(terms.buyer),
          2000000n - BigInt(found.settledAtomic),
        );
        assert.equal(await balance(terms.payTo), BigInt(shares.sellerAtomic));
        assert.equal(await balance(terms.treasury), BigInt(shares.feeAtomic));
        return observer.settlement(id);
      },
    };
  }
  assert.equal(await rpc.getGenesisHash().send(), genesis);
  return {
    buyerOptions,
    sellerFor,
    observerFor,
    sellerPaths: f.sellerOptions.paths,
    terms,
    owner: f.owner,
    async checkDeposit() {
      assert.equal(await balance(terms.buyer), 1000000n);
    },
  };
}

export async function validatorChannel(
  t: TestContext,
  buyerNodeId: string,
  sellerNodeId: string,
) {
  const fixture = await validatorPeers(t, buyerNodeId, sellerNodeId);
  const buyer = await createBatchBuyer(fixture.buyerOptions);
  t.after(() => buyer.dispose());
  const sellerOptions = fixture.sellerFor(batchSessionObserver);
  const seller = await createBatchSeller(sellerOptions);
  t.after(() => seller.dispose());
  const start = performance.now();
  await seller.open(await buyer.open());
  await fixture.checkDeposit();
  t.diagnostic(
    'Local validator OPEN ms ' + Math.round(performance.now() - start),
  );
  return {
    buyer,
    seller,
    terms: fixture.terms,
    owner: fixture.owner,
    observe: sellerOptions.observe,
  };
}
