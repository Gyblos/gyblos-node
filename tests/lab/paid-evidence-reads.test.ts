import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BUYER_TRANSACTION_READ } from '@gyblos/payments-upto';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { contractCompletion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const HINTS = ['getLatestBlockhash', 'getSlot'] as const;
const EVIDENCE: readonly string[] = [
  BUYER_TRANSACTION_READ,
  'isBlockhashValid',
  ...HINTS,
];
const REFRESH_READ = 'getEpochInfo';
const NODE_PREFIX = 8;
const AFTER_ANSWER_MS = 1_500;

const methodsIn = (lines: readonly string[]) =>
  lines.flatMap((line) => line.slice(line.indexOf(' ') + 1).split(','));
const evidenceIn = (lines: readonly string[]) =>
  methodsIn(lines).filter((method) => EVIDENCE.includes(method));

void test(
  'a warm paid question on a fresh channel check makes no payment evidence read, and every other evidence read stays where the RPC proxy document lists it',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async (t) => {
    const host = await cliE2eHost();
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
      const ask = async (question: string) => {
        const from = await engine.reads();
        engine.reached = undefined;
        const reply = await buyer.ask(`evidence ${question}`);
        const reached = engine.reached;
        assert.equal(reply.execution, 'paid', JSON.stringify(reply));
        assert.ok(
          reached !== undefined,
          `${question} never reached the engine`,
        );
        await delay(AFTER_ANSWER_MS);
        const all = await lines();
        const before = all.slice(from, reached);
        const after = all.slice(reached);
        t.diagnostic(JSON.stringify({ question, before, after }));
        return { before, after };
      };
      const evidence = (asked: Awaited<ReturnType<typeof ask>>) => ({
        beforeText: evidenceIn(asked.before),
        after: evidenceIn(asked.after),
      });

      await buyer.start(['--seller', seller.role.nodeId]);
      assert.deepEqual(evidence(await ask('cold')), {
        beforeText: [...HINTS, BUYER_TRANSACTION_READ],
        after: [],
      });
      assert.deepEqual(evidence(await ask('first after the opening')), {
        beforeText: [BUYER_TRANSACTION_READ, BUYER_TRANSACTION_READ],
        after: [],
      });
      assert.deepEqual(evidence(await ask('warm')), {
        beforeText: [],
        after: [],
      });
      await delay(BATCH_SESSION_DEFAULTS.pollMs);
      const refreshed = await ask('warm with a background refresh');
      assert.deepEqual(evidence(refreshed), { beforeText: [], after: [] });
      assert.ok(
        methodsIn([...refreshed.before, ...refreshed.after]).includes(
          REFRESH_READ,
        ),
      );

      assert.equal((await buyer.current().stop()).code, 0);
      await buyer.start(['--seller', seller.role.nodeId]);
      assert.deepEqual(evidence(await ask('first after a restart')), {
        beforeText: [BUYER_TRANSACTION_READ],
        after: [],
      });

      assert.equal((await buyer.current().stop()).code, 0);
      const from = await engine.reads();
      const closed = await buyer.run([
        'buyer',
        'channels',
        'close',
        seller.role.nodeId.slice(0, NODE_PREFIX),
      ]);
      assert.equal(closed.code, 0, closed.stdout + closed.stderr);
      assert.deepEqual(evidenceIn((await lines()).slice(from)), [
        BUYER_TRANSACTION_READ,
        BUYER_TRANSACTION_READ,
        BUYER_TRANSACTION_READ,
      ]);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
