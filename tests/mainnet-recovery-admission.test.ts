// Recovery admission uses synthetic journals, RPCs and signers; no live chain or key is read.
import assert from 'node:assert/strict';
import test from 'node:test';

import { generateKeyPairSigner } from '@solana/kit';
import { SOLANA_MAINNET_CAIP2 } from '@x402/svm';

import { DEVNET, DEVNET_GENESIS, TOKEN_PROGRAM_ADDRESS } from '@gyblos/config';
import { createUptoWithdrawal } from '@gyblos/payments-upto';
import { PAYMENT_ERROR_CODES } from '@gyblos/protocol/constants';
import { PaymentError } from '@gyblos/protocol/payment';

import { withdrawChain } from './support/upto-withdraw-chain';

const ADDRESS = '11111111111111111111111111111111';
const refused = (error: unknown) =>
  error instanceof PaymentError &&
  error.code === PAYMENT_ERROR_CODES.UNTRUSTED_TERMS;

void test('mainnet withdrawal refuses an RPC that serves another network before sends', async () => {
  const payer = await generateKeyPairSigner();
  const double = withdrawChain({ accounts: new Map(), blockTime: 0n });
  const withdrawal = createUptoWithdrawal(double.rpc, {
    payer,
    network: SOLANA_MAINNET_CAIP2,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  await assert.rejects(
    withdrawal.withdraw({
      channelId: ADDRESS,
      mint: ADDRESS,
      rentPayer: ADDRESS,
      maxAtomic: '1',
      splits: [{ recipient: ADDRESS, bps: 10_000 }],
    }),
    refused,
  );
  assert.equal(double.sent.length, 0);
});

void test('wrong-chain RPC is refused before direct withdrawal', async () => {
  const payer = await generateKeyPairSigner();
  const double = withdrawChain({ accounts: new Map(), blockTime: 0n });
  let genesisReads = 0;
  const rpc = {
    ...double.rpc,
    getGenesisHash: () => ({
      send: async () => {
        genesisReads++;
        return 'wrong-chain';
      },
    }),
  };
  const withdrawal = createUptoWithdrawal(rpc, {
    payer,
    network: DEVNET,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  await assert.rejects(
    withdrawal.withdraw({
      channelId: ADDRESS,
      mint: ADDRESS,
      rentPayer: ADDRESS,
      maxAtomic: '1000',
      splits: [],
    }),
    refused,
  );
  assert.equal(genesisReads, 1);
  assert.deepEqual(double.reads, []);
  assert.deepEqual(double.sent, []);
});

void test('withdrawal fixes RPC methods before the genesis check', async () => {
  const payer = await generateKeyPairSigner();
  const double = withdrawChain({ accounts: new Map(), blockTime: 0n });
  let foreignReads = 0;
  const rpc = { ...double.rpc };
  rpc.getGenesisHash = () => ({
    send: async () => {
      rpc.getAccountInfo = () => ({
        send: async () => {
          foreignReads++;
          throw new Error('wrong RPC');
        },
      });
      return DEVNET_GENESIS;
    },
  });
  const withdrawal = createUptoWithdrawal(rpc, {
    payer,
    network: DEVNET,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  const result = await withdrawal.withdraw({
    channelId: ADDRESS,
    mint: ADDRESS,
    rentPayer: ADDRESS,
    maxAtomic: '1000',
    splits: [],
  });
  assert.equal(result.step, 'nothing');
  assert.equal(foreignReads, 0);
  assert.equal(double.sent.length, 0);
});

void test('withdrawal fixes its channel and split inputs before waiting for genesis', async () => {
  const payer = await generateKeyPairSigner();
  const double = withdrawChain({ accounts: new Map(), blockTime: 0n });
  let releaseGenesis: ((value: string) => void) | undefined;
  let splitReads = 0;
  const seen: string[] = [];
  const rpc = {
    ...double.rpc,
    getGenesisHash: () => ({
      send: () =>
        new Promise<string>((resolve) => {
          releaseGenesis = resolve;
        }),
    }),
    getAccountInfo: (...args: Parameters<typeof double.rpc.getAccountInfo>) => {
      seen.push(String(args[0]));
      return double.rpc.getAccountInfo(...args);
    },
  };
  const split = { recipient: ADDRESS, bps: 1 };
  Object.defineProperty(split, 'bps', {
    get: () => {
      splitReads++;
      return 1;
    },
  });
  const query = {
    channelId: ADDRESS,
    mint: ADDRESS,
    rentPayer: ADDRESS,
    maxAtomic: '1000',
    splits: [split],
  };
  const withdrawal = createUptoWithdrawal(rpc, {
    payer,
    network: DEVNET,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  const pending = withdrawal.withdraw(query);
  const readsBeforeGenesis = splitReads;
  query.channelId = 'SysvarRent111111111111111111111111111111111';
  split.recipient = query.channelId;
  assert.ok(releaseGenesis);
  releaseGenesis(DEVNET_GENESIS);
  const result = await pending;
  assert.equal(result.step, 'nothing');
  assert.deepEqual(seen, [ADDRESS]);
  assert.notEqual(readsBeforeGenesis, 0);
  assert.deepEqual(double.sent, []);
});

void test('withdrawal accepts query and split getters on a prototype', async () => {
  const payer = await generateKeyPairSigner();
  const double = withdrawChain({ accounts: new Map(), blockTime: 0n });
  let splitReads = 0;
  class Split {
    get recipient() {
      splitReads++;
      return ADDRESS;
    }
    get bps() {
      splitReads++;
      return 1;
    }
  }
  class Query {
    get channelId() {
      return ADDRESS;
    }
    get mint() {
      return ADDRESS;
    }
    get rentPayer() {
      return ADDRESS;
    }
    get maxAtomic() {
      return '1000';
    }
    get splits() {
      return [new Split()];
    }
  }
  const withdrawal = createUptoWithdrawal(double.rpc, {
    payer,
    network: DEVNET,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  assert.equal((await withdrawal.withdraw(new Query())).step, 'nothing');
  assert.equal(double.sent.length, 0);
  assert.equal(splitReads, 2);
});
