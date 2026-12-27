import assert from 'node:assert/strict';
import test from 'node:test';

import { createBuyerControlClient, SellerRefusal } from '@gyblos/buyer/control';
import { PromoRedemptionLedger } from '@gyblos/core/promo-codes';
import {
  CONTROL_CODES,
  CONTROL_METHODS,
  PROMO_CODE,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import { ControlError } from '@gyblos/protocol/control-validation';
import { signPromoCode } from '@gyblos/protocol/promo-code';
import { createControlTransport } from '@gyblos/transport-iroh/control-client';

import {
  CONTROL_CUT_LATE_MS,
  CONTROL_CUTS,
  type ControlCut,
} from './support/control-cut-endpoint';
import { cutControlFixture } from './support/control-cuts';
import { within } from './support/native-fixture';
import { NATIVE_CAPABILITY } from './support/native-runtime';

type Run = Awaited<ReturnType<typeof cutControlFixture>>;
const NATIVE = { skip: NATIVE_CAPABILITY.transportSkip };
const ASK = {
  [CONTROL_METHODS.CATALOG]: (run: Run) => run.client.getCatalog(),
  [CONTROL_METHODS.PRESENCE]: (run: Run) => run.client.getPresence(),
  [CONTROL_METHODS.OFFER]: (run: Run) =>
    run.client.requestOffer(run.request.params),
};
const DROPS = [
  CONTROL_CUTS.DIAL,
  CONTROL_CUTS.OPENED,
  CONTROL_CUTS.SENDING,
  CONTROL_CUTS.ANSWERING,
  CONTROL_CUTS.HALFWAY,
];
const FRESH: readonly ControlCut[] = [CONTROL_CUTS.DIAL, CONTROL_CUTS.OPENED];

async function cutRun(work: (run: Run) => Promise<void>, repeated = false) {
  const run = await cutControlFixture(repeated);
  try {
    await within(run.client.getCatalog());
    await work(run);
  } finally {
    await run.close();
  }
}

async function arm(run: Run, cut: ControlCut, times: number) {
  if (FRESH.includes(cut)) await run.hangUp();
  run.cuts.push(...Array<ControlCut>(times).fill(cut));
  return run.seen();
}

for (const cut of DROPS) {
  for (const [method, ask] of Object.entries(ASK))
    void test(
      `${method}: a connection lost while ${cut} is replaced once, and the buyer gets one answer`,
      NATIVE,
      () =>
        cutRun(async (run) => {
          const before = await arm(run, cut, 1);
          const answer = await within<unknown>(ask(run));
          assert.ok(answer);
          assert.deepEqual(run.cuts, []);
          assert.equal(
            run.seen().connections - before.connections,
            FRESH.includes(cut) ? 2 : 1,
          );
        }),
    );

  void test(
    `a connection lost twice while ${cut} is a failure, without a third attempt`,
    NATIVE,
    () =>
      cutRun(async (run) => {
        const before = await arm(run, cut, 3);
        await assert.rejects(
          within(ASK[CONTROL_METHODS.OFFER](run)),
          (error) => !(error instanceof ControlError),
        );
        assert.equal(run.cuts.length, 1);
        assert.equal(
          run.seen().connections - before.connections,
          FRESH.includes(cut) ? 2 : 1,
        );
      }),
  );
}

void test(
  'a refused connection that reaches the seller twice is still one attempt of the buyer',
  NATIVE,
  () =>
    cutRun(async (run) => {
      const before = await arm(run, CONTROL_CUTS.DIAL, 3);
      await assert.rejects(within(ASK[CONTROL_METHODS.OFFER](run)));
      assert.equal(run.cuts.length, 1);
      assert.equal(run.seen().connections - before.connections, 2);
    }, true),
);

void test('a refusal with a reason is not asked again', NATIVE, () =>
  cutRun(async (run) => {
    const { params } = run.request;
    for (const [changed, code] of [
      [{ maxTokens: 1_000_000 }, CONTROL_CODES.POLICY],
      [
        {
          priceCeilings: { inputAtomicPerMtok: '1', outputAtomicPerMtok: '1' },
        },
        CONTROL_CODES.POLICY,
      ],
      [{ reasoning: REASONING_LEVELS.HIGH }, CONTROL_CODES.LEVEL],
      [{}, CONTROL_CODES.BUSY],
    ] as const) {
      if (code === CONTROL_CODES.BUSY) run.setReadiness({ busy: true });
      const { questions, connections } = run.seen();
      await assert.rejects(
        run.client.requestOffer({ ...params, ...changed }),
        (error) => error instanceof SellerRefusal && error.code === code,
      );
      assert.deepEqual(run.seen(), { questions: questions + 1, connections });
    }
  }),
);

void test(
  'a client replaces a lost connection once, not once per request',
  NATIVE,
  () =>
    cutRun(async (run) => {
      run.cuts.push(CONTROL_CUTS.ANSWERING);
      await within(run.client.getPresence());
      run.cuts.push(CONTROL_CUTS.ANSWERING);
      await assert.rejects(within(ASK[CONTROL_METHODS.OFFER](run)));
      assert.equal(run.seen().connections, 2);
    }),
);

const TOTAL_MS = 1000;
const transportTo = (run: Run) =>
  createControlTransport(
    run.buyer,
    run.seller.addr(),
    run.seller.id().toString(),
    { queryMs: TOTAL_MS },
  );

void test(
  'the second attempt gets only the time the first one left',
  NATIVE,
  () =>
    cutRun(async (run) => {
      const transport = transportTo(run);
      run.cuts.push(CONTROL_CUTS.LATE, CONTROL_CUTS.SILENT);
      const started = performance.now();
      await assert.rejects(within(transport.exchange(run.request)), {
        code: CONTROL_CODES.CANCELLED,
      });
      const elapsed = performance.now() - started;
      assert.deepEqual(run.cuts, []);
      assert.ok(elapsed < TOTAL_MS + CONTROL_CUT_LATE_MS, `${elapsed} ms`);
      await transport.close();
    }),
);

void test(
  'a question that ran out of time or was cancelled opens no other connection',
  NATIVE,
  () =>
    cutRun(async (run) => {
      const cancel = AbortSignal.timeout(100);
      for (const signal of [cancel, undefined]) {
        const transport = transportTo(run);
        const { questions } = await arm(run, CONTROL_CUTS.SILENT, 1);
        await assert.rejects(within(transport.exchange(run.request, signal)), {
          code: CONTROL_CODES.CANCELLED,
        });
        await transport.close();
        await transport.settled();
        assert.equal(run.seen().questions, questions + 1);
      }
    }),
);

void test(
  'a complete answer that is not valid is not asked again',
  NATIVE,
  () =>
    cutRun(async (run) => {
      const before = await arm(run, CONTROL_CUTS.INVALID, 1);
      await assert.rejects(
        within(ASK[CONTROL_METHODS.OFFER](run)),
        ControlError,
      );
      assert.deepEqual(run.cuts, []);
      assert.equal(run.seen().questions, before.questions + 1);
    }),
);

void test(
  'a cancelled question leaves nothing that keeps the next connection open',
  NATIVE,
  () =>
    cutRun(async (run) => {
      await run.client.close();
      const cancelled = transportTo(run);
      run.cuts.push(CONTROL_CUTS.SILENT);
      await assert.rejects(
        within(cancelled.exchange(run.request, AbortSignal.timeout(100))),
        { code: CONTROL_CODES.CANCELLED },
      );
      await cancelled.close();
      await cancelled.settled();
      const next = transportTo(run);
      await within(next.exchange(run.request));
      const connection = run.dialed().at(-1)!;
      assert.equal(connection.closeReason(), null);
      await next.close();
      assert.notEqual(connection.closeReason(), null);
    }),
);

void test(
  'a promo code whose first answer was lost still gives its discount, and is used once',
  NATIVE,
  () =>
    cutRun(async (run) => {
      const ledger = new PromoRedemptionLedger();
      run.context.promoLedger = ledger;
      const nonce = 'cd'.repeat(PROMO_CODE.nonceBytes);
      const promoCode = await signPromoCode(
        {
          version: PROMO_CODE.version,
          owner: run.context.owner,
          nonce,
          expiresAt: run.context.now() + 60_000,
          discountBps: 5000,
        },
        run.ownerSigner,
      );
      const transport = transportTo(run);
      const client = createBuyerControlClient(transport, {
        ...run.trust(),
        now: run.context.now,
        promoCode,
      });
      await within(client.getCatalog());
      const { questions } = await arm(run, CONTROL_CUTS.ANSWERING, 1);
      const { offer } = await within(client.requestOffer(run.request.params));
      assert.equal(run.seen().questions, questions + 2);
      assert.equal(offer.prices.inputAtomicPerMtok, '500000');
      assert.deepEqual(ledger.snapshot(), {
        [nonce]: run.buyer.id().toString(),
      });
      await client.close();
    }),
);
