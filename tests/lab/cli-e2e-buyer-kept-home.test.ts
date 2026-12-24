import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { ROLE_FILES, rolePathIn } from '@gyblos/config/home';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost, type CliE2eHost } from '../support/cli-e2e-host';
import { leaveOldLock } from '../support/left-lock';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const NO_SETTINGS =
  'No buyer settings found in this home. Run `gyblos buyer init` first. It keeps a wallet and payment records that are already here.';
const DAMAGED_ROLE =
  'The role.json in the buyer home is damaged or cannot be opened. Make sure it belongs to you and only you can open it (`chmod 600`). Do not delete the buyer home: it holds your wallet key.';
const MISSING_ROLE =
  'The buyer settings are here but role.json is missing. Restore it with `gyblos setup --role buyer --mint <asset>`, where <asset> is the `asset` value in the buyer config.toml. It keeps your wallet key.';
const LOCKED =
  'The lock file `buyer-runtime.lock` in the `payments` folder of the buyer home could not be taken. Another buyer may be using this home, perhaps on another computer, or an earlier one ended without cleaning up. Stop every buyer that uses this home and run this command again. If it still fails, ask in the Gyblos Telegram group (t.me/gyblos) before deleting anything.';

async function paidBuyer(host: CliE2eHost) {
  const seller = await host.seller();
  const buyer = await host.buyer([seller]);
  await buyer.start();
  assert.equal(
    (await buyer.ask('synthetic question before the damage')).execution,
    'paid',
  );
  assert.equal((await buyer.current().stop()).code, 0);
  const refused = async (args: readonly string[], message: string) => {
    const result = await buyer.run(args, ['y']);
    assert.deepEqual(
      [args, result.code, result.stderr.trimEnd().split('\n').at(-1)],
      [args, 1, message],
    );
  };
  return { seller, buyer, refused };
}

void test(
  'a home that lost its settings keeps its wallet and channel, and buyer init brings it back',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const { seller, buyer, refused } = await paidBuyer(host);
      const channels = await buyer.run(['buyer', 'channels']);
      assert.ok(channels.stdout.includes(seller.role.nodeId.slice(0, 8)));
      await rm(buyer.configPath);
      for (const args of [
        ['buyer', 'balance'],
        ['buyer', 'sellers'],
        ['buyer', 'max', '0.1'],
        ['buyer', 'code', 'off'],
      ])
        await refused(args, NO_SETTINGS);
      assert.equal(
        (await buyer.run(['buyer', 'channels'])).stdout,
        channels.stdout,
      );
      const init = await buyer.run(['buyer', 'init', '--json']);
      assert.equal(init.code, 0, init.stdout + init.stderr);
      const balance = await buyer.run(['buyer', 'balance']);
      assert.ok(balance.stdout.includes(`Wallet: ${buyer.role.buyer}\n`));
      assert.equal(
        (await buyer.run(['buyer', 'channels'])).stdout,
        channels.stdout,
      );
    } finally {
      await host.close();
    }
  },
);

void test(
  'a damaged role file and a lock that cannot be taken each get their own answer',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const { buyer, refused } = await paidBuyer(host);
      const { runtimeLock } = batchPoolPathsIn(buyer.env);
      const lock = (path: string, text: string) =>
        writeFile(path, text, { mode: 0o600 });
      for (const [path, text] of [
        [runtimeLock, JSON.stringify({ pid: 1, host: 'renamed.invalid' })],
        [runtimeLock, '{partial'],
        [`${runtimeLock}.takeover`, '{partial'],
      ] as const) {
        await lock(path, text);
        if (path !== runtimeLock)
          await lock(
            runtimeLock,
            JSON.stringify({ pid: 1, host: 'renamed.invalid' }),
          );
        for (const args of [
          ['buyer', 'withdraw', '--yes'],
          ['buyer', 'chat'],
        ])
          await refused(args, LOCKED);
        const json = JSON.parse(
          (await buyer.run(['buyer', 'chat', '--json'])).stdout,
        ) as { code: string; message: string };
        assert.deepEqual(
          [json.code, json.message],
          ['CLI_ALREADY_RUNNING', LOCKED],
        );
        assert.equal(await readFile(path, 'utf8'), text);
        await rm(path);
        await rm(runtimeLock, { force: true });
      }

      await leaveOldLock(runtimeLock);
      const withdraw = await buyer.run(['buyer', 'withdraw', '--yes']);
      assert.ok(!withdraw.stderr.includes('lock file'), withdraw.stderr);

      const role = rolePathIn(
        buyer.env,
        P2P_ROLES.BUYER,
        ROLE_FILES.roleConfig,
      );
      await writeFile(role, '{damaged');
      for (const args of [
        ['buyer', 'whoami'],
        ['buyer', 'logout'],
      ])
        await refused(args, DAMAGED_ROLE);
      const doctor = await buyer.run(['buyer', 'doctor']);
      assert.equal(doctor.code, 1);
      assert.ok(doctor.stdout.includes(`FAIL  home       ${DAMAGED_ROLE}`));
    } finally {
      await host.close();
    }
  },
);

void test(
  'a home with settings but no role file names the command that restores it, and the wallet stays',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const { buyer, refused } = await paidBuyer(host);
      const role = rolePathIn(
        buyer.env,
        P2P_ROLES.BUYER,
        ROLE_FILES.roleConfig,
      );
      const saved = JSON.parse(await readFile(role, 'utf8')) as {
        buyer: string;
        nodeId: string;
        mint: string;
      };
      await rm(role);
      await refused(['buyer', 'whoami'], MISSING_ROLE);
      await refused(['buyer', 'logout'], MISSING_ROLE);
      const doctor = await buyer.run(['buyer', 'doctor']);
      assert.ok(doctor.stdout.includes(`FAIL  home       ${MISSING_ROLE}`));

      const asset = /^asset = "([^"]+)"$/m.exec(
        await readFile(buyer.configPath, 'utf8'),
      )![1]!;
      assert.equal(asset, saved.mint);
      const setup = await buyer.run([
        'setup',
        '--role',
        'buyer',
        '--mint',
        asset,
      ]);
      assert.equal(setup.code, 0, setup.stderr);
      const restored = JSON.parse(await readFile(role, 'utf8')) as typeof saved;
      assert.deepEqual(
        [restored.buyer, restored.nodeId, restored.mint],
        [saved.buyer, saved.nodeId, saved.mint],
      );
      assert.equal((await buyer.run(['buyer', 'whoami'])).code, 0);
    } finally {
      await host.close();
    }
  },
);
