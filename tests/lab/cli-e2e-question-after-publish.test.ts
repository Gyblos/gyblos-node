import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import {
  cliE2eAnySeller,
  cliE2eIsListed,
  cliE2eListed,
} from '../support/cli-e2e-listed';
import { CLI_E2E_OFFERS, CLI_E2E_PRICES } from '../support/cli-e2e-setup';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { contractCompletion, type Completion } from '../support/fake-openai';

const EXTRA_MS = 3000;
const PUBLICATION_MS = 150;

void test(
  'a seller from the public list that published while it was answering takes the next question at once',
  { timeout: CLI_E2E.hostMs },
  async (t) => {
    let held: Promise<unknown> = Promise.resolve();
    const completion: Completion = (response) =>
      void held.then(() => contractCompletion('ok')(response));
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        completion,
      );
      const buyer = await host.buyer([seller], cliE2eAnySeller(host));
      await cliE2eListed(host, seller);
      await buyer.start();
      const ask = async (question: string) => {
        const started = performance.now();
        const reply = await buyer.ask(question);
        assert.equal(reply.execution, 'paid', JSON.stringify(reply.error));
        return performance.now() - started;
      };
      await ask('open');
      const plain = await ask('before');
      let answer = () => {};
      held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      const during = ask('during');
      await cliE2eUntil(
        async () => seller.generations() === 3 || undefined,
        () => seller.current().finished()?.stderr,
        'the seller to be answering',
      );
      assert.equal(await cliE2eIsListed(host, seller), true);
      answer();
      await during;
      const answeredAt = performance.now();
      await cliE2eListed(host, seller);
      await ask('after');
      const next = performance.now() - answeredAt;
      t.diagnostic(
        `before ${Math.round(plain)} ms, after ${Math.round(next)} ms`,
      );
      assert.ok(next - plain < EXTRA_MS, `${next} after ${plain}`);
    } finally {
      await host.close();
    }
  },
);

void test(
  'the next question waits for the only seller of the public list when the answer ends before it is listed again',
  { timeout: CLI_E2E.hostMs },
  async () => {
    let held: Promise<unknown> = Promise.resolve();
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        (response) => void held.then(() => contractCompletion('ok')(response)),
      );
      const buyer = await host.buyer([seller], cliE2eAnySeller(host));
      await cliE2eListed(host, seller);
      await buyer.start();
      let answer = () => {};
      held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      const during = buyer.ask('during');
      await cliE2eUntil(
        async () => seller.generations() > 0 || undefined,
        () => seller.current().finished()?.stderr,
        'the seller to be answering',
      );
      host.index.hide(seller.role.nodeId, PUBLICATION_MS);
      answer();
      assert.equal((await during).execution, 'paid');
      const next = await buyer.ask('at once');
      assert.equal(next.execution, 'paid', JSON.stringify(next.error));
    } finally {
      await host.close();
    }
  },
);
