import assert from 'node:assert/strict';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { PAID_WITHDRAW_CODES } from '@gyblos/buyer/constants';
import { closeExplanation } from '@gyblos/node-app/buyer-channel-close-cli';
import { main as channelsMain } from '@gyblos/node-app/buyer-channels-cli';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { WITHDRAW_STEPS } from '@gyblos/node/buyer-withdraw';
import { atomicToUsdc } from '@gyblos/node/node-config-price';
import {
  inspectBatchPool,
  type BatchRecoveryResult,
} from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  type OpeningStatus,
} from '@gyblos/protocol/payment-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { multisellerLoopback } from './support/multiseller-session';
import { until } from './support/rpc-route';

const explain = (minutes: number) =>
  `The seller is asked to settle now and your refund arrives right away. If the seller doesn't answer, your wallet closes the channel on chain: the seller has ${minutes} minutes to claim what you already spent, then the rest comes back to your wallet. This needs a small SOL network fee.\n`;
const DOCS =
  'Details: https://docs.gyblos.com/en/buyers/payment-channel-settings#close-a-channel\n';

type Fixture = Awaited<ReturnType<typeof multisellerLoopback>>;
type Pool = ReturnType<typeof createBuyerSessionPool>;

async function opened(t: TestContext, second = '56'.repeat(32)) {
  const f = await multisellerLoopback(undefined, undefined, undefined, {
    buyerNodeId: '12'.repeat(32),
    sellers: ['34'.repeat(32), second],
  });
  t.after(f.close);
  const signal = new AbortController().signal;
  const pool = createBuyerSessionPool(f.options);
  await pool.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  await pool.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal);
  await pool.close();
  return f;
}

async function opening(t: TestContext) {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  let shown: OpeningStatus = OPENING_STATUS.UNKNOWN;
  Object.assign(f.a.buyerOptions, { openingStatus: async () => shown });
  const pool = createBuyerSessionPool(f.options);
  const preparing = pool.prepare(await f.offers[0]!.quote(1), t.signal);
  preparing.catch(() => undefined);
  await until(async () => f.a.calls.includes('deposit'));
  await pool.close();
  await assert.rejects(preparing);
  return { ...f, show: () => (shown = OPENING_STATUS.PRESENT) };
}

function run(
  f: Fixture,
  args: readonly string[],
  overrides: {
    pool?: () => Pool;
    closeChannel?: Pool['closeChannel'];
    close?: () => Promise<void>;
    start?: () => Promise<never>;
    withdraw?: (channelId: string) => Promise<BatchRecoveryResult | null>;
    mainnet?: boolean;
    confirm?: (question: string) => Promise<boolean>;
  } = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const withdrawn: string[] = [];
  const questions: string[] = [];
  const records: DiagnosticRecord[] = [];
  let started = 0;
  const code = channelsMain(['close', ...args], {
    environment: { GYBLOS_HOME: join(f.a.root, 'multi') },
    now: f.a.now,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    diagnostics: (record) => records.push(record),
    start: async () => {
      started++;
      if (overrides.start) return overrides.start();
      const pool = (
        overrides.pool ?? (() => createBuyerSessionPool(f.options))
      )();
      return {
        closeChannel: overrides.closeChannel ?? pool.closeChannel,
        close: async () => {
          await pool.close();
          await overrides.close?.();
        },
      };
    },
    withdraw: async (channelId) => {
      withdrawn.push(channelId);
      return (await overrides.withdraw?.(channelId)) ?? null;
    },
    wallet: async () => ({
      mainnet: overrides.mainnet ?? false,
      buyer: 'synthetic-buyer-wallet',
    }),
    confirm: async (question) => {
      questions.push(question);
      return (await overrides.confirm?.(question)) ?? false;
    },
  });
  return {
    code,
    out,
    err,
    withdrawn,
    questions,
    records,
    started: () => started,
  };
}

function offline(f: Fixture) {
  return () =>
    createBuyerSessionPool({
      ...f.options,
      operationMs: 1000,
      endpoint: {
        ...f.options.endpoint,
        connect: async () => {
          throw new Error('synthetic seller offline');
        },
      },
    });
}

void test('gyblos buyer channels close settles one channel with its seller and prints spent and returned USDC', async (t) => {
  const f = await opened(t);
  const before = (await inspectBatchPool(f.paths)).find(
    (row) => row.terms.sellerNodeId === f.a.terms.sellerNodeId,
  );
  assert.ok(before?.stored);
  const used = BigInt(before.stored.snapshot.cumulativeAtomic);
  const refund = BigInt(before.terms.depositAtomic) - used;
  const result = run(f, ['3434']);
  assert.equal(await result.code, undefined);
  assert.deepEqual(result.err, []);
  assert.equal(
    result.out.join(''),
    explain(15) +
      `Closed the channel with seller 34343434.\nSpent: ${atomicToUsdc(used)} USDC (paid to the seller)\nReturned to the wallet: ${atomicToUsdc(refund)} USDC (final on chain)\n` +
      DOCS,
  );
  assert.deepEqual(result.withdrawn, []);
  const rows = await inspectBatchPool(f.paths);
  assert.equal(
    rows.find((row) => row.terms.sellerNodeId === f.a.terms.sellerNodeId)
      ?.stored?.snapshot.state,
    SESSION_STATES.CLOSED,
  );
  assert.equal(
    rows.find((row) => row.terms.sellerNodeId === f.b.terms.sellerNodeId)
      ?.stored?.snapshot.state,
    SESSION_STATES.OPEN,
  );
  assert.deepEqual(f.a.calls, ['deposit', 'refund']);
});

void test('a seller that does not answer falls back to the buyer withdrawal of that channel only, and says so', async (t) => {
  const f = await opened(t);
  const channelId = (await inspectBatchPool(f.paths)).find(
    (row) => row.terms.sellerNodeId === f.a.terms.sellerNodeId,
  )?.stored?.snapshot.channelId;
  assert.ok(channelId);
  const result = run(f, ['34343434', '--yes'], {
    pool: offline(f),
    mainnet: true,
    withdraw: async (id) => ({
      channelId: id,
      step: WITHDRAW_STEPS.CLOSE_REQUESTED,
      transaction: 'synthetic-signature',
      confirmed: true,
      retryAfterSeconds: 900,
      settlement: null,
      failure: null,
      failurePhase: null,
    }),
  });
  assert.equal(await result.code, 2);
  assert.deepEqual(result.err, []);
  assert.deepEqual(result.withdrawn, [channelId]);
  assert.deepEqual(result.questions, []);
  assert.equal(
    result.out.join(''),
    explain(15) +
      'Seller 34343434 did not answer, so the buyer closes the channel on chain itself, as `gyblos buyer withdraw` does.\n' +
      'Close requested on chain. The seller can still claim what was spent for about 15 minutes; then the rest of the deposit comes back to the wallet automatically while the buyer runs (`gyblos buyer start` or the desktop app).\n' +
      DOCS,
  );
});

void test('on mainnet the withdrawal fallback asks first and signs nothing without a yes', async (t) => {
  const f = await opened(t);
  const result = run(f, ['3434'], { pool: offline(f), mainnet: true });
  assert.equal(await result.code, 1);
  assert.deepEqual(result.withdrawn, []);
  assert.equal(result.questions.length, 1);
  assert.match(result.questions[0]!, /synthetic-buyer-wallet/);
  assert.equal(result.err.join(''), PAID_WITHDRAW_CODES.NOT_CONFIRMED + '\n');
});

void test('a channel with a request in flight is not closed', async (t) => {
  const f = await opened(t);
  const result = run(f, ['3434'], {
    closeChannel: async () => {
      throw new PaymentSessionError(SESSION_CODES.BUSY);
    },
  });
  assert.equal(await result.code, 1);
  assert.deepEqual(result.withdrawn, []);
  assert.equal(
    result.err.join(''),
    'A request is in flight on this buyer; nothing was closed. Try again when it finishes.\n',
  );
});

void test('a channel with a pending signature closes once the seller takes it, and not before', async (t) => {
  const f = await multisellerLoopback();
  const pool = createBuyerSessionPool(f.options);
  t.after(f.close);
  const refusing = t.mock.method(f.a.seller(), 'accept', async () => {
    throw new Error('synthetic lost approval');
  });
  await pool.execute(
    await f.offers[0]!.quote(1),
    f.offers[0]!.input,
    new AbortController().signal,
  );
  await pool.close();
  const refused = run(f, ['3434']);
  assert.equal(await refused.code, 1);
  assert.deepEqual(refused.withdrawn, []);
  assert.equal(
    refused.err.join(''),
    'The channel with seller 34343434 has an uncertain payment; nothing was closed. Reconcile it first with `gyblos buyer withdraw`.\n',
  );
  refusing.mock.restore();
  const closed = run(f, ['3434']);
  assert.equal(await closed.code, undefined, closed.err.join(''));
  assert.deepEqual(closed.withdrawn, []);
  assert.deepEqual(f.a.calls, ['deposit', 'refund']);
});

void test('a channel that is still opening is checked on chain and closes once its deposit shows', async (t) => {
  const f = await opening(t);
  const waiting = run(f, ['3434']);
  assert.equal(await waiting.code, 1);
  assert.equal(
    waiting.err.join(''),
    'The channel with seller 34343434 is still opening; nothing was closed. Try again in a minute.\n',
  );
  f.show();
  const closed = run(f, ['3434']);
  assert.equal(await closed.code, undefined, closed.err.join(''));
  assert.deepEqual(closed.withdrawn, []);
  assert.deepEqual(f.a.calls, ['deposit', 'refund']);
});

void test('a channel that the check finds without a deposit has nothing left to close', async (t) => {
  const f = await opening(t);
  const result = run(f, ['3434'], {
    closeChannel: async () => {
      throw new PaymentSessionError(SESSION_CODES.INVALID);
    },
  });
  assert.equal(await result.code, undefined, result.err.join(''));
  assert.deepEqual(result.withdrawn, []);
  assert.match(result.out.join(''), /Nothing was left to withdraw on chain/);
});

void test('an unknown or ambiguous seller id is refused before the buyer starts', async (t) => {
  const f = await opened(t, '3456'.repeat(16));
  const unknown = run(f, ['78']);
  assert.equal(await unknown.code, 1);
  assert.equal(
    unknown.err.join(''),
    'No payment channel has a seller id starting with 78; run `gyblos buyer channels` to list them.\n',
  );
  const ambiguous = run(f, ['34']);
  assert.equal(await ambiguous.code, 1);
  assert.equal(
    ambiguous.err.join(''),
    'More than one payment channel has a seller id starting with 34; give more of the seller id.\n',
  );
  const missing = run(f, []);
  assert.equal(await missing.code, 1);
  assert.equal(
    missing.err.join(''),
    'Usage: gyblos buyer channels close <seller id prefix> [--yes] [--json]\n',
  );
  for (const refused of [unknown, ambiguous, missing]) {
    assert.equal(refused.started(), 0);
    assert.deepEqual(refused.out, []);
  }
});

void test('the explanation uses the channel grace period when it is not the default', () => {
  assert.equal(closeExplanation(1800), explain(30));
  assert.equal(closeExplanation(900), explain(15));
});

const NOT_CREATED: Omit<BatchRecoveryResult, 'channelId'> = {
  step: WITHDRAW_STEPS.NOTHING,
  transaction: null,
  confirmed: true,
  retryAfterSeconds: null,
  settlement: null,
  failure: null,
  failurePhase: null,
  notCreated: true,
};

void test('a failure to stop the command buyer after a settled close keeps the result and records only a content-free diagnostic', async (t) => {
  const f = await opened(t);
  const result = run(f, ['3434'], {
    close: async () => {
      throw new Error('synthetic secret stop failure /private/path');
    },
  });
  assert.equal(await result.code, undefined);
  assert.deepEqual(result.err, []);
  assert.match(
    result.out.join(''),
    /Closed the channel with seller 34343434\./,
  );
  assert.deepEqual(
    result.records.map(({ component, operation, phase, code }) => ({
      component,
      operation,
      phase,
      code,
    })),
    [
      {
        component: 'buyer-channel',
        operation: 'close',
        phase: 'cleanup',
        code: 'CHANNEL_CLOSE_BUYER_STOP_FAILED',
      },
    ],
  );
  assert.equal(JSON.stringify(result.records).includes('secret'), false);
  assert.equal(JSON.stringify(result.records).includes('/private'), false);
});

void test('a withdrawal with nothing to do says so instead of claiming a close was requested', async (t) => {
  const f = await opened(t);
  const result = run(f, ['3434', '--yes'], {
    pool: offline(f),
    withdraw: async (channelId) => ({ channelId, ...NOT_CREATED }),
  });
  assert.equal(await result.code, undefined);
  const out = result.out.join('');
  assert.doesNotMatch(out, /Close requested on chain/);
  assert.match(
    out,
    /Nothing was left to withdraw on chain for this channel; run `gyblos buyer channels` to see its state\.\n/,
  );
});

void test('when the command buyer cannot start, the refusal points to gyblos buyer withdraw', async (t) => {
  const f = await opened(t);
  const result = run(f, ['3434'], {
    start: async () => {
      throw new Error('synthetic startup failure');
    },
  });
  assert.equal(await result.code, 1);
  assert.deepEqual(result.withdrawn, []);
  assert.match(
    result.err.join(''),
    /\nNothing was closed\. With every buyer stopped, `gyblos buyer withdraw` can also close it on chain\.\n$/,
  );
});

void test('an uppercase seller id prefix matches like its lowercase form', async (t) => {
  const f = await opened(t, 'ab'.repeat(32));
  const result = run(f, ['ABAB']);
  await result.code;
  assert.equal(result.started(), 1);
  assert.doesNotMatch(result.err.join(''), /Usage|No payment channel/);
});

void test('a seller id prefix that is not hex prints the usage', async (t) => {
  const f = await opened(t);
  for (const query of ['34ZZ', '3434AG', '-34']) {
    const result = run(f, [query]);
    assert.equal(await result.code, 1, query);
    assert.equal(result.started(), 0);
    assert.equal(
      result.err.join(''),
      'Usage: gyblos buyer channels close <seller id prefix> [--yes] [--json]\n',
    );
  }
});
