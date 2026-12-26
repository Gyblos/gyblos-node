import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';

import { fastChain } from '../support/cli-e2e-chain-pace';
import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import { killAtWrite } from '../support/cli-e2e-kill-write';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { CLI_E2E_SLOW, cliE2eSlow } from '../support/cli-e2e-slow';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const LEGACY = process.env[CLI_E2E_ENV.legacyRoot];
const options = {
  skip:
    NATIVE_CAPABILITY.transportSkip ||
    (LEGACY ? false : `${CLI_E2E_ENV.legacyRoot} names no single-slot buyer`),
  timeout: CLI_E2E.caseMs,
};
const ANSWERED_MS = 60_000;
const RETRY_MS = 1_000;
const { charge } = CLI_E2E_SLOW;

const CUTS = {
  'its list names the new channel': [
    1,
    { turned: false, ready: false, signed: false },
  ],
  'the new channel has its journal': [
    2,
    { turned: true, ready: false, signed: false },
  ],
  'the deposit was signed': [6, { turned: true, ready: true, signed: true }],
} as const;

for (const [moment, [write, left]] of Object.entries(CUTS))
  void test(
    `a buyer that dies after ${moment} answers again with the seller of its closed single-slot channel`,
    options,
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'gyblos-cli-e2e-slot-'));
      const plan = join(directory, 'write');
      const host = await cliE2eHost({ [CLI_E2E_ENV.killWrite]: plan }, LEGACY);
      fastChain(host.chain);
      try {
        const seller = await host.seller();
        const buyer = await host.buyer([seller]);
        const funded = await buyer.balance();
        const chat = await buyer.run(
          ['buyer', 'chat'],
          ['synthetic earlier question', '/settle', '/exit'],
          LEGACY,
        );
        assert.equal(chat.code, 0, chat.stderr);
        const { legacy, state } = batchPoolPathsIn(buyer.home.environment);
        const read = async (path: string) =>
          JSON.parse(await readFile(path, 'utf8'));
        const journal = () => read(legacy.state);
        const old = await journal();
        assert.equal(old.state, 'closed');
        cliE2eSlow(host);
        await buyer.start();
        killAtWrite(plan, write);
        await assert.rejects(buyer.ask('synthetic question'));
        const { signal } = await buyer.current().exited;
        assert.equal(signal, 'SIGKILL');
        const cut = await journal();
        const [listed] = (await read(state)).entries;
        assert.deepEqual(
          {
            turned: cut.history !== undefined,
            ready: listed.ready,
            signed: Object.keys(cut.pending).length > 0,
          },
          left,
        );
        await buyer.start();
        const deadline = Date.now() + ANSWERED_MS;
        let reply = await buyer.ask('synthetic question');
        while (reply.execution !== 'paid' && Date.now() < deadline) {
          assert.equal(reply.neverSent, true, JSON.stringify(reply));
          await delay(RETRY_MS);
          reply = await buyer.ask('synthetic question');
        }
        assert.equal(reply.execution, 'paid', JSON.stringify(reply));
        const { history } = await journal();
        assert.equal(history.length, 1);
        assert.equal(history[0].channelId, old.channelId);
        assert.deepEqual(history[0].requests, old.requests);
        const [row, ...others] = await buyer.pool();
        assert.equal(others.length, 0);
        assert.equal(row?.legacy, true);
        assert.equal(row.priorSpentAtomic, String(charge));
        assertCliE2eMoney(await cliE2eMoney(host, buyer), {
          funded,
          charged: charge,
          settled: charge,
        });
        assert.deepEqual(host.chain.errors(), []);
      } finally {
        await host.close();
        await rm(directory, { recursive: true });
      }
    },
  );
