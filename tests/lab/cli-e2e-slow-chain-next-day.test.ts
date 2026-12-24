import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eListed } from '../support/cli-e2e-listed';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { CLI_E2E_SLOW, cliE2eSlowHost } from '../support/cli-e2e-slow';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DAY_MS = 86_400_000;
const AWAY = { STOPPED: 'stopped', ASLEEP: 'asleep' } as const;

for (const away of Object.values(AWAY))
  void test(
    `the first paid question of a buyer that was ${away} for a day is answered on a new channel`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: 2 * CLI_E2E.caseMs },
    async () => {
      const { host, buyer, paid, funded, deposits } = await cliE2eSlowHost();
      const [seller] = paid;
      try {
        await buyer.start(['--seller', seller!.role.nodeId]);
        const first = await buyer.ask('synthetic question on the first day');
        assert.equal(first.execution, 'paid', JSON.stringify(first));
        const process = buyer.current();
        if (away === AWAY.STOPPED) assert.equal((await process.stop()).code, 0);
        else process.child.kill('SIGSTOP');

        await host.advance(DAY_MS);
        await cliE2eUntil(
          async () => deposits() === 2 || undefined,
          () => seller!.current().finished()?.stderr,
          'the seller settled the expired channel',
        );
        await cliE2eListed(host, seller!);
        if (away === AWAY.STOPPED) {
          await delay(CLI_E2E_SLOW.finalMs);
          await buyer.start(['--seller', seller!.role.nodeId]);
        } else process.child.kill('SIGCONT');

        const next = await buyer.ask('synthetic question on the next day');
        assert.equal(next.execution, 'paid', JSON.stringify(next));
        assert.equal(deposits(), 3);
        const { charge, deposit } = CLI_E2E_SLOW;
        assert.equal(next.payment?.depositAtomic, String(deposit));
        assert.equal(next.payment?.cumulativeAtomic, String(charge));
        assertCliE2eMoney(await cliE2eMoney(host, buyer), {
          funded,
          charged: charge,
          settled: charge,
        });
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );
