import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { FILE_MODES, ROLE_FILES, rolePathIn } from '@gyblos/config';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import {
  createDiagnosticLog,
  createDiagnostics,
} from '@gyblos/runtime/diagnostics';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eOneLine, cliE2eRefused } from '../support/cli-e2e-document';
import { cliE2eHost } from '../support/cli-e2e-host';
import { cliE2eRun, cliE2eStart } from '../support/cli-e2e-process';
import { cliE2eSellerAccount } from '../support/cli-e2e-seller-account';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { contractCompletion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const CASE = { timeout: CLI_E2E.caseMs };
const NATIVE_CASE = { ...CASE, skip: NATIVE_CAPABILITY.transportSkip };
const RECORD =
  /^\S+Z error seller-channel\/execute \S+ ENGINE_UNAVAILABLE failure cause=\S+ durationMs=\d+ correlation=\S+ version=\S+$/;
const lines = (text: string) => text.split('\n').filter((line) => line !== '');

void test(
  'gyblos logs shows the engine failure of a paid answer, filters it, follows new ones and stops with Ctrl+C',
  NATIVE_CASE,
  async () => {
    const host = await cliE2eHost();
    let broken = false;
    let following: ReturnType<typeof cliE2eStart> | undefined;
    try {
      const seller = await host.seller(
        undefined,
        undefined,
        undefined,
        (response) =>
          contractCompletion(broken ? 'status-500' : 'ok')(response),
      );
      const buyer = await host.buyer([seller]);
      await buyer.start();
      const call = { cwd: seller.home.root, env: seller.env };
      const before = await cliE2eRun(['logs'], call);
      assert.deepEqual(
        [before.code, before.stdout, before.stderr],
        [0, '', ''],
      );
      following = cliE2eStart(['logs', '--follow', '--json'], call);
      broken = true;
      assert.ok(
        (await buyer.ask('synthetic question to a broken engine')).error,
      );
      const shown = await cliE2eRun(['logs', '--level', 'error'], call);
      assert.equal(shown.code, 0, shown.stderr);
      assert.ok(
        lines(shown.stdout).some((line) => RECORD.test(line)),
        shown.stdout,
      );
      assert.ok(!shown.stdout.includes('synthetic question'));
      const documents = lines(
        (await cliE2eRun(['logs', '--role', 'seller', '--json'], call)).stdout,
      ).map((line): unknown => JSON.parse(line));
      assert.ok(documents.length > 0);
      for (const document of documents)
        assert.ok(
          document !== null &&
            typeof document === 'object' &&
            'ok' in document &&
            document.ok === true,
        );
      const one = await cliE2eRun(['logs', '--limit', '1'], call);
      assert.equal(lines(one.stdout).length, 1);
      const none = await cliE2eRun(['logs', '--component', 'nothing'], call);
      assert.deepEqual([none.code, none.stdout], [0, '']);
      const follower = following;
      await cliE2eUntil(
        () =>
          Promise.resolve(
            follower.stdout().includes('ENGINE_UNAVAILABLE') || undefined,
          ),
        () => follower.finished()?.stderr,
        'followed record',
      );
      const stopped = await follower.stop();
      assert.deepEqual([stopped.code, stopped.stderr], [0, '']);
    } finally {
      await following?.stop();
      await host.close();
    }
  },
);

void test(
  'gyblos logs keeps only the records of the role, level, component, operation and correlation asked for',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      for (const [role, level, operation] of [
        [P2P_ROLES.SELLER, DIAGNOSTIC_LEVELS.WARN, 'first'],
        [P2P_ROLES.SELLER, DIAGNOSTIC_LEVELS.ERROR, 'second'],
        [P2P_ROLES.BUYER, DIAGNOSTIC_LEVELS.ERROR, 'third'],
      ] as const) {
        const log = createDiagnosticLog(
          rolePathIn(seller.home.environment, role, ROLE_FILES.diagnostics),
        );
        createDiagnostics({
          component: `part-${operation}`,
          operation,
          phases: ['execute'],
          codes: ['FAILED'],
          sink: log.write,
        })
          .start()
          .report({ phase: 'execute', code: 'FAILED', level });
        await log.close();
      }
      const kept = async (...args: string[]) => {
        const shown = await seller.run(['logs', ...args]);
        assert.equal(shown.code, 0, shown.stderr);
        return lines(shown.stdout).map((line) => line.split(' ')[2]);
      };
      const [first, second, third] = ['first', 'second', 'third'].map(
        (name) => `part-${name}/${name}`,
      );
      assert.deepEqual(await kept(), [first, second]);
      assert.deepEqual(await kept('--role', 'buyer'), [third]);
      assert.deepEqual(await kept('--level', 'warn'), [first, second]);
      assert.deepEqual(await kept('--level', 'error'), [second]);
      assert.deepEqual(await kept('--component', 'part-first'), [first]);
      assert.deepEqual(await kept('--operation', 'second'), [second]);
      assert.deepEqual(await kept('--limit', '1'), [second]);
      const correlation = /correlation=(\S+)/.exec(
        (await seller.run(['logs'])).stdout,
      )?.[1];
      assert.ok(correlation);
      assert.deepEqual(await kept('--correlation-id', correlation), [first]);
    } finally {
      await seller.close();
    }
  },
);

void test(
  'gyblos logs refuses filters it does not know and says when the log cannot be read',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      for (const args of [
        ['--level', 'loud'],
        ['--level'],
        ['--limit', '0'],
        ['--limit', '1001'],
        ['--limit', 'all'],
        ['--role', 'nobody'],
        ['--since', 'today'],
        ['extra'],
      ]) {
        const refused = await seller.run(['logs', ...args]);
        assert.equal(refused.stdout, '', args.join(' '));
        cliE2eOneLine(refused, /^Usage: gyblos logs \[--role /);
        cliE2eRefused(await seller.run(['logs', ...args, '--json']), {
          code: 'CLI_USAGE',
          detail: 'LOGS_USAGE',
        });
      }
      const directory = rolePathIn(
        seller.home.environment,
        P2P_ROLES.SELLER,
        ROLE_FILES.diagnostics,
      );
      await writeFile(directory, '', { mode: FILE_MODES.privateFile });
      cliE2eOneLine(await seller.run(['logs']), 'DIAGNOSTICS_UNAVAILABLE');
      cliE2eRefused(await seller.run(['logs', '--json']), {
        code: 'CLI_PRIVATE_FILE_UNREADABLE',
        detail: 'DIAGNOSTICS_UNAVAILABLE',
      });
    } finally {
      await seller.close();
    }
  },
);
