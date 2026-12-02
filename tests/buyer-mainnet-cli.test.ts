// The buyer commands on mainnet: init names the network and its pilot cap, and withdraw asks before it
// signs with the buyer wallet. Injected terminals and withdrawals only; nothing is signed or sent.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { PAID_WITHDRAW_CODES } from '@gyblos/buyer/constants';
import { runBuyerInit } from '@gyblos/node-app/buyer-init';
import { main as withdrawMain } from '@gyblos/node-app/buyer-withdraw-paid';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import {
  buildBuyerInit,
  type BuyerInitAnswers,
} from '@gyblos/node/buyer-init';

import { inHome, setupBuyer } from './support/buyer-home';
import { owner, sellerNodeId } from './support/buyer-init';

const MAINNET_CHAIN = solanaChain(SOLANA_NETWORKS.MAINNET);
const DEVNET_CHAIN = solanaChain(SOLANA_NETWORKS.DEVNET);

void test('mainnet init names the network, real USDC and the 1 USDC channel cap', async () => {
  let received: BuyerInitAnswers | undefined;
  let output = '';
  await runBuyerInit(
    {
      preflight: async () => ({
        path: '/synthetic/buyer/selection.json',
        exists: false,
      }),
      read: async (question) => {
        if (question.startsWith('Seller NodeId')) return sellerNodeId;
        if (question.startsWith('Seller owner')) return owner;
        if (question.startsWith('Save')) return 'yes';
        return '';
      },
      write: (text) => {
        output += text;
      },
      initialize: async (input) => {
        received = input;
      },
    },
    undefined,
    SOLANA_NETWORKS.MAINNET,
  );
  assert.ok(received);
  assert.equal(received.rpcUrl, MAINNET_CHAIN.rpcUrl);
  assert.equal(
    buildBuyerInit(received, SOLANA_NETWORKS.MAINNET).request.asset,
    MAINNET_CHAIN.usdc,
  );
  assert.match(output, /Configure a mainnet buyer/);
  assert.match(output, /real USDC/);
  assert.match(output, /at most 1 USDC/);
  assert.doesNotMatch(output, /devnet/);
});

async function withdrawHome(mint: string) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-withdraw-cli-'));
  const buyer = await setupBuyer(directory, mint);
  return { directory, buyer };
}

void test('mainnet withdraw signs nothing until the buyer confirms, and --yes confirms for scripts', async () => {
  const fixture = await withdrawHome(MAINNET_CHAIN.usdc);
  try {
    await inHome(fixture.directory, async (errors) => {
      let withdrawals = 0;
      const withdraw = async () => {
        withdrawals++;
        return [];
      };
      const questions: string[] = [];
      await withdrawMain(withdraw, () => {}, {
        confirm: async (question) => {
          questions.push(question);
          return false;
        },
      });
      assert.equal(withdrawals, 0);
      assert.equal(process.exitCode, 1);
      assert.deepEqual(errors, [PAID_WITHDRAW_CODES.NOT_CONFIRMED]);
      assert.equal(questions.length, 1);
      assert.match(questions[0]!, /mainnet/);
      assert.ok(questions[0]!.includes(fixture.buyer));

      process.exitCode = 0;
      await withdrawMain(withdraw, () => {}, { confirm: async () => true });
      assert.equal(withdrawals, 1);
      assert.equal(process.exitCode, 0);

      await withdrawMain(withdraw, () => {}, {
        yes: true,
        confirm: async () => assert.fail('--yes needs no question'),
      });
      assert.equal(withdrawals, 2);
    });
  } finally {
    await rm(fixture.directory, { recursive: true, force: true });
  }
});

void test('devnet withdraw keeps running without a question', async () => {
  const fixture = await withdrawHome(DEVNET_CHAIN.usdc);
  try {
    await inHome(fixture.directory, async () => {
      let withdrawals = 0;
      await withdrawMain(
        async () => {
          withdrawals++;
          return [];
        },
        () => {},
        { confirm: async () => assert.fail('devnet asks nothing') },
      );
      assert.equal(withdrawals, 1);
      assert.equal(process.exitCode, 0);
    });
  } finally {
    await rm(fixture.directory, { recursive: true, force: true });
  }
});
