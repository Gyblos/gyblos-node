import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BUYER_CHANNEL_OBSERVATION } from '@gyblos/buyer/constants';

import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { contractCompletion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const SCALE = 10;
const scaled = (ms: number) => ms / SCALE;
const { backgroundMs, staleMs, refreshMs } = BUYER_CHANNEL_OBSERVATION;
const WINDOW = {
  backgroundMs: scaled(backgroundMs),
  staleMs: scaled(staleMs),
  refreshMs: scaled(refreshMs),
  idleMs: scaled(refreshMs * 6),
} as const;
const PAUSE_MS = WINDOW.staleMs * 3;
const SLOT_MS = 400;
const TIMED = 'timed ';
const FULL_CHECK_READ = 'getEpochInfo';

void test(
  'the question after an opening and the question after a long pause wait for no chain read, and the ones after the idle stop or on a node that stopped run the full check',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs * 2 },
  async (t) => {
    const host = await cliE2eHost({
      [CLI_E2E_ENV.channelWindow]: JSON.stringify(WINDOW),
    });
    try {
      const answer = contractCompletion('ok');
      const engine: { reads: () => Promise<number>; reached?: number } = {
        reads: async () => 0,
      };
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        CLI_E2E.sellerLamports,
        (response) => {
          void engine.reads().then((reads) => {
            engine.reached = reads;
            answer(response);
          });
        },
      );
      const buyer = await host.buyer([seller]);
      const lines = async () =>
        (await buyer.chainLog()).split('\n').filter((line) => line !== '');
      engine.reads = async () => (await lines()).length;
      const waitedFor = async (question: string) => {
        const from = await engine.reads();
        engine.reached = undefined;
        const reply = await buyer.ask(`window ${question}`);
        assert.equal(reply.execution, 'paid', JSON.stringify(reply));
        assert.ok(engine.reached !== undefined, question);
        const before = (await lines()).slice(from, engine.reached);
        t.diagnostic(JSON.stringify({ question, before }));
        return before
          .filter((line) => line.startsWith(TIMED))
          .map((line) => line.slice(TIMED.length));
      };

      await buyer.start(['--seller', seller.role.nodeId]);
      assert.notDeepEqual(await waitedFor('opening'), []);
      const { vm } = host.chain;
      const opened = { slot: vm.slot(), at: Date.now() };
      vm.slot = () =>
        opened.slot + BigInt(Math.floor((Date.now() - opened.at) / SLOT_MS));
      const waited = {
        second: await waitedFor('second'),
        paused: await delay(PAUSE_MS).then(() => waitedFor('after a pause')),
      };
      assert.deepEqual(waited, { second: [], paused: [] });

      await delay(WINDOW.idleMs + WINDOW.staleMs);
      const stopped = await engine.reads();
      await delay(WINDOW.refreshMs * 2);
      assert.equal(await engine.reads(), stopped);
      assert.ok(
        (await waitedFor('after the idle stop')).includes(FULL_CHECK_READ),
      );

      const stalled = vm.slot();
      vm.slot = () => stalled;
      await delay(PAUSE_MS);
      assert.ok(
        (await waitedFor('after a pause on a node that stopped')).includes(
          FULL_CHECK_READ,
        ),
      );
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
