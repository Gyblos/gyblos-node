import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access } from 'node:fs/promises';
import { test } from 'node:test';

import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { sellerRow } from '../support/cli-e2e-cut-answer';
import { cliE2eHost } from '../support/cli-e2e-host';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { READY_MS, slowChain } from '../support/cli-e2e-slow-opening';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

for (const moment of ['at once', 'while its deposit is on its way'])
  void test(
    `a question asked ${moment} after "gyblos buyer start --prepare" is answered on the prepared channel`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async () => {
      const { host, first, buyer, deposits } = await slowChain(true);
      try {
        if (moment !== 'at once')
          await cliE2eUntil(
            async () =>
              (await sellerRow(buyer, first))?.stored?.openingPending ||
              undefined,
            () => buyer.current().finished()?.stderr,
            'the deposit on its way',
            READY_MS,
          );
        assert.equal(deposits(), 0);
        for (const question of ['first question', 'second question']) {
          const reply = await buyer.ask(question);
          assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
          assert.equal(deposits(), 1);
        }
        const [channel, ...others] = await buyer.pool();
        assert.deepEqual(others, []);
        assert.equal(channel?.stored?.snapshot.state, SESSION_STATES.OPEN);
        assert.equal(channel.stored.openingPending, undefined);
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );

void test(
  'a failed seller setup releases the host even when no buyer was created',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    let clock = '';
    await t.test('seller setup fails before starting the process', async () => {
      const host = await cliE2eHost();
      t.after(host.close);
      clock = host.child[CLI_E2E_ENV.clock];
      const failure = new Error('synthetic seller setup failure');
      await assert.rejects(
        host.seller(undefined, undefined, undefined, undefined, {
          prepare: async () => {
            throw failure;
          },
        }),
        failure,
      );
    });
    assert.ok(clock);
    await assert.rejects(access(clock), { code: 'ENOENT' });
  },
);

void test(
  'using a host in a standalone command leaves stdout to the command',
  { skip: NATIVE_CAPABILITY.transportSkip },
  () => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const command = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '--eval',
        "import { cliE2eHost } from './tests/support/cli-e2e-host.ts'; await (await cliE2eHost()).close()",
      ],
      { env, encoding: 'utf8', timeout: CLI_E2E.stepMs },
    );
    assert.ifError(command.error);
    assert.equal(command.status, 0, command.stderr);
    assert.equal(command.stdout, '');
  },
);
