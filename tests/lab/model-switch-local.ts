import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chargeV2 } from '@gyblos/core/pricing-v2';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import {
  DIAGNOSTIC_STEP_CODES,
  REQUEST_TIMING_PHASES,
} from '@gyblos/runtime/constants';
import {
  createRequestTimer,
  runWithRequestTimer,
} from '@gyblos/runtime/request-timing';
import { TRANSPORT_ROUTES } from '@gyblos/transport-iroh/constants';

import { switchSession } from './model-switch-session';

interface Turn {
  model: string;
  channel: string;
  opened: boolean;
  openMs: number;
  firstTextMs: number;
  totalMs: number;
  available: bigint;
  charge: bigint;
  cumulative: bigint;
}

function checkSwitch(rows: Turn[], deposit: bigint) {
  const [a, b, again] = rows;
  assert.ok(a && b && again && rows.length === 3);
  assert.ok(a.model !== b.model && a.model === again.model);
  assert.ok(
    a.channel &&
      b.channel &&
      a.channel !== b.channel &&
      a.channel === again.channel,
  );
  assert.deepEqual(
    rows.map((row) => row.opened),
    [true, true, false],
  );
  for (const row of [a, b]) assert.equal(row.charge, row.cumulative);
  assert.equal(again.cumulative, a.charge + again.charge);
  assert.deepEqual(
    rows.map((row) => row.available),
    [deposit, 0n, 0n],
  );
  for (const row of rows) {
    assert.ok(row.openMs >= 0 && row.openMs <= row.firstTextMs);
    assert.ok(row.firstTextMs >= 0 && row.firstTextMs <= row.totalMs);
    assert.ok(row.charge > 0n && row.cumulative <= deposit);
  }
}

void test('the switch proof rejects a replacement channel, third deposit or lost charge on return', () => {
  const a = {
    model: 'a',
    channel: 'first',
    opened: true,
    openMs: 0,
    firstTextMs: 10,
    totalMs: 20,
    available: 100n,
    charge: 4n,
    cumulative: 4n,
  };
  const b = { ...a, model: 'b', channel: 'second', available: 0n };
  const again = { ...a, opened: false, available: 0n, cumulative: 8n };
  checkSwitch([a, b, again], 100n);
  for (const fault of [
    { channel: 'replacement' },
    { opened: true },
    { openMs: 11 },
    { cumulative: 4n },
    { available: 100n },
    { firstTextMs: 21 },
  ])
    assert.throws(() => checkSwitch([a, b, { ...again, ...fault }], 100n));
});

void test(
  'a buyer switches local models A to B to A with two deposits and reuses the first channel',
  { timeout: 280000 },
  async (t) => {
    const session = await switchSession(t);
    const { a, b, pool, meter, deposit } = session;
    assert.equal(await session.available(), 2n * deposit);
    const rows: Turn[] = [];
    for (const peer of [a, b, a]) {
      const input = {
        messages: [
          { role: FREE_CHAT_ROLES.USER, content: 'Say blue three times.' },
        ],
        maxTokens: 12,
      };
      const quote = await peer.quote(rows.length + 1, input.maxTokens);
      const before = peer.seller.snapshot().channelId;
      let streamed = '';
      const timer = createRequestTimer();
      timer.route(TRANSPORT_ROUTES.DIRECT);
      const result = await runWithRequestTimer(timer, () =>
        pool.execute(quote, input, t.signal, async (text, reasoning) => {
          if (!reasoning) streamed += text;
        }),
      );
      const timing = timer.seal(DIAGNOSTIC_STEP_CODES.OK);
      assert.ok(timing && timing.firstTextMs !== undefined);
      const opens = timing.steps.filter(
        (step) => step.phase === REQUEST_TIMING_PHASES.CHANNEL_OPEN,
      );
      assert.equal(opens.length, 1);
      assert.ok(streamed.trim() && streamed === result.value.text);
      const { inputTokens, outputTokens } = result.value.usage;
      if (peer === a) {
        assert.equal(inputTokens, meter.chat(input.messages));
        assert.equal(outputTokens, meter.count(streamed));
      }
      const charge = chargeV2(
        { input: inputTokens, output: outputTokens },
        peer.prices,
      );
      assert.equal(result.approval.approvedAtomic, String(charge));
      const buyer = session.buyer(peer.terms.sellerNodeId);
      const channel = buyer.snapshot().channelId;
      assert.ok(channel);
      for (const side of [buyer, peer.seller]) {
        const snapshot = side.snapshot();
        assert.equal(snapshot.channelId, channel);
        assert.equal(
          snapshot.cumulativeAtomic,
          result.approval.cumulativeAtomic,
        );
        assert.equal(snapshot.reservedAtomic, '0');
      }
      const turn = {
        model: peer.name,
        opened: before !== channel,
        openMs: opens[0]!.durationMs,
        firstTextMs: timing.firstTextMs,
        totalMs: timing.totalMs,
      };
      const available = await session.available();
      const cumulative = BigInt(result.approval.cumulativeAtomic);
      rows.push({ ...turn, channel, available, charge, cumulative });
      t.diagnostic(
        JSON.stringify({
          ...turn,
          inputTokens,
          outputTokens,
          availableAtomic: String(available),
          chargedAtomic: String(charge),
          cumulativeAtomic: String(cumulative),
        }),
      );
    }
    checkSwitch(rows, deposit);
    const total = rows.reduce((sum, row) => sum + row.charge, 0n);
    const { balance, paid, fees, residual } = await session.settle(total);
    t.diagnostic(
      JSON.stringify({
        buyerAtomic: String(balance),
        sellerAtomic: String(paid),
        feesAtomic: String(fees),
        programAtomic: String(residual),
      }),
    );
  },
);
