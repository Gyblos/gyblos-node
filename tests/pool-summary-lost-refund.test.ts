import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';

import { multisellerLoopback } from './support/multiseller-session';

type Pair = Awaited<ReturnType<typeof multisellerLoopback>>;

async function closed(f: Pair, index: 0 | 1, signal: AbortSignal) {
  const { sellerNodeId } = [f.a, f.b][index]!.terms;
  const buyer = createBuyerSessionPool(f.options);
  const { settlement } = await buyer.closeChannel(sellerNodeId, signal);
  await buyer.close();
  assert.ok(settlement?.refundedAtomic);
  return { sellerNodeId, ...settlement };
}

async function loseRefund(f: Pair, sellerNodeId: string) {
  const { state } = batchPoolChannelPaths(f.paths, sellerNodeId);
  const journal = JSON.parse(await readFile(state, 'utf8'));
  Object.assign(journal.settlement, { refundedAtomic: null, refundLost: true });
  await writeFile(state, JSON.stringify(journal));
  const catalog = JSON.parse(await readFile(f.paths.state, 'utf8'));
  for (const entry of catalog.entries)
    if (entry.terms.sellerNodeId === sellerNodeId) entry.refundedAtomic = '0';
  await writeFile(f.paths.state, JSON.stringify(catalog));
}

for (const lost of [[0], [1], [0, 1]] as const)
  void test(`a summary of two channels ${lost.length === 2 ? 'that both lost their refund says so' : `gives the refund that did return when the ${lost[0] ? 'second' : 'first'} one was lost`}`, async (t) => {
    const f = await multisellerLoopback();
    t.after(f.close);
    const { signal } = new AbortController();
    const asking = createBuyerSessionPool(f.options);
    for (const [index, offer] of f.offers.entries())
      await asking.execute(await offer.quote(index + 1), offer.input, signal);
    await asking.close();
    const both = [await closed(f, 0, signal), await closed(f, 1, signal)];
    for (const index of lost) await loseRefund(f, both[index]!.sellerNodeId);
    const buyer = createBuyerSessionPool(f.options);
    t.after(buyer.close);
    const kept = both.filter((_, index) => !lost.some((at) => at === index));
    assert.deepEqual(await buyer.settle(signal), {
      chargedAtomic: String(
        both.reduce((sum, row) => sum + BigInt(row.chargedAtomic), 0n),
      ),
      ...(kept[0]
        ? { refundedAtomic: kept[0].refundedAtomic }
        : { refundedAtomic: null, refundLost: true }),
    });
  });
