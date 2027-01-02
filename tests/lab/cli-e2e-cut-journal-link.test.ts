import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { MODEL_IDS, P2P_ROLES } from '@gyblos/protocol/constants';
import { settlementShares } from '@gyblos/protocol/payment-binding';

import { cliE2eQuestions } from '../support/cli-e2e-ask';
import { fastChain } from '../support/cli-e2e-chain-pace';
import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { sellerChoice } from '../support/cli-e2e-cut-answer';
import { cliE2eHost, type CliE2eHost } from '../support/cli-e2e-host';
import { killAfterLink } from '../support/cli-e2e-kill-write';
import { cliE2eSellerSummary } from '../support/cli-e2e-seller-channel';
import { cliE2eTokenizer } from '../support/cli-e2e-tokenizer';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const options = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};
const QUESTION = 'synthetic question';
const CHARGE = '8';

async function cutHost(extra: Readonly<Record<string, string>> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-cli-e2e-link-'));
  const plan = join(directory, 'write');
  const cleanup = () => rm(directory, { recursive: true, force: true });
  const host = await cliE2eHost({
    ...extra,
    [CLI_E2E_ENV.killWrite]: plan,
  }).catch(async (error: unknown) => {
    await cleanup();
    throw error;
  });
  fastChain(host.chain);
  return {
    host,
    plan,
    async close() {
      try {
        await host.close();
      } finally {
        await cleanup();
      }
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

async function cutSeller(host: CliE2eHost, plan: string) {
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
  await cut.current().stop();
  await asked;
  return { seller, known, cut };
}

void test(
  'a seller that dies as it creates the journal of a buyer starts again and serves its buyers',
  options,
  async () => {
    const { host, plan, close } = await cutHost();
    try {
      const { seller, known, cut } = await cutSeller(host, plan);
      await seller.start();
      for (const buyer of [known, cut]) {
        await buyer.start();
        const reply = await buyer.ask(QUESTION);
        assert.equal(reply.execution, 'paid', JSON.stringify(reply));
      }
    } finally {
      await close();
    }
  },
);

void test(
  'a seller that dies as it creates the journal of a buyer still collects what an earlier buyer owes',
  options,
  async () => {
    const { host, plan, close } = await cutHost();
    try {
      const { seller, known } = await cutSeller(host, plan);
      const [channel] = await known.pool();
      const { protocolFeeBps } = channel!.terms;
      const { sellerAtomic } = settlementShares(CHARGE, protocolFeeBps);
      const collected = () => host.chain.balance(seller.role.payTo!);
      assert.equal(await collected(), 0n);
      await seller.start();
      await host.advance(BATCH_SESSION_DEFAULTS.maxLifetimeMs);
      await cliE2eUntil(
        async () => (await collected()) > 0n || undefined,
        () => seller.current().finished()?.stderr,
        'the seller to collect',
      );
      assert.equal(await collected(), BigInt(sellerAtomic));
    } finally {
      await close();
    }
  },
);

void test(
  'R01 CLI restores the four-slot offer after consecutive buyer and seller publication cuts',
  options,
  async (t) => {
    const counter = await cliE2eTokenizer();
    t.after(() => counter.close());
    const model = MODEL_IDS.QWEN3_0_6B;
    const { host, plan, close } = await cutHost(counter.env);
    try {
      const seller = await host.seller(
        undefined,
        undefined,
        undefined,
        undefined,
        { model, beforeStart: ['tokenizer'], slots: 4, sessionWindow: 4 },
      );
      const buyer = await host.buyer([seller], (config) => {
        config.request.selection.modelId = model;
      });
      assert.equal((await buyer.run(['tokenizer'])).code, 0);
      const client = cliE2eQuestions(buyer, CLI_E2E.stepMs, model);
      const base = host.chain.sent().length;
      const balance = await buyer.balance();
      await buyer.start();
      killAfterLink(plan);
      await assert.rejects(client.ask(QUESTION));
      assert.equal((await buyer.current().exited).signal, 'SIGKILL');
      assert.equal(await buyer.balance(), balance);
      await buyer.start();
      killAfterLink(plan, P2P_ROLES.SELLER);
      const asked = client.ask(QUESTION).catch(() => undefined);
      assert.equal((await seller.current().exited).signal, 'SIGKILL');
      await buyer.current().stop();
      await asked;
      assert.equal(await buyer.balance(), balance);
      assert.equal(host.chain.sent().length, base);
      await seller.start();
      await buyer.start();
      const reply = await client.ask(QUESTION);
      assert.equal(reply.execution, 'paid');
      const [row] = await buyer.pool();
      const remote = await cliE2eSellerSummary(seller.home.environment);
      assert.equal(row?.stored?.blockWindow, 4);
      assert.equal(remote.blockWindow, 4);
      assert.equal(row.stored.snapshot.channelId, remote.snapshot.channelId);
      assert.equal(
        row.stored.snapshot.cumulativeAtomic,
        remote.snapshot.cumulativeAtomic,
      );
      assert.ok(BigInt(remote.snapshot.cumulativeAtomic) > 0n);
      assert.equal(host.chain.sent().length, base + 1);
    } finally {
      await close();
    }
  },
);
