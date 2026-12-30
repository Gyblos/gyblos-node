import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { P2P_ROLES } from '@gyblos/protocol/constants';

import { fastChain } from '../support/cli-e2e-chain-pace';
import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { sellerChoice } from '../support/cli-e2e-cut-answer';
import { cliE2eHost } from '../support/cli-e2e-host';
import { killAfterLink } from '../support/cli-e2e-kill-write';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const options = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};
const QUESTION = 'synthetic question';

async function cutHost() {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-cli-e2e-link-'));
  const plan = join(directory, 'write');
  const host = await cliE2eHost({ [CLI_E2E_ENV.killWrite]: plan });
  fastChain(host.chain);
  return {
    host,
    plan,
    async close() {
      await host.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

void test(
  'a buyer that dies as it creates the journal of a channel pays every seller after a restart',
  options,
  async () => {
    const { host, plan, close } = await cutHost();
    try {
      const open = await host.seller();
      const cut = await host.seller();
      const other = await host.seller();
      const buyer = await host.buyer([open, cut, other]);
      const base = host.chain.sent().length;
      await buyer.start();
      const first = await buyer.ask(QUESTION, sellerChoice(open));
      assert.equal(first.execution, 'paid', JSON.stringify(first));
      killAfterLink(plan);
      await assert.rejects(buyer.ask(QUESTION, sellerChoice(cut)));
      const { signal } = await buyer.current().exited;
      assert.equal(signal, 'SIGKILL');
      assert.equal(host.chain.sent().length - base, 1);
      await buyer.start();
      for (const seller of [other, open, cut]) {
        const reply = await buyer.ask(QUESTION, sellerChoice(seller));
        assert.equal(reply.execution, 'paid', JSON.stringify(reply));
      }
      assert.equal(host.chain.sent().length - base, 3);
    } finally {
      await close();
    }
  },
);

void test(
  'a seller that dies as it creates the journal of a buyer starts again and serves its buyers',
  options,
  async () => {
    const { host, plan, close } = await cutHost();
    try {
      const seller = await host.seller();
      const known = await host.buyer([seller]);
      const cut = await host.buyer([seller]);
      const funded = await cut.balance();
      await known.start();
      const first = await known.ask(QUESTION);
      assert.equal(first.execution, 'paid', JSON.stringify(first));
      await known.current().stop();
      await cut.start();
      killAfterLink(plan, P2P_ROLES.SELLER);
      const asked = cut.ask(QUESTION).catch(() => undefined);
      const { signal } = await seller.current().exited;
      assert.equal(signal, 'SIGKILL');
      assert.equal(await cut.balance(), funded);
      await seller.start();
      await known.start();
      const again = await known.ask(QUESTION);
      assert.equal(again.execution, 'paid', JSON.stringify(again));
      await asked;
    } finally {
      await close();
    }
  },
);
