import assert from 'node:assert/strict';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { FILE_MODES } from '@gyblos/config';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost, type CliE2eHost } from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const RUNNING =
  'Another Gyblos buyer is running with this home. Stop it first: press Ctrl+C where `gyblos buyer start`, `free` or `chat` is running, or quit the desktop app. Then run this command again.';
const UNREADABLE =
  'Your payment records (the `payments` folder in the buyer home) could not be read. Do not delete them: they track the money in your open channels. Stop every buyer, make sure the folder and its files belong to you and only you can open them (`chmod 700` for folders, `chmod 600` for files), then try again. If the records are damaged, `gyblos buyer withdraw` can still ask for your deposits back; it shows when to run it again. If none of this helps, ask in the Gyblos Telegram group (t.me/gyblos) before changing anything.';
const QUESTION = 'synthetic question about the records';
const CLOSE_WINDOW_MS = 16 * 60_000;

interface Step {
  step: string;
}
interface Failure {
  code: string;
  message: string;
  remediation: string;
  detail: Record<string, unknown>;
}

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

async function failure(buyer: Buyer, args: readonly string[]) {
  const result = await buyer.run([...args, '--json']);
  assert.deepEqual([args, result.code, result.stderr], [args, 1, '']);
  const { code, message, remediation, detail } = JSON.parse(
    result.stdout,
  ) as Failure;
  return { code, message, remediation, reason: detail.reason };
}

async function lines(buyer: Buyer, args: readonly string[]) {
  const result = await buyer.run(args);
  assert.deepEqual([args, result.code], [args, 1]);
  return result.stderr.trimEnd().split('\n');
}

void test(
  'a second buyer is told to stop the first one, and works after that',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const id = seller.role.nodeId.slice(0, 8);
      await buyer.start();
      assert.equal((await buyer.ask(QUESTION)).execution, 'paid');
      const money = async () => [await buyer.balance(), await buyer.pool()];
      const before = await money();

      for (const args of [
        ['buyer', 'chat'],
        ['buyer', 'start'],
        ['buyer', 'free'],
        ['buyer', 'withdraw', '--yes'],
      ])
        assert.deepEqual(await lines(buyer, args), [RUNNING], args.join(' '));
      assert.deepEqual(await lines(buyer, ['buyer', 'channels', 'close', id]), [
        RUNNING,
        'Nothing was closed. With every buyer stopped, `gyblos buyer withdraw` can also close it on chain.',
      ]);
      const running = {
        code: 'CLI_ALREADY_RUNNING',
        message: RUNNING,
        remediation: 'Stop the other process using this home.',
      };
      assert.deepEqual(await failure(buyer, ['buyer', 'chat']), {
        ...running,
        reason: 'BUYER_PAYMENT_JOURNAL_UNAVAILABLE',
      });
      assert.deepEqual(await failure(buyer, ['buyer', 'withdraw', '--yes']), {
        ...running,
        reason: undefined,
      });
      assert.equal(
        (await failure(buyer, ['buyer', 'channels', 'close', id])).code,
        running.code,
      );
      assert.deepEqual(await money(), before);
      assert.equal((await buyer.current().stop()).code, 0);
      assert.equal((await buyer.run(['buyer', 'chat'], ['/exit'])).code, 0);
    } finally {
      await host.close();
    }
  },
);

void test(
  'unreadable payment records are named and kept, and the withdrawal they suggest recovers the deposit',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const id = seller.role.nodeId.slice(0, 8);
      const paths = batchPoolPathsIn(buyer.env);
      const before = await buyer.balance();
      await buyer.start();
      assert.equal((await buyer.ask(QUESTION)).execution, 'paid');
      assert.equal((await buyer.current().stop()).code, 0);

      const unreadable = {
        code: 'CLI_PRIVATE_FILE_UNREADABLE',
        message: UNREADABLE,
        remediation: 'Check that the home directory belongs to this account.',
      };
      await chmod(paths.directory, 0o755);
      assert.deepEqual(await lines(buyer, ['buyer', 'chat']), [UNREADABLE]);
      assert.deepEqual(await failure(buyer, ['buyer', 'chat']), {
        ...unreadable,
        reason: 'PRIVATE_FILE_UNAVAILABLE',
      });
      await chmod(paths.directory, FILE_MODES.privateDirectory);
      assert.equal((await buyer.run(['buyer', 'chat'], ['/exit'])).code, 0);

      await writeFile(paths.state, '{damaged');
      for (const args of [
        ['buyer', 'channels'],
        ['buyer', 'channels', 'close', id],
      ]) {
        assert.deepEqual(
          await lines(buyer, args),
          [UNREADABLE],
          args.join(' '),
        );
        assert.deepEqual(await failure(buyer, args), {
          ...unreadable,
          reason: undefined,
        });
      }
      assert.equal(await readFile(paths.state, 'utf8'), '{damaged');
      await seller.current().stop();
      const recovered: string[] = [];
      const withdraw = async () => {
        const { stdout } = await buyer.run(['buyer', 'withdraw', '--yes']);
        return (JSON.parse(stdout.split('\n')[0]!) as Step).step;
      };
      for (const wait of [0, CLOSE_WINDOW_MS]) {
        if (wait) await host.advance(wait);
        recovered.push(await withdraw());
      }
      await host.advance(CLOSE_WINDOW_MS);
      let last = await withdraw();
      const deadline = Date.now() + CLI_E2E.finalMs;
      while (last === 'close-requested' && Date.now() < deadline)
        last = await withdraw();
      recovered.push(last);
      assert.deepEqual(recovered, [
        'close-requested',
        'close-requested',
        'distributed',
      ]);
      assert.equal(await buyer.balance(), before);
    } finally {
      await host.close();
    }
  },
);
