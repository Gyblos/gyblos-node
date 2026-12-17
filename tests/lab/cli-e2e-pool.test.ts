import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  findAssociatedTokenPda,
  getBurnInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token';
import { address } from '@solana/kit';

import { SELLER_FAILURES } from '@gyblos/buyer/constants';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { roleSigner } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost, type CliE2eHost } from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DEPOSIT = 1_000_000n;
const BELOW_MINIMUM_DEPOSIT = 9_999n;
const CASE_MS = 2 * CLI_E2E.caseMs;
const UNPINNED_REQUESTS = 12;

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;
type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;

function paidReply(buyer: Buyer, reply: unknown) {
  const failures = buyer
    .current()
    .stderr()
    .split('\n')
    .filter((line) => line.startsWith(SELLER_FAILURES.LINE))
    .join(' | ');
  return `${JSON.stringify(reply)}${failures ? ` ${failures}` : ''}`;
}

async function burnDownTo(host: CliE2eHost, buyer: Buyer, keep: bigint) {
  const owner = await roleSigner(
    P2P_ROLES.BUYER,
    'buyer',
    buyer.home.environment,
  );
  const mint = address(String(host.chain.vm.mint.address));
  const [account] = await findAssociatedTokenPda({
    owner: owner.address,
    mint,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  await host.chain.vm.send([
    getBurnInstruction({
      account,
      mint,
      authority: owner,
      amount: (await buyer.balance()) - keep,
    }),
  ]);
  assert.equal(await buyer.balance(), keep);
}

async function openPinned(host: CliE2eHost, buyer: Buyer, seller: Seller) {
  await buyer.start(['--seller', seller.role.nodeId]);
  const sent = host.chain.sent().length;
  const before = seller.generations();
  const reply = await buyer.ask('synthetic question that opens a channel');
  assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
  assert.equal(reply.payment?.depositAtomic, String(DEPOSIT));
  assert.equal(reply.payment?.cumulativeAtomic, '8');
  assert.equal(seller.generations(), before + 1);
  assert.equal(host.chain.sent().length, sent + 1);
  assert.equal((await buyer.current().stop()).code, 0);
}

async function refusedPinned(
  host: CliE2eHost,
  buyer: Buyer,
  seller: Seller,
  expected: { status: number; error: string },
) {
  await buyer.start(['--seller', seller.role.nodeId]);
  const sent = host.chain.sent().length;
  const before = seller.generations();
  const balance = await buyer.balance();
  const refused = await buyer.ask('synthetic question that needs a deposit');
  assert.deepEqual(refused, { ...expected, neverSent: true });
  assert.equal(seller.generations(), before);
  assert.equal(host.chain.sent().length, sent);
  assert.equal(await buyer.balance(), balance);
  assert.equal((await buyer.current().stop()).code, 0);
}

async function freedPinned(
  host: CliE2eHost,
  buyer: Buyer,
  seller: Seller,
  closed: Seller,
) {
  await buyer.start(['--seller', seller.role.nodeId]);
  const before = seller.generations();
  const balance = await buyer.balance();
  const reply = await buyer.ask('synthetic question that frees a deposit');
  assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
  assert.equal(reply.payment?.depositAtomic, String(DEPOSIT));
  assert.equal(seller.generations(), before + 1);
  const freed = (await buyer.pool()).find(
    (entry) => entry.terms.sellerNodeId === closed.role.nodeId,
  );
  assert.equal(freed?.stored?.snapshot.state, 'closed');
  assert.equal(
    await buyer.balance(),
    balance + BigInt(freed?.refundedAtomic ?? '0') - DEPOSIT,
  );
  assert.equal(host.externalBlocked(), false);
  assert.equal((await buyer.current().stop()).code, 0);
}

function sellerIds(pool: Awaited<ReturnType<Buyer['pool']>>) {
  return pool.map((entry) => entry.terms.sellerNodeId).sort();
}

void test(
  'three sellers each get their own deposit and every channel is reused afterwards without another deposit',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CASE_MS },
  async () => {
    const host = await cliE2eHost();
    try {
      const sellers = [
        await host.seller(),
        await host.seller(),
        await host.seller(),
      ];
      const buyer = await host.buyer(sellers);
      const funded = await buyer.balance();
      for (const seller of sellers) await openPinned(host, buyer, seller);
      const opened = await buyer.pool();
      assert.deepEqual(
        sellerIds(opened),
        sellers.map((seller) => seller.role.nodeId).sort(),
      );
      assert.ok(
        opened.every(
          (entry) =>
            entry.stored?.snapshot?.state === 'open' &&
            entry.terms.depositAtomic === String(DEPOSIT),
        ),
      );
      assert.equal(
        new Set(opened.map((entry) => entry.stored?.snapshot?.channelId)).size,
        3,
      );
      assert.equal(await buyer.balance(), funded - 3n * DEPOSIT);
      const deposits = host.chain.sent().length;

      for (const seller of sellers) {
        await buyer.start(['--seller', seller.role.nodeId]);
        const before = seller.generations();
        const reply = await buyer.ask('synthetic question on an open channel');
        assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
        assert.equal(reply.payment?.cumulativeAtomic, '16');
        assert.equal(reply.payment?.continuation, undefined);
        assert.equal(seller.generations(), before + 1);
        assert.equal((await buyer.current().stop()).code, 0);
      }
      await buyer.start();
      const served = sellers.map((seller) => seller.generations());
      for (let index = 0; index < 3; index++) {
        const reply = await buyer.ask('synthetic unpinned question');
        assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
        assert.equal(reply.payment?.approvedAtomic, '8');
        assert.equal(reply.payment?.continuation, undefined);
      }
      assert.equal(
        sellers.reduce(
          (total, seller, index) =>
            total + seller.generations() - served[index]!,
          0,
        ),
        3,
      );
      assert.equal(host.chain.sent().length, deposits);
      assert.equal(await buyer.balance(), funded - 3n * DEPOSIT);
      const pool = await buyer.pool();
      assert.deepEqual(
        pool.map((entry) => entry.stored?.snapshot?.channelId).sort(),
        opened.map((entry) => entry.stored?.snapshot?.channelId).sort(),
      );
      assert.equal(
        pool.reduce(
          (total, entry) =>
            total + BigInt(entry.stored?.snapshot?.cumulativeAtomic ?? '0'),
          0n,
        ),
        72n,
      );
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

const CAPS = [
  {
    wallet: true,
    name: 'a wallet that funds two deposits',
    refusal: {
      status: 402,
      error: PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE,
    },
  },
  {
    wallet: false,
    name: 'a continue limit of two deposits',
    refusal: { status: 503, error: SESSION_CODES.LIMIT },
  },
] as const;

async function cappedPool(host: CliE2eHost, wallet: boolean) {
  const sellers = [
    await host.seller(),
    await host.seller(),
    await host.seller(),
  ];
  const buyer = await host.buyer(sellers, (config) => {
    assert.equal(
      config.session?.whenExhausted,
      CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    );
    if (!wallet)
      config.session = {
        ...config.session,
        renewalBudgetAtomic: String(2n * DEPOSIT),
      };
  });
  if (wallet)
    await burnDownTo(host, buyer, 2n * DEPOSIT + BELOW_MINIMUM_DEPOSIT);
  const funded = await buyer.balance();
  await openPinned(host, buyer, sellers[0]!);
  await openPinned(host, buyer, sellers[1]!);
  const balance = await buyer.balance();
  assert.equal(balance, funded - 2n * DEPOSIT);
  return { sellers, buyer, balance };
}

for (const cap of CAPS) {
  void test(
    cap.wallet
      ? `${cap.name} frees the least recently used idle deposit for the third seller`
      : `${cap.name} refuses the third seller with a typed error before any deposit transaction`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CASE_MS },
    async () => {
      const host = await cliE2eHost();
      try {
        const { sellers, buyer, balance } = await cappedPool(host, cap.wallet);
        if (cap.wallet) {
          await freedPinned(host, buyer, sellers[2]!, sellers[0]!);
        } else {
          await refusedPinned(host, buyer, sellers[2]!, cap.refusal);
          assert.equal(await buyer.balance(), balance);
          assert.deepEqual(
            sellerIds(await buyer.pool()),
            [sellers[0]!.role.nodeId, sellers[1]!.role.nodeId].sort(),
          );
        }
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );

  void test(
    cap.wallet
      ? `with ${cap.name}, unpinned requests keep being answered when the router picks a new seller`
      : `with ${cap.name}, unpinned requests keep using the open channels instead of refusing on the third seller`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CASE_MS },
    async () => {
      const host = await cliE2eHost();
      try {
        const { sellers, buyer, balance } = await cappedPool(host, cap.wallet);
        await buyer.start();
        const sent = host.chain.sent().length;
        const served = sellers.map((seller) => seller.generations());
        for (let index = 0; index < UNPINNED_REQUESTS; index++) {
          const reply = await buyer.ask('synthetic unpinned question');
          assert.equal(
            reply.execution,
            'paid',
            `request ${index}: ${paidReply(buyer, reply)}`,
          );
          assert.equal(reply.payment?.continuation, undefined);
        }
        if (!cap.wallet) {
          assert.equal(sellers[2]!.generations(), served[2]);
          assert.equal(
            sellers[0]!.generations() -
              served[0]! +
              (sellers[1]!.generations() - served[1]!),
            UNPINNED_REQUESTS,
          );
          assert.equal(host.chain.sent().length, sent);
          assert.equal(await buyer.balance(), balance);
        }
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );
}
