import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { stoppableTurn } from '@gyblos/buyer/paid-stop';
import { GenerationSlots } from '@gyblos/core/generation-slots';
import { createBuyerSessionManager } from '@gyblos/node/buyer-session';
import { recountedMeter } from '@gyblos/node/free-meter';
import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import { openBatchBuyerBackend } from '@gyblos/payments-upto/batch-session';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';

import { blockTestMeter } from '../support/batch-block-product';
import { batchDeferred } from '../support/batch-deferred';
import { batchOfferFixture } from '../support/batch-iroh-offer';
import { batchLoopback } from '../support/batch-loopback';
import { sellerRegistryRig } from '../support/seller-session-registry';

const TOGETHER_MS = 10_000;
const chargeOf = (text: string) => (2 + text.length) * 8;

function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

async function stress(
  t: TestContext,
  {
    buyers,
    slots,
    rounds,
    seed,
    blocks,
    long = false,
    cutsConnections = false,
  }: {
    buyers: number;
    slots: number;
    rounds: number;
    seed: number;
    blocks: boolean;
    long?: boolean;
    cutsConnections?: boolean;
  },
) {
  const next = random(seed);
  t.mock.method(Date, 'now', () => 1_800_000_000_000);
  t.mock.method(globalThis, 'fetch', () =>
    Promise.reject(new Error('External RPC forbidden')),
  );
  const rig = await sellerRegistryRig(buyers, {
    depositAtomic: '50000',
    buyerCount: buyers,
    prepareOpenings: !blocks,
  });
  t.after(rig.dispose);
  const registry = await rig.open();
  t.after(registry.dispose);
  const offers = await Promise.all(
    rig.buyers.map((row) =>
      batchOfferFixture(row.terms, rig.vm.seller, rig.now),
    ),
  );
  const live = offers[0]!.live;
  const limit = new GenerationSlots(slots);
  let running = 0;
  let most = 0;
  const together = batchDeferred<void>();
  live.reserve = () => {
    const place = limit.take();
    if (!place) return undefined;
    return {
      engine: live.engine,
      readiness: () => ({ ...live.readiness(), busy: false }),
      release: place.free,
    };
  };
  if (blocks) live.meter = recountedMeter(blockTestMeter);
  offers[0]!.generate(async (input) => {
    running++;
    most = Math.max(most, running);
    if (most > 1) together.resolve();
    try {
      if (asking && buyers > 1)
        await Promise.race([
          together.promise,
          delay(TOGETHER_MS, undefined, { ref: false }),
        ]);
      const prompt = JSON.stringify(input.messages ?? input.prompt);
      const text = /<([^>]+)>/.exec(prompt)![1]!;
      const mode = /mode=(\w+)/.exec(prompt)![1]!;
      let sent = 0;
      for (const character of text) {
        if (mode !== 'stubborn') input.signal?.throwIfAborted();
        await delay(next() * (long ? 2 : 6));
        await input.onText?.(character);
        sent++;
        if (mode === 'fails' && sent === 5) throw new Error('engine broke');
      }
      return {
        text,
        finishReason: ENGINE_DONE_REASONS.STOP,
        usage: {
          inputTokens: 2,
          outputTokens: text.length,
          totalDurationNs: 0,
          loadDurationNs: 0,
          inputDurationNs: 0,
          outputDurationNs: 0,
        },
      };
    } finally {
      running--;
    }
  });
  const { terms } = rig.buyers[0]!;
  const seller = await startSellerSessionHost({
    registry,
    description: terms,
    owner: terms.owner,
    nodeId: terms.sellerNodeId,
    now: rig.now,
    maxOperations: Math.max(2, slots * 2),
    offers: () => [live],
  });
  t.after(seller.close);
  const never = new AbortController().signal;
  let asking = false;
  const tally: Record<string, number> = {};
  const count = (name: string) => {
    tally[name] = (tally[name] ?? 0) + 1;
  };
  const people = [];
  for (const [index, row] of rig.buyers.entries()) {
    await row.buyer.dispose();
    const reset = { now: () => {} };
    const wire = await batchLoopback(
      {
        ...seller.service,
        async exchange(request, ...rest) {
          if (cutsConnections && asking && next() < 0.2 && most > 1) {
            count(`connection cut at ${request.method}`);
            reset.now();
            throw new Error('Synthetic cut connection');
          }
          return seller.service.exchange(request, ...rest);
        },
      },
      row.terms,
      blocks ? 'alpn' : false,
    );
    reset.now = wire.reset;
    t.after(wire.close);
    const backend = openBatchBuyerBackend({
      ...rig.options,
      paths: row.paths,
      payer: row.payer,
    });
    const turns = new Map<string, ReturnType<typeof stoppableTurn>>();
    const asked = new Set<string>();
    const manager = createBuyerSessionManager({
      stopping: (id) => {
        asked.add(id);
        return turns.get(id)?.stopping;
      },
      transport: {
        beforeExecute: ({ quote }) =>
          turns.get(quote.offer.requestId)?.dispatched(),
      },
      endpoint: wire.endpoint,
      destination: () => wire.destination,
      policy: {
        depositAtomic: '50000',
        lifetimeMs: 3_600_000,
        withdrawDelaySeconds: 900,
      },
      backend: async () => backend,
      inspect: backend.inspect,
      meter: blocks ? blockTestMeter : offers[index]!.meter,
      openingSupportsBlocks: blocks,
      now: rig.now,
      unresolved: async () => false,
      verify: async () => {},
    });
    t.after(manager.close);
    let sequence = 0;
    people.push({
      manager,
      backend,
      missed: () => [...asked].filter((id) => !turns.has(id)).length,
      peer: row.terms.buyerNodeId,
      expected: 0,
      allowance: 0,
      async ask(
        text: string,
        mode: string,
        signal: AbortSignal,
        onDelta?: (text: string) => Promise<void>,
      ) {
        sequence++;
        const own = stoppableTurn(signal);
        const quote = await offers[index]!.quote(
          sequence,
          long ? { maxTokens: 128, maxAtomic: '1100' } : {},
        );
        turns.set(quote.offer.requestId, own);
        return manager.execute(
          quote,
          {
            ...offers[index]!.input,
            ...(long ? { maxTokens: 128 } : {}),
            messages: [
              {
                role: FREE_CHAT_ROLES.USER,
                content: `<${text}> mode=${mode} n=${sequence}`,
              },
            ],
          },
          own.work,
          onDelta,
        );
      },
    });
  }
  const letters = 'abcdefghijklmnop';
  const textFor = (buyer: number, round: number) => {
    const letter = letters[buyer]!;
    const digit = String(round % 10);
    if (long)
      return `${letter}${digit} `.repeat(30 + Math.floor(next() * 12)).trim();
    return [
      `${letter}${digit} ${letter}${digit}`,
      `${letter}${digit} ${letter} ${letter}${digit}`,
      `${letter}${letter} ${digit}${digit} ${letter}${letter}`,
    ][Math.floor(next() * 3)]!;
  };
  for (const [buyer, person] of people.entries()) {
    const text = textFor(buyer, 0);
    assert.equal((await person.ask(text, 'ok', never)).value.text, text);
    person.expected += chargeOf(text);
  }
  asking = true;
  for (let round = 1; round <= rounds; round++)
    await Promise.all(
      people.map(async (person, buyer) => {
        const text = textFor(buyer, round);
        const chance = next();
        const mode =
          chance < 0.12 ? 'fails' : chance < 0.25 ? 'stubborn' : 'ok';
        const stop = new AbortController();
        const cuts = next() < 0.3 && round > 1;
        await person.manager.unresolved().catch(() => {});
        const timer = cuts
          ? setTimeout(() => stop.abort(), next() * (long ? 300 : 70))
          : undefined;
        let shown = '';
        const asked = person.ask(text, mode, stop.signal, async (delta) => {
          shown += delta;
        });
        const twice =
          !long && next() < 0.3
            ? person.ask(text, 'ok', never).then(
                ({ value }) => {
                  assert.equal(value.text, text);
                  person.expected += chargeOf(text);
                  count('twice answered');
                },
                (error: { code?: string }) => {
                  count(`twice ${error.code}`);
                },
              )
            : undefined;
        try {
          const { value } = await asked;
          assert.ok(
            text.startsWith(value.text),
            `${value.text} is not of ${text}`,
          );
          assert.ok(text.startsWith(shown), `${shown} is not of ${text}`);
          if (!stop.signal.aborted) assert.equal(value.text, text);
          person.expected += chargeOf(value.text);
          count(value.text === text ? 'answered' : 'answered in part');
        } catch (error) {
          if ((error as { code?: string }).code === 'ERR_ASSERTION')
            throw error;
          assert.ok(text.startsWith(shown), `${shown} is not of ${text}`);
          if (shown) person.allowance += chargeOf(shown);
          if (long && shown) {
            const sold = await registry.backend(person.peer).inspect();
            t.diagnostic(
              `cut buyer ${buyer} round ${round} ${mode} ${(error as { code?: string }).code}: shown ${shown.length} of ${text.length}, charged so far ${Number(sold!.snapshot.cumulativeAtomic) - person.expected}`,
            );
          }
          count(
            `${mode}${cuts ? ' cut' : ''} ${(error as { code?: string }).code ?? (error as Error).name}`,
          );
        } finally {
          clearTimeout(timer);
          await twice;
        }
      }),
    );
  asking = false;
  for (const [buyer, person] of people.entries()) {
    const deadline = performance.now() + 20_000;
    for (;;) {
      const text = textFor(buyer, 9);
      try {
        assert.equal((await person.ask(text, 'ok', never)).value.text, text);
        person.expected += chargeOf(text);
        break;
      } catch (error) {
        const { code } = error as { code?: string };
        count(`last ${code}`);
        if (code === 'ERR_ASSERTION' || performance.now() > deadline)
          throw error;
        await person.manager.unresolved().catch(() => {});
        await delay(50);
      }
    }
  }
  t.diagnostic(JSON.stringify({ most, tally }));
  const rows = [];
  for (const person of people) {
    const sold = await registry.backend(person.peer).inspect();
    const bought = await person.backend.inspect();
    rows.push({
      seller: Number(sold!.snapshot.cumulativeAtomic),
      buyer: Number(bought!.snapshot.cumulativeAtomic),
      reserved: sold!.snapshot.reservedAtomic,
      expected: person.expected,
      allowance: person.allowance,
    });
  }
  t.diagnostic(JSON.stringify(rows));
  assert.ok(people.every((person) => person.missed() === 0));
  for (const row of rows) {
    assert.equal(row.seller, row.buyer, 'both journals agree');
    assert.equal(row.reserved, '0');
    assert.ok(row.seller >= row.expected, 'the seller lost a charge');
    assert.ok(
      row.seller <= row.expected + row.allowance,
      'a buyer paid for more than it was shown',
    );
  }
  assert.ok(most <= slots, 'more answers than slots');
  if (buyers > 1) assert.ok(most > 1, 'nothing ran at once');
}

for (const seed of [11, 29])
  for (const blocks of [false, true])
    void test(`money stays with its buyer (${blocks ? 'parts' : 'whole'}, seed ${seed})`, async (t) => {
      await stress(t, { buyers: 6, slots: 4, rounds: 12, seed, blocks });
    });

for (const seed of [5, 71])
  void test(`answers charged in parts and cut midway stay with their buyer (seed ${seed})`, async (t) => {
    await stress(t, {
      buyers: 6,
      slots: 3,
      rounds: 10,
      seed,
      blocks: true,
      long: true,
    });
  });

void test('one buyer alone', async (t) => {
  await stress(t, {
    buyers: 1,
    slots: 1,
    rounds: 40,
    seed: 5,
    blocks: true,
    long: true,
  });
});

for (const seed of [3, 41])
  void test(`connections cut midway lose no charge (seed ${seed})`, async (t) => {
    await stress(t, {
      buyers: 4,
      slots: 3,
      rounds: 10,
      seed,
      blocks: false,
      cutsConnections: true,
    });
  });
