import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { CLI_E2E_OFFERS, cliE2eHost } from '../support/cli-e2e-host';
import { cliE2eStart } from '../support/cli-e2e-process';
import { CONTRACT_TEXT } from '../support/engine-contract';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const ANSWER = CONTRACT_TEXT.join('');

void test(
  'questions piped into buyer chat are answered, in text and as one JSON document each',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.FREE);
      const buyer = await host.buyer([seller]);
      const piped = async (args: readonly string[], text: string) => {
        const started = cliE2eStart(['buyer', 'chat', ...args], {
          cwd: buyer.home.root,
          env: { ...buyer.env, [CLI_E2E_ENV.terminal]: '0' },
        });
        started.child.stdin.end(text);
        return started.exited;
      };

      const one = await piped([], 'piped question');
      assert.equal(one.code, 0, one.stderr);
      assert.equal(one.stdout.split(ANSWER).length - 1, 1, one.stdout);
      assert.equal(seller.generations(), 1);

      const two = await piped(['--json'], 'first question\nsecond question\n');
      assert.equal(two.code, 0, two.stderr);
      const documents = two.stdout
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { ok: boolean });
      assert.deepEqual(
        documents.map((document) => document.ok),
        [true, true],
      );
      assert.equal(seller.generations(), 3);

      const none = await piped(['--json'], '');
      assert.deepEqual([none.code, none.stdout], [0, '']);
      assert.equal(seller.generations(), 3);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a reader that closes the pipe early ends a buyer command without a crash report',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.FREE);
      const buyer = await host.buyer([seller]);
      for (const args of [
        ['buyer', '--help'],
        ['buyer', 'channels'],
        ['buyer', 'balance', '--json'],
        ['buyer', 'doctor'],
        ['buyer', 'sellers'],
      ]) {
        const started = cliE2eStart(args, {
          cwd: buyer.home.root,
          env: buyer.env,
          answers: [],
        });
        started.child.stdout.destroy();
        const ended = await started.exited;
        assert.deepEqual(
          [args.join(' '), ended.code, ended.stderr],
          [args.join(' '), 0, ''],
        );
      }
    } finally {
      await host.close();
    }
  },
);

void test(
  'piped questions stop being sent once nobody reads the answers',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.FREE);
      const buyer = await host.buyer([seller]);
      const unread = async (args: readonly string[]) => {
        const started = cliE2eStart(['buyer', 'chat', ...args], {
          cwd: buyer.home.root,
          env: { ...buyer.env, [CLI_E2E_ENV.terminal]: '0' },
        });
        started.child.stdout.destroy();
        started.child.stdin.end('synthetic question\n'.repeat(6));
        const before = seller.generations();
        const ended = await started.exited;
        return [ended.code, seller.generations() - before];
      };
      assert.deepEqual(await unread([]), [0, 0]);
      assert.deepEqual(await unread(['--json']), [0, 1]);
    } finally {
      await host.close();
    }
  },
);
