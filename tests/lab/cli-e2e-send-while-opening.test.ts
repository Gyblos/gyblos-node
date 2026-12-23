import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { PROTOCOL_FEE } from '@gyblos/config';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
  batchSellerPathsIn,
} from '@gyblos/config/home-payments';
import { buyerChannelRows } from '@gyblos/node/buyer-channels';
import { usdcToAtomic } from '@gyblos/node/node-config-price';
import { BUYER_API, type BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { grossAtomicPerMtok } from '@gyblos/protocol/payment-binding';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_CONTEXT_TOKENS,
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from '../support/cli-e2e-host';
import { CLI_E2E_SENDING } from '../support/cli-e2e-landing';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { CLI_E2E_SLOW, cliE2eSlow } from '../support/cli-e2e-slow';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const ONE_USDC = '1000000';
const READY_MS = 5_000;
type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;
type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;
const atomic = (usd: string) => usdcToAtomic(usd).toString();
const listed = (usd: string) =>
  grossAtomicPerMtok(atomic(usd), PROTOCOL_FEE.bps);

function picked(seller: Seller): BuyerSellerChoice {
  return {
    owner: seller.role.owner,
    nodeId: seller.role.nodeId,
    modelId: CLI_E2E_MODEL,
    variant: null,
    quantization: null,
    contextTokens: CLI_E2E_CONTEXT_TOKENS,
    expiresAt: Date.now() + 10 * 60_000,
    inputAtomicPerMtok: listed(CLI_E2E_PRICES.LOW.input),
    outputAtomicPerMtok: listed(CLI_E2E_PRICES.LOW.output),
  };
}

async function slowChain(cli = false) {
  const host = await cliE2eHost();
  const first = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
  const second = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
  const buyer = await host.buyer(
    [first, second],
    (config) => {
      config.request.maxAtomic = ONE_USDC;
      if (!cli)
        config.request.priceCeilings = {
          inputAtomicPerMtok: atomic(CLI_E2E_PRICES.LOW.input),
          outputAtomicPerMtok: atomic(CLI_E2E_PRICES.LOW.output),
        };
      config.session = { ...config.session!, depositAtomic: ONE_USDC };
    },
    cli ? {} : { desktopChosenPrices: true },
  );
  cliE2eSlow(host);
  const before = host.chain.sent().length;
  const deposits = () => host.chain.sent().length - before;
  const flags = cli ? ['--seller', first.role.nodeId, '--prepare'] : [];
  await buyer.start(flags).catch(async (error: unknown) => {
    await host.close();
    throw error;
  });
  return { host, first, second, buyer, deposits };
}

async function channelOf(buyer: Buyer, seller: Seller) {
  return (await buyer.pool()).find(
    (entry) => entry.terms.sellerNodeId === seller.role.nodeId,
  );
}

async function inspector(buyer: Buyer) {
  const headers = {
    authorization: `Bearer ${await buyer.token()}`,
    'content-type': 'application/json',
  };
  const status: unknown = await (
    await fetch(buyer.url + BUYER_API.STATUS_PATH, { headers })
  ).json();
  assert.ok(
    typeof status === 'object' &&
      status !== null &&
      'policyId' in status &&
      typeof status.policyId === 'string',
  );
  const policyId = status.policyId;
  return async (seller: Seller) => {
    const response = await fetch(
      buyer.url + BUYER_API.CHANNEL_ELIGIBILITY_PATH,
      {
        method: 'POST',
        headers: {
          ...headers,
          'if-match': `"${policyId}"`,
          [BUYER_API.CHANNEL_PICKER_HEADER]: BUYER_API.CHANNEL_PICKER_VALUE,
        },
        body: JSON.stringify(picked(seller)),
      },
    );
    const body: unknown = await response.json();
    return { status: response.status, body };
  };
}

function usable(answer: { status: number; body: unknown }) {
  assert.equal(answer.status, 200, JSON.stringify(answer));
  assert.ok(typeof answer.body === 'object' && answer.body !== null);
  assert.ok('blocker' in answer.body, JSON.stringify(answer));
  assert.equal(answer.body.blocker, null, JSON.stringify(answer));
}

void test(
  'a question sent while its channel opens waits for that deposit, before and after changing model',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { host, first, second, buyer, deposits } = await slowChain();
    try {
      const inspect = await inspector(buyer);
      for (const [opened, seller] of [first, second].entries()) {
        await buyer.prepare(picked(seller));
        await cliE2eUntil(
          async () =>
            (await channelOf(buyer, seller))?.stored?.openingPending ||
            undefined,
          () => buyer.current().finished()?.stderr,
          'the deposit on its way',
        );
        assert.equal(deposits(), opened);
        const opening = await inspect(seller);
        const reply = await buyer.ask('synthetic question', picked(seller));
        assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
        usable(opening);
        assert.equal(deposits(), opened + 1);
      }
      const pool = await buyer.pool();
      assert.equal(pool.length, 2);
      for (const row of pool) {
        assert.equal(row.stored?.snapshot.state, SESSION_STATES.OPEN);
        assert.equal(row.terms.depositAtomic, ONE_USDC);
        assert.equal(row.uncertain, false);
      }
      const again = await buyer.ask('synthetic question two', picked(first));
      assert.equal(again.execution, 'paid', paidReply(buyer, again));
      assert.equal(deposits(), 2);
      assert.deepEqual(host.chain.errors(), []);
      assert.deepEqual(host.chain.failures(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a question sent as soon as a model is picked is answered, before and after changing model',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { host, first, second, buyer, deposits } = await slowChain();
    try {
      for (const [opened, seller] of [first, second].entries()) {
        await buyer.prepare(picked(seller));
        const reply = await buyer.ask('synthetic question', picked(seller));
        assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
        assert.equal(deposits(), opened + 1);
      }
      assert.deepEqual(host.chain.errors(), []);
      assert.deepEqual(host.chain.failures(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a prepared channel is listed as open within seconds of its deposit, without a question or a restart',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { host, first, second, buyer, deposits } = await slowChain();
    try {
      const inspect = await inspector(buyer);
      for (const seller of [first, second]) {
        await buyer.prepare(picked(seller));
        await cliE2eUntil(
          async () => {
            const row = await channelOf(buyer, seller);
            return (
              (row?.stored?.snapshot.state === SESSION_STATES.OPEN &&
                row.requestId === null) ||
              undefined
            );
          },
          () => buyer.current().finished()?.stderr,
          'the opened channel',
        );
        await cliE2eUntil(
          async () =>
            buyerChannelRows(await buyer.pool(), Date.now()).every(
              (row) => !row.depositPending,
            ) || undefined,
          () => buyer.current().finished()?.stderr,
          'the deposit recorded as landed',
          READY_MS,
        );
      }
      for (const answer of await Promise.all(
        [first, second, first].map(inspect),
      ))
        usable(answer);
      assert.equal(deposits(), 2);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

for (const moment of ['at once', 'while its deposit is on its way'])
  void test(
    `a question asked ${moment} after "gyblos buyer start --prepare" is answered on the prepared channel`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async () => {
      const { host, first, buyer, deposits } = await slowChain(true);
      try {
        if (moment !== 'at once')
          await cliE2eUntil(
            async () =>
              (await channelOf(buyer, first))?.stored?.openingPending ||
              undefined,
            () => buyer.current().finished()?.stderr,
            'the deposit on its way',
            READY_MS,
          );
        assert.equal(deposits(), 0);
        for (const question of ['first question', 'second question']) {
          const reply = await buyer.ask(question);
          assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
          assert.equal(deposits(), 1);
        }
        const [channel, ...others] = await buyer.pool();
        assert.deepEqual(others, []);
        assert.equal(channel?.stored?.snapshot.state, SESSION_STATES.OPEN);
        assert.equal(channel.stored.openingPending, undefined);
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );

void test(
  'a deposit whose send is refused without a simulation result but lands is used once',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { host, first, buyer, deposits } = await slowChain();
    try {
      host.chain.sending(CLI_E2E_SENDING.REFUSED_BUT_LANDS);
      await buyer.prepare(picked(first));
      const reply = await buyer.ask('synthetic question', picked(first));
      assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
      const refusal = 'Transaction simulation failed';
      const refusals = host.chain.errors();
      assert.ok(refusals.length > 0);
      assert.deepEqual([...new Set(refusals)], [refusal]);
      const [channel, ...others] = await buyer.pool();
      assert.deepEqual(others, []);
      assert.equal(channel?.stored?.snapshot.state, SESSION_STATES.OPEN);
      await new Promise((resolve) => setTimeout(resolve, CLI_E2E_SLOW.landMs));
      assert.equal(deposits(), 1);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

async function endedWhileOpening(
  { host, first, buyer, deposits }: Awaited<ReturnType<typeof slowChain>>,
  signal: NodeJS.Signals,
) {
  const sending = new Promise<void>((resolve) =>
    host.chain.beforeSend(async () => resolve()),
  );
  await buyer.prepare(picked(first));
  await sending;
  await buyer.current().stop(signal);
  assert.equal(deposits(), 0);
  const left = await channelOf(buyer, first);
  await cliE2eUntil(
    async () => deposits() === 1 || undefined,
    () => undefined,
    'the deposit landed',
  );
  await buyer.start();
  return left;
}

for (const [ended, signal] of [
  ['closed', 'SIGINT'],
  ['killed', 'SIGKILL'],
] as const)
  void test(
    `a buyer ${ended} while its channel opens can ask every seller as soon as it starts again`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async () => {
      const rig = await slowChain();
      const { host, first, second, buyer, deposits } = rig;
      try {
        const left = await endedWhileOpening(rig, signal);
        assert.equal(left?.uncertain, signal === 'SIGKILL');
        assert.equal(left.stored?.openingPending, true);
        const inspect = await inspector(buyer);
        for (const seller of [first, second]) usable(await inspect(seller));
        const replies = await Promise.all(
          [first, second].map((seller) =>
            buyer.ask('synthetic question', picked(seller)),
          ),
        );
        for (const reply of replies)
          assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
        assert.equal(deposits(), 2);
        const pool = await buyer.pool();
        assert.equal(pool.length, 2);
        for (const row of pool) {
          assert.equal(row.uncertain, false);
          assert.equal(row.stored?.snapshot.state, SESSION_STATES.OPEN);
          assert.equal(row.stored.openingPending, undefined);
        }
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );

for (const row of ['with its request', 'without its request'] as const)
  void test(
    `a buyer an earlier version left with a recorded opening ${row} pays every seller when it starts again`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async () => {
      const { host, first, second, buyer, deposits } = await slowChain();
      try {
        const refused = new Promise<void>((resolve) =>
          host.chain.beforeSend(async () => {
            resolve();
            throw new Error('synthetic refusal before sending');
          }),
        );
        await buyer.prepare(picked(first));
        await refused;
        await buyer.current().stop('SIGKILL');
        const paths = batchPoolPathsIn(buyer.home.environment);
        const { state } = batchPoolChannelPaths(paths, first.role.nodeId);
        const journal = JSON.parse(await readFile(state, 'utf8'));
        assert.equal(journal.pending['gyblos:opening:sent'], journal.channelId);
        delete journal.pending['gyblos:opening:sent'];
        await writeFile(state, JSON.stringify(journal));
        if (row === 'without its request') {
          const catalog = JSON.parse(await readFile(paths.state, 'utf8'));
          Object.assign(catalog.entries[0], {
            requestId: null,
            uncertain: false,
          });
          await writeFile(paths.state, JSON.stringify(catalog));
        }
        await first.current().stop();
        const received = batchSellerPathsIn(first.home.environment);
        await rm(received.directory, { recursive: true });
        host.chain.beforeSend(async () => undefined);
        host.chain.vm.expire();

        await first.start();
        await buyer.start();
        for (const seller of [second, first]) {
          const reply = await buyer.ask('synthetic question', picked(seller));
          assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
        }
        assert.equal(deposits(), 2);
        for (const left of await buyer.pool()) {
          assert.equal(left.uncertain, false);
          assert.equal(left.stored?.snapshot.state, SESSION_STATES.OPEN);
          assert.notEqual(left.stored.snapshot.channelId, journal.channelId);
        }
      } finally {
        await host.close();
      }
    },
  );
