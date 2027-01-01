import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import {
  channelCost,
  grossPrices,
  priceFor,
  ratesFor,
} from '@gyblos/gateway/managed-pricing';
import { StreamMeter } from '@gyblos/gateway/usage';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import { ENGINE_KINDS } from '@gyblos/protocol/constants';

import { freshSecret } from '../support/gateway-open';
import { browser } from './gateway-browser-fixture';
import { object } from './gateway-workerd-client';
import { api, migrate, startWorker } from './gateway-workerd-runtime';
import {
  attachBuyer,
  checkApprovals,
  checkStageLedger,
  fundLabAccount,
} from './managed-channel-audit';
import {
  checkActivity,
  checkBalance,
  stageKey,
} from './managed-channel-console';
import {
  activityCharge,
  usageReply,
  type Charge,
  type Reply,
} from './managed-channel-invoice';
import { packagedSession } from './managed-channel-packaged';
import { managedChannelPeer } from './managed-channel-peer';

function operator() {
  assert.ok(
    !process.stdin.isTTY,
    'Pipe only the GitHub account number from gh api user',
  );
  const value = readFileSync(0, 'utf8').trim();
  assert.ok(
    /^[1-9][0-9]{0,15}$/.test(value) && Number.isSafeInteger(Number(value)),
    'Missing GitHub account number',
  );
  return Number(value);
}

function route(
  alias: string,
  peer: Awaited<ReturnType<typeof managedChannelPeer>>,
) {
  const price = {
    ...peer.prices,
    alias,
    model: peer.model,
    maxInputTokens: 2048,
    maxOutputTokens: peer.maxTokens,
  };
  const slot = {
    id: 'managed-' + peer.seller,
    secret: freshSecret(),
    nativeCapacity: 1,
  };
  const listing = {
    seller: peer.seller,
    secret: slot.secret,
    models: [price],
    capacity: slot.nativeCapacity,
    transport: 'native',
  };
  const lines: Charge[] = [];
  return { peer, price, slot, listing, lines, model: 'managed/' + alias };
}

async function streamReply(response: Reply) {
  assert.equal(response.status, 200);
  const id = response.headers.get('x-request-id');
  assert.ok(id);
  const meter = new StreamMeter();
  const body = await response.text();
  assert.ok(!body.includes('gyblos_payment'));
  meter.add(body);
  assert.ok(meter.done && !meter.failed && meter.visible && meter.tokens);
  assert.ok(meter.tokens.input > 0 && meter.tokens.output > 0);
  return { id, counts: meter.tokens };
}

const initial = 100_000_000;
const invited = operator();
for (const discountOllama of [true, false])
  void test(
    'one operator switches between managed sellers with a cache discount on ' +
      (discountOllama ? 'Ollama' : 'vLLM'),
    { timeout: 540000 },
    async (t) => {
      assert.equal(process.env.GYBLOS_LAB_GATEWAY_READERS, '1');
      await using dir = await mkdtempDisposable(
        join(tmpdir(), 'isolated-gateway-'),
      );
      await using cleanup = new AsyncDisposableStack();
      const routes = [
        route(
          'qwen-vllm',
          await managedChannelPeer(
            t,
            discountOllama ? undefined : '2000000',
            1,
          ),
        ),
        route(
          'qwen-ollama',
          await managedChannelPeer(
            t,
            discountOllama ? '2000000' : undefined,
            1,
            ENGINE_KINDS.OLLAMA,
          ),
        ),
      ];
      assert.equal(
        new Set(routes.map((row) => row.peer.seller)).size,
        routes.length,
      );
      const site = await startWorker(dir.path, {
        invitees: [invited],
        buyers: routes.map((row) => row.listing),
      });
      const { edge } = site;
      cleanup.defer(() => edge.dispose());
      await migrate(edge, 'gateway', 'DB');
      const db = await edge.getD1Database('DB');
      const sellers: (ReturnType<typeof route> & {
        buyer: Awaited<ReturnType<typeof attachBuyer>>;
      })[] = [];
      for (const row of routes) {
        const buyer = await attachBuyer(edge, row.slot, row.peer, cleanup);
        sellers.push({ ...row, buyer });
      }
      const approved = (row: ReturnType<typeof route>) =>
        row.lines.reduce((total, line) => total + line.approved, 0n);
      await browser(dir.path, site, invited, async (page) => {
        const key = await stageKey(page, edge, invited);
        const listed = await object(await key.models());
        assert.ok(Array.isArray(listed.data));
        const models = listed.data.filter(record);
        assert.equal(models.length, sellers.length);
        for (const row of sellers) {
          const entry = models.find((item) => item.id === row.model);
          assert.equal(entry?.funding, 'credits');
          assert.equal(
            entry.cachedInputMicrosPerMillion,
            ratesFor(row.price).cachedInputMicrosPerMillion,
          );
          for (const [name, value] of Object.entries(ratesFor(row.price)))
            assert.equal(entry?.[name], value);
        }
        const ask = (
          row: ReturnType<typeof route>,
          operation: string,
          stream = false,
        ) =>
          edge.dispatchFetch(api + 'chat/completions', {
            headers: {
              ...key.headers,
              'Idempotency-Key': row.model + '-' + operation,
            },
            method: 'POST',
            body: JSON.stringify({
              model: row.model,
              messages: [
                {
                  role: 'user',
                  content:
                    'Context for the second example. '.repeat(40) +
                    'Repeat blue 200 times with spaces. No introduction.',
                },
              ],
              max_tokens: row.peer.maxTokens,
              ...(stream && {
                stream,
                stream_options: { include_usage: true },
              }),
            }),
          });
        const refused = await ask(sellers[0]!, 'empty');
        assert.equal(refused.status, 402);
        await refused.body?.cancel();
        assert.ok(
          sellers.every((row) => row.peer.snapshot().generations === 0),
        );
        await checkBalance(page, 0, []);
        await fundLabAccount(db, key.keyId, initial);
        const charges: Charge[] = [];
        await checkBalance(page, initial, charges);
        const channels = new Map<string, string>();
        for (const pass of [
          'original',
          'metered',
          'recovered',
          'rollback',
        ] as const) {
          const measured = pass === 'metered' || pass === 'recovered';
          for (const row of sellers) {
            const { peer, price, lines, model } = row;
            if (pass !== 'original')
              await peer.restart({
                cacheUsage: measured,
                reopenChannel: pass === 'recovered',
              });
            if (pass === 'recovered') {
              const replay = await ask(row, 'original');
              assert.equal(replay.status, 409);
              assert.ok(replay.headers.get('x-request-id') === lines[0]!.id);
              await replay.body?.cancel();
              assert.equal(peer.snapshot().generations, lines.length);
            }
            const streaming = pass === 'metered' || pass === 'rollback';
            const reply = await ask(row, pass, streaming);
            const result = streaming
              ? await streamReply(reply)
              : await usageReply(reply);
            const summary = await page.refresh();
            const line = activityCharge(summary, key.keyId, result, price);
            const state = peer.snapshot();
            assert.ok(state.channelId);
            if (pass === 'original') channels.set(model, state.channelId);
            assert.ok(channels.get(model) === state.channelId);
            const discount = discountOllama === (price.alias === 'qwen-ollama');
            assert.equal(
              price.cachedInputAtomicPerMtok,
              discount ? '2000000' : undefined,
            );
            const read = state.lastEngineReads;
            assert.ok(
              read !== undefined &&
                Number.isSafeInteger(read) &&
                read >= 0 &&
                read <= line.counts.input &&
                (pass === 'original' || read > 0),
              model + ' cache read missing during ' + pass,
            );
            assert.equal(
              line.counts.cachedInputTokens,
              discount || measured ? read : undefined,
            );
            const full = {
              input: line.counts.input,
              output: line.counts.output,
            };
            const net =
              8 * (full.input + full.output) - (discount ? 6 * read : 0);
            assert.equal(line.cost, Math.ceil((net * 10000) / 9450));
            assert.equal(line.approved, BigInt(Math.ceil((net * 104) / 100)));
            if (discount && read > 0) {
              assert.ok(line.cost < priceFor(price, full));
              assert.ok(line.approved < channelCost(price, full));
            } else {
              assert.equal(line.cost, priceFor(price, full));
              assert.equal(line.approved, channelCost(price, full));
            }
            assert.ok(charges.every((previous) => previous.id !== line.id));
            lines.push(line);
            charges.push(line);
            assert.equal(state.approvals, lines.length);
            assert.equal(state.generations, lines.length);
            assert.equal(state.peak, 1);
            assert.equal(state.reservedAtomic, '0');
            assert.equal(state.cumulativeAtomic, String(approved(row)));
            await checkBalance(page, initial, charges);
            t.diagnostic(
              JSON.stringify({
                model,
                pass,
                streaming,
                ...line.counts,
                engine: read,
                cost: line.cost,
                approved: String(line.approved),
              }),
            );
          }
          assert.equal(new Set(channels.values()).size, sellers.length);
        }
        assert.equal(charges.length, 8);
        assert.equal(
          charges.filter((line) => line.counts.cachedInputTokens !== undefined)
            .length,
          6,
        );
        await checkActivity(page, key.keyId, charges, sellers);
        await checkStageLedger(db, key.keyId, initial, charges);
        await assert.rejects(
          checkStageLedger(db, key.keyId, initial, [
            charges[1]!,
            charges[0]!,
            ...charges.slice(2),
          ]),
          assert.AssertionError,
        );
        for (const row of sellers) {
          const { peer, buyer, price, lines, model } = row;
          const channel = channels.get(model)!;
          await peer.restart();
          const recovered = await checkApprovals(
            db,
            buyer,
            peer,
            price,
            lines,
            t.signal,
          );
          const pairs = await peer.reconcileReceipts(
            channel,
            grossPrices(price),
            recovered,
          );
          assert.equal(pairs, lines.length);
          const amount = approved(row);
          await packagedSession(
            peer.portfolio,
            channel,
            amount,
            BUYER_CHANNEL_STATES.OPEN,
          );
          const settled = await peer.settle();
          assert.equal(settled.chargedAtomic, String(amount));
          assert.equal(settled.refundedAtomic, String(1000000n - amount));
          await packagedSession(
            peer.portfolio,
            channel,
            amount,
            BUYER_CHANNEL_STATES.CLOSED,
          );
          t.diagnostic(
            JSON.stringify({
              model,
              pairs,
              settled: settled.chargedAtomic,
              refund: settled.refundedAtomic,
              sellerUnits: settled.sellerUnits,
              feeUnits: settled.feeUnits,
              remainder: settled.remainder,
            }),
          );
        }
        await checkBalance(page, initial, charges);
        await key.revoke();
        await checkStageLedger(db, key.keyId, initial, charges);
        site.github.check();
      });
    },
  );
