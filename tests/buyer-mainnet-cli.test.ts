import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test, { type TestContext } from 'node:test';

import { PAID_WITHDRAW_CODES } from '@gyblos/buyer/constants';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { chatSession } from '@gyblos/node-app/buyer-chat-cli';
import { runBuyerInit, terminalInitialize } from '@gyblos/node-app/buyer-init';
import {
  terminalConfirm,
  withdrawCommand,
  main as withdrawMain,
} from '@gyblos/node-app/buyer-withdraw-paid';
import {
  buildBuyerInit,
  BuyerInitError,
  type BuyerInitAnswers,
} from '@gyblos/node/buyer-init';
import { BUYER_INIT_CODES } from '@gyblos/node/buyer-init-constants';

import { inHome, setupBuyer } from './support/buyer-home';
import { answers, owner, sellerNodeId } from './support/buyer-init';

const MAINNET_CHAIN = solanaChain(SOLANA_NETWORKS.MAINNET);
const DEVNET_CHAIN = solanaChain(SOLANA_NETWORKS.DEVNET);

void test('buyer init defaults to mainnet and names the network, real USDC and the 1 USDC channel cap', async () => {
  let received: BuyerInitAnswers | undefined;
  let output = '';
  await runBuyerInit({
    preflight: async () => ({
      path: '/synthetic/buyer/config.toml',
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
  });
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

function errorTerminal(t: TestContext, value: boolean) {
  if (!('isTTY' in process.stderr))
    Object.defineProperty(process.stderr, 'isTTY', {
      configurable: true,
      writable: true,
      value: undefined,
    });
  return t.mock.property(process.stderr, 'isTTY', value);
}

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

void test('the mainnet withdraw question goes to stderr, so stdout stays one JSON record per line', async (t) => {
  const fixture = await withdrawHome(MAINNET_CHAIN.usdc);
  try {
    await inHome(fixture.directory, async () => {
      const input = Object.assign(new PassThrough(), { isTTY: true });
      const written = { stdout: '', stderr: '' };
      const capture = (stream: 'stdout' | 'stderr') =>
        t.mock.method(process[stream], 'write', (chunk: unknown) => {
          written[stream] += String(chunk);
          return true;
        });
      const mocks = [
        capture('stdout'),
        capture('stderr'),
        errorTerminal(t, true),
      ];
      let withdrawals = 0;
      try {
        const running = withdrawMain(
          async () => {
            withdrawals++;
            return [];
          },
          undefined,
          { confirm: (question) => terminalConfirm(question, input) },
        );
        input.end('y\n');
        await running;
      } finally {
        for (const mock of mocks) mock.mock.restore();
      }
      assert.equal(withdrawals, 1);
      const lines = written.stdout.split('\n').filter(Boolean);
      assert.ok(lines.length > 0);
      for (const line of lines) assert.doesNotThrow(() => JSON.parse(line));
      assert.match(written.stderr, /Continue\? \[y\/N\]/);
    });
  } finally {
    await rm(fixture.directory, { recursive: true, force: true });
  }
});

void test('mainnet withdraw refuses at once and names --yes when its question would not reach a terminal', async (t) => {
  const fixture = await withdrawHome(MAINNET_CHAIN.usdc);
  try {
    await inHome(fixture.directory, async (errors) => {
      const input = Object.assign(new PassThrough(), { isTTY: true });
      const shown = t.mock.method(process.stderr, 'write', () => true);
      const terminal = errorTerminal(t, false);
      let withdrawals = 0;
      try {
        const running = withdrawMain(
          async () => {
            withdrawals++;
            return [];
          },
          () => {},
          { confirm: (question) => terminalConfirm(question, input) },
        );
        setTimeout(() => input.end('y\n'), 500).unref();
        await running;
        assert.equal(input.writableEnded, false);
        assert.equal(shown.mock.callCount(), 0);
      } finally {
        shown.mock.restore();
        terminal.mock.restore();
      }
      assert.equal(withdrawals, 0);
      assert.equal(process.exitCode, 1);
      assert.deepEqual(errors, [PAID_WITHDRAW_CODES.NOT_CONFIRMED]);
      assert.match(errors[0]!, /pass --yes$/);
    });
  } finally {
    await rm(fixture.directory, { recursive: true, force: true });
  }
});

void test('the chat names the network a paid buyer pays on, and real USDC on mainnet', async () => {
  for (const [network, automatic, mode] of [
    [
      SOLANA_NETWORKS.MAINNET,
      true,
      'automatic (free or paid by signed quote; mainnet, real USDC)',
    ],
    [SOLANA_NETWORKS.MAINNET, false, 'paid (mainnet, real USDC)'],
    [SOLANA_NETWORKS.DEVNET, true, 'automatic (free or paid by signed quote)'],
    [SOLANA_NETWORKS.DEVNET, false, 'paid (devnet)'],
  ] as const) {
    let output = '';
    await chatSession({
      model: 'synthetic',
      maxTokens: 8,
      maxAtomic: '100',
      automatic,
      network,
      read: async () => '/exit',
      write: (text) => {
        output += text;
      },
      request: async () => {
        throw new Error('no request expected');
      },
    });
    assert.ok(output.includes(`Mode: ${mode}\n`), output);
  }
});

void test('a terminal init with a wrong-network RPC saves no role, so a corrected GYBLOS_RPC_URL succeeds next time', async () => {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'gyblos-init-rpc-')),
  );
  const saved = process.env.GYBLOS_RPC_URL;
  const mainnetRpc = 'https://mainnet.invalid/';
  try {
    await inHome(directory, async () => {
      const initialize = terminalInitialize(
        SOLANA_NETWORKS.MAINNET,
        undefined,
        async (url) =>
          url === mainnetRpc ? MAINNET_CHAIN.genesis : DEVNET_CHAIN.genesis,
      );
      process.env.GYBLOS_RPC_URL = DEVNET_CHAIN.rpcUrl;
      await assert.rejects(
        initialize(answers()),
        (error) =>
          error instanceof BuyerInitError &&
          error.code === BUYER_INIT_CODES.NETWORK,
      );
      await assert.rejects(readFile(join(directory, 'buyer', 'role.json')), {
        code: 'ENOENT',
      });
      process.env.GYBLOS_RPC_URL = mainnetRpc;
      await initialize(answers());
      const role = JSON.parse(
        await readFile(join(directory, 'buyer', 'role.json'), 'utf8'),
      ) as { rpcUrl: string; mint: string };
      assert.equal(role.rpcUrl, mainnetRpc);
      assert.equal(role.mint, MAINNET_CHAIN.usdc);
    });
  } finally {
    if (saved === undefined) delete process.env.GYBLOS_RPC_URL;
    else process.env.GYBLOS_RPC_URL = saved;
    await rm(directory, { recursive: true, force: true });
  }
});
