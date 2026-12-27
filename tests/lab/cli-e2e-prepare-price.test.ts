import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHAT_ROOMY_CEILINGS, repriceSeller } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from '../support/cli-e2e-listed';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

const RAISED = { input: '104', output: '208' };

async function preparation(buyer: Buyer, args: string[]) {
  const running = await buyer.start([...args, '--prepare']);
  return cliE2eUntil(
    async () =>
      running.stderr().match(/^Channel not prepared: .*$/m)?.[0] ??
      (await buyer.pool()).find(
        (row) => row.stored?.snapshot.state === 'open' && !row.requestId,
      )?.stored?.snapshot.state,
    () => running.finished()?.stderr,
    'the channel prepared or refused',
  );
}

for (const configured of [true, false])
  void test(
    `start --prepare deposits nothing after a price rise the buyer has not accepted, for a seller ${configured ? 'in the settings' : 'found only in the index'}`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async () => {
      const host = await cliE2eHost();
      try {
        const seller = await host.seller(
          CLI_E2E_OFFERS.PAID,
          CLI_E2E_PRICES.HIGH,
        );
        await cliE2eListed(host, seller);
        const buyer = await host.buyer([seller], (config) => {
          if (!configured) cliE2eAnySeller(host)(config);
          config.request.priceCeilings = CHAT_ROOMY_CEILINGS;
        });
        const chosen = ['--seller', seller.role.nodeId];
        const answer = async (content: string) => {
          const reply = await buyer.ask(content);
          return [reply.execution, reply.error];
        };
        await buyer.start(chosen);
        assert.deepEqual(await answer('at the first price'), [
          'paid',
          undefined,
        ]);
        assert.equal((await buyer.current().stop()).code, 0);
        const close = ['buyer', 'channels', 'close', seller.role.nodeId];
        const closed = await buyer.run([...close, '--yes']);
        assert.equal(closed.code, 0, closed.stdout + closed.stderr);

        await repriceSeller(host, seller, RAISED);
        const sent = host.chain.sent().length;
        const funded = await buyer.balance();
        const refused = await preparation(buyer, chosen);
        assert.deepEqual(await answer('at the raised price'), [
          undefined,
          'PAYMENT_SESSION_PRICE_CHANGED',
        ]);
        assert.equal((await buyer.current().stop()).code, 0);
        assert.match(
          refused ?? '',
          /^Channel not prepared: PAYMENT_SESSION_PRICE_CHANGED\. /,
        );
        assert.equal(host.chain.sent().length, sent);
        assert.equal(await buyer.balance(), funded);

        const accepted = await preparation(buyer, [
          ...chosen,
          '--accept-price-change',
        ]);
        assert.equal(accepted, 'open');
        assert.deepEqual(await answer('at the accepted price'), [
          'paid',
          undefined,
        ]);
        assert.equal((await buyer.current().stop()).code, 0);
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );
