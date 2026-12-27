import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import {
  LOW_CHANNEL_DEPOSIT,
  LOW_CHANNEL_FUNDED,
  lowChannel,
} from '../support/cli-e2e-low-channel';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'gyblos buyer: a recharge seen final counts as deposit when its seller is gone',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const { buyer, seller, sends } = await lowChannel(host, async () => {});
      await cliE2eUntil(
        async () => (sends() === 2 ? true : undefined),
        () => undefined,
        'the recharge is sent',
      );
      await seller.current().stop('SIGKILL');
      const seen = await cliE2eUntil(
        async () => {
          const money = await cliE2eMoney(host, buyer);
          return money.rows[0]?.depositAtomic === String(LOW_CHANNEL_DEPOSIT)
            ? undefined
            : money;
        },
        () => undefined,
        'the recharge counts as deposit',
      );
      const { depositAtomic } = seen.rows[0]!;
      const check = async (state: string) => {
        const money = await cliE2eMoney(host, buyer);
        const [row] = money.rows;
        assertCliE2eMoney(money, {
          funded: LOW_CHANNEL_FUNDED,
          charged: seen.used,
        });
        assert.deepEqual(
          [row?.state, row?.depositAtomic, row?.returnsAtomic],
          [state, depositAtomic, String(BigInt(depositAtomic) - seen.used)],
        );
      };
      await check('open');
      await buyer.current().stop('SIGTERM');
      await check('open');
      await buyer.start();
      await check('open');
      await buyer.current().stop('SIGTERM');
      host.chain.landAfter(0);
      host.chain.finalAfter(0);
      const { nodeId } = seller.role;
      await buyer.run(['buyer', 'channels', 'close', nodeId, '--yes']);
      await check('returning');
    } finally {
      await host.close();
    }
  },
);
