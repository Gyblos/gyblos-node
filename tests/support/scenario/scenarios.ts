import assert from 'node:assert/strict';

import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';

import { cliE2eSendGate } from '../cli-e2e-clock';
import { CLI_E2E } from '../cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  type CliE2eHost,
} from '../cli-e2e-host';
import { SCENARIO_CHAT_PROGRESS } from './constants';
import type { ScenarioBuyer, ScenarioRig, ScenarioSeller } from './rig';

const DEPOSIT = 1_000_000n;
const CHARGE = 8n;
const SMALL_DEPOSIT = 10_000n;
const SMALL_CHARGE = 728n;
const UNRESOLVED = {
  status: 503,
  error: 'PAID_BUYER_UNRESOLVED_PAYMENT',
  neverSent: true,
} as const;

type Adjust = Parameters<CliE2eHost['buyer']>[1];

function tuneExhaustedRequest(config: BuyerSelectionConfig) {
  config.request.maxAtomic = '9000';
  config.request.priceCeilings = {
    inputAtomicPerMtok: '200000000',
    outputAtomicPerMtok: '400000000',
  };
  tuneSmallSession(config);
}

function tuneSmallSession(config: BuyerSelectionConfig) {
  const session = config.session;
  if (!session) throw new Error('buyer session policy missing');
  session.depositAtomic = String(SMALL_DEPOSIT);
  session.renewalBudgetAtomic = '30000';
}

async function exhaustible(rig: ScenarioRig) {
  const seller = await rig.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.HIGH);
  const adjust: Adjust = (config) => {
    tuneExhaustedRequest(config);
  };
  const buyer = await rig.buyer([seller], adjust);
  await rig.transcript.step('buyer start');
  await buyer.start();
  for (let index = 0; index < 2; index++) {
    await rig.transcript.step(`paid request ${index + 1}`);
    const reply = await rig.ask(buyer, `synthetic exhausted question ${index}`);
    assert.equal(reply.execution, 'paid');
    assert.equal(reply.payment?.approvedAtomic, String(SMALL_CHARGE));
  }
  const [row] = await buyer.pool();
  assert.equal(
    row?.stored?.snapshot.cumulativeAtomic,
    String(2n * SMALL_CHARGE),
  );
  return { seller, buyer };
}

async function settleCrash(rig: ScenarioRig) {
  const { seller, buyer } = await exhaustible(rig);
  const sent = rig.sent();
  const gate = cliE2eSendGate(0);
  rig.host.chain.beforeSend(gate.hook);
  await rig.transcript.step('request that makes the seller settle');
  const asking = rig
    .ask(buyer, 'synthetic question after exhaustion')
    .catch(() => undefined);
  await gate.arrived;
  await rig.transcript.step('buyer killed while the settle lands');
  const killed = await buyer.current().stop('SIGKILL');
  assert.equal(killed.signal, 'SIGKILL');
  assert.equal(await asking, undefined);
  const held = await buyer.pool();
  assert.equal(held[0]?.uncertain, true);
  await rig.journal(buyer);
  gate.release();
  const deadline = Date.now() + CLI_E2E.readyMs;
  while (rig.sent() <= sent) {
    if (Date.now() > deadline) throw new Error('settle send did not land');
    await new Promise((resolve) => setTimeout(resolve, CLI_E2E.pollMs));
  }
  await rig.chain('seller settle after crash', sent);
  await rig.transcript.step('buyer restart');
  await buyer.start();
  return { seller, buyer, sent: rig.sent() };
}

export interface ScenarioDefinition {
  name: string;
  behaviour: string;
  entry: string;
  files: readonly string[];
  expectedJournal: string;
  run(rig: ScenarioRig): Promise<void>;
}

export const SCENARIOS: readonly ScenarioDefinition[] = [
  {
    name: 'happy-path',
    behaviour:
      'one paid request opens a deposit, streams a fake-engine answer and charges 8 atomic units',
    entry: 'gyblos buyer start + POST /v1/chat/completions',
    files: [
      'packages/buyer/src/session-startup.ts',
      'packages/node/src/buyer-session-pool.ts',
      'packages/payments-upto/src/batch-session.ts',
    ],
    expectedJournal: 'open · cumulative 8 · deposit 1000000 · uncertain false',
    async run(rig) {
      const seller = await rig.seller();
      const buyer = await rig.buyer([seller]);
      const sent = rig.sent();
      await rig.transcript.step('buyer start');
      await buyer.start();
      await rig.transcript.step('paid request');
      const reply = await rig.ask(buyer, 'synthetic happy-path question');
      assert.equal(reply.execution, 'paid');
      assert.equal(reply.payment?.cumulativeAtomic, String(CHARGE));
      assert.equal(reply.payment?.depositAtomic, String(DEPOSIT));
      await rig.chain('open deposit', sent);
      const [row] = await buyer.pool();
      assert.equal(row?.stored?.snapshot.state, 'open');
      assert.equal(row?.uncertain, false);
    },
  },
  {
    name: 'renew-before-expiry',
    behaviour:
      'an exhausted channel is settled and replaced by a new deposit in the same request while the original lifetime has not expired',
    entry:
      'gyblos buyer start + POST /v1/chat/completions (when_exhausted = continue)',
    files: [
      'packages/buyer/src/session-manager.ts',
      'packages/node/src/buyer-session-pool.ts',
      'packages/payments-upto/src/batch-pool.ts',
    ],
    expectedJournal:
      'open · cumulative 728 · deposit 10000 · one replacement channel',
    async run(rig) {
      const seller = await rig.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.HIGH);
      const adjust: Adjust = (config) => {
        tuneExhaustedRequest(config);
      };
      const buyer = await rig.buyer([seller], adjust);
      assert.match(buyer.configText, /when_exhausted = "continue"/);
      await rig.transcript.step('buyer start');
      await buyer.start();
      for (let index = 0; index < 2; index++) {
        await rig.transcript.step(
          `request exhausting the first channel ${index + 1}`,
        );
        const reply = await rig.ask(buyer, `synthetic question ${index}`);
        assert.equal(reply.execution, 'paid');
        assert.equal(reply.payment?.approvedAtomic, String(SMALL_CHARGE));
      }
      const [before] = await buyer.pool();
      const original = before?.stored?.snapshot.channelId;
      assert.ok(original);
      const sent = rig.sent();
      await rig.transcript.step('request that settles and replaces');
      const renewed = await rig.ask(buyer, 'synthetic replacement question');
      assert.equal(renewed.status, 200);
      assert.equal(renewed.execution, 'paid');
      assert.deepEqual(renewed.payment?.continuation, {
        depositAtomic: String(SMALL_DEPOSIT),
        sellerNodeId: seller.role.nodeId,
      });
      await rig.chain('settle and replacement deposit', sent);
      assert.equal(rig.sent() - sent, 2);
      const [after] = await buyer.pool();
      assert.notEqual(after?.stored?.snapshot.channelId, original);
      assert.equal(after?.stored?.snapshot.state, 'open');
      assert.equal(
        after?.stored?.snapshot.cumulativeAtomic,
        String(SMALL_CHARGE),
      );
    },
  },
  {
    name: 'settle-partial',
    behaviour:
      'an interactive chat turn is settled early, charging only its approved usage and refunding the rest of the deposit',
    entry: 'gyblos buyer chat + /settle',
    files: [
      'packages/buyer/src/chat-cli-turn.ts',
      'packages/node/src/buyer-session.ts',
      'packages/payments-upto/src/batch-session-close.ts',
    ],
    expectedJournal: 'closed · cumulative 8 · refunded 999992',
    async run(rig) {
      const seller = await rig.seller();
      const buyer = await rig.buyer([seller]);
      const sent = rig.sent();
      await rig.transcript.step('chat with /settle');
      const chat = await buyer.run(
        ['buyer', 'chat'],
        ['synthetic chat question', '/settle', '/exit'],
      );
      assert.equal(chat.code, 0, chat.stdout + chat.stderr);
      const progressLines = chat.stderr.split('\n').filter(Boolean);
      assert.ok(progressLines.length > 0);
      assert.deepEqual(
        progressLines.filter((line) => !SCENARIO_CHAT_PROGRESS.test(line)),
        [],
      );
      await rig.chain('settle and refund', sent);
      await rig.journal(buyer);
      const [row] = await buyer.pool();
      assert.equal(row?.stored?.snapshot.state, 'closed');
      assert.equal(row?.refundedAtomic, String(DEPOSIT - CHARGE));
      assert.equal(row?.uncertain, false);
    },
  },
  {
    name: 'recover-after-crash',
    behaviour:
      'the buyer is killed while a seller settle lands; after restart the withdraw reconciles the journal and refunds the remainder',
    entry: 'SIGKILL during settle + gyblos buyer withdraw --yes',
    files: [
      'packages/node/src/buyer-recovery-channels.ts',
      'packages/payments-upto/src/batch-pool-recovery.ts',
      'packages/buyer/src/session-manager.ts',
    ],
    expectedJournal:
      'closed · cumulative 1456 · refunded 8544 · uncertain false',
    async run(rig) {
      const { seller, buyer, sent } = await settleCrash(rig);
      const generations = seller.generations();
      await rig.transcript.step('request while unresolved');
      const refused = await rig.ask(buyer, 'synthetic question while blocked');
      assert.deepEqual(refused, UNRESOLVED);
      assert.equal(seller.generations(), generations);
      await buyer.current().stop();
      await rig.transcript.step('withdraw reconciles the crashed settle');
      const withdraw = await buyer.run(['buyer', 'withdraw', '--yes']);
      assert.equal(withdraw.code, 0, withdraw.stdout + withdraw.stderr);
      await rig.chain('withdraw after recovery', sent);
      await rig.journal(buyer);
      const [row] = await buyer.pool();
      assert.equal(row?.stored?.snapshot.state, 'closed');
      assert.equal(row?.uncertain, false);
      assert.equal(
        row?.refundedAtomic,
        String(SMALL_DEPOSIT - 2n * SMALL_CHARGE),
      );
    },
  },
  {
    name: 'uncertain-blocks-calls',
    behaviour:
      'an uncertain settle keeps the channel blocked across a restart and refuses every later request unsent until reconciled',
    entry: 'SIGKILL during settle + repeated POST /v1/chat/completions',
    files: [
      'packages/node/src/buyer-pool-admission.ts',
      'packages/buyer/src/session-errors.ts',
      'packages/buyer/src/free-http.ts',
    ],
    expectedJournal:
      'channel row stays uncertain · cumulative 1456 · no new deposit',
    async run(rig) {
      const { seller, buyer } = await settleCrash(rig);
      const generations = seller.generations();
      const sent = rig.sent();
      for (let index = 0; index < 2; index++) {
        await rig.transcript.step(`request refused while blocked ${index + 1}`);
        const refused = await rig.ask(
          buyer,
          `synthetic blocked question ${index}`,
        );
        assert.deepEqual(refused, UNRESOLVED);
      }
      assert.equal(seller.generations(), generations);
      assert.equal(rig.sent(), sent);
      const [row] = await buyer.pool();
      assert.equal(row?.uncertain, true);
      await rig.chain('no send while blocked', sent);
    },
  },
];

export function findScenarios(text: string) {
  const needle = text.toLowerCase();
  return SCENARIOS.filter((scenario) =>
    [
      scenario.name,
      scenario.behaviour,
      scenario.entry,
      scenario.expectedJournal,
      ...scenario.files,
    ]
      .join(' ')
      .toLowerCase()
      .includes(needle),
  );
}

export function scenarioNamed(name: string) {
  return SCENARIOS.find((scenario) => scenario.name === name);
}
