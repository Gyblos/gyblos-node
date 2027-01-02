import assert from 'node:assert/strict';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import type { Endpoint } from '@number0/iroh';

import {
  createBuyerReceiptRuntime,
  createSellerReceiptRuntime,
  listReceipts,
  openReceiptStore,
  type BuyerReceiptEvidence,
} from '@gyblos/node/receipts';
import {
  P2P_ROLES,
  RECEIPT_OUTCOMES,
  RECEIPT_VERDICTS,
  type EngineKind,
} from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';
import { verifyReceiptByVersion } from '@gyblos/protocol/receipt';
import { receiptIntervals } from '@gyblos/protocol/receipt-v3';

import { nodeSigner } from '../support/free-receipts';

interface Line {
  id: string;
  approved: bigint;
  cumulativeAtomic: string;
  depositAtomic: string;
  counts: { input: number; output: number; cachedInputTokens?: number };
}

export function managedReceipts(
  resources: AsyncDisposableStack,
  root: string,
  terms: PaymentSessionTerms,
  seller: () => Endpoint,
  caller: Endpoint,
  slots: number,
  engineKind: EngineKind,
) {
  const environment = { GYBLOS_HOME: join(root, 'bilateral') };
  const sellerHome = {
    environment,
    role: P2P_ROLES.SELLER,
    nodeId: terms.sellerNodeId,
  };
  const buyerHome = {
    environment,
    role: P2P_ROLES.BUYER,
    nodeId: terms.buyerNodeId,
  };
  const sales = createSellerReceiptRuntime({
    nodeId: terms.sellerNodeId,
    store: openReceiptStore(sellerHome),
    signer: (bytes) => nodeSigner(seller())(bytes),
    slots,
  });
  resources.defer(() => sales.close());
  const purchases = createBuyerReceiptRuntime({
    endpoint: caller,
    store: openReceiptStore(buyerHome),
    signer: nodeSigner(caller),
    slots,
  });
  resources.defer(() => purchases.close());
  async function drained() {
    await purchases.settled();
    await sales.settled();
  }
  const executions = new Map<string, { id: string; digest: string }>();
  return {
    bind(line: string, id: string, digest: string) {
      assert.ok(!executions.has(line));
      executions.set(line, { id, digest });
    },
    service: sales.service,
    drained,
    selling: () => ({
      engineKind,
      publisher: sales.paidPublisher,
    }),
    buying: (input: BuyerReceiptEvidence) =>
      purchases.exchange(seller().addr(), input),
    async reconcile(
      channel: string,
      prices: TokenPricesV2,
      lines: readonly Line[],
    ) {
      await drained();
      const [left, right] = await Promise.all([
        listReceipts(buyerHome),
        listReceipts(sellerHome),
      ]);
      assert.equal(executions.size, lines.length);
      assert.equal(left.length, lines.length);
      assert.equal(right.length, lines.length);
      const remaining = new Map(
        left.map(({ receipt }) => [receipt.seller.record.requestId, receipt]),
      );
      const other = new Map(
        right.map(({ receipt }) => [receipt.seller.record.requestId, receipt]),
      );
      const ranges: [bigint, bigint][] = [];
      for (const line of lines) {
        const link = executions.get(line.id);
        assert.ok(link);
        const saved = remaining.get(link.id);
        assert.ok(saved);
        assert.ok(remaining.delete(link.id));
        assert.ok(
          isDeepStrictEqual(saved, other.get(link.id)),
          'Unmatched receipt pair',
        );
        const { seller: signed, buyer } = await verifyReceiptByVersion(saved);
        const record = signed.record;
        assert.ok('channel' in record && buyer);
        assert.equal(record.requestDigest, link.digest);
        assert.equal(record.engineKind, engineKind);
        assert.equal(record.sellerNodeId, terms.sellerNodeId);
        assert.equal(record.buyerNodeId, terms.buyerNodeId);
        assert.equal(record.owner, terms.owner);
        assert.equal(record.channel.channelId, channel);
        assert.equal(record.channel.payer, terms.buyer);
        assert.equal(record.channel.cumulativeAtomic, line.cumulativeAtomic);
        assert.equal(terms.depositAtomic, line.depositAtomic);
        assert.equal(record.outcome, RECEIPT_OUTCOMES.COMPLETED);
        assert.equal(record.amountAtomic, String(line.approved));
        assert.equal(record.pricing.network, terms.network);
        assert.equal(record.pricing.asset, terms.mint);
        assert.deepEqual(record.pricing.prices, prices);
        assert.equal(record.usage.inputTokens, line.counts.input);
        assert.equal(record.usage.outputTokens, line.counts.output);
        assert.equal(
          record.usage.cachedInputTokens,
          line.counts.cachedInputTokens,
        );
        assert.equal(buyer.record.verdict, RECEIPT_VERDICTS.AGREED);
        assert.equal(buyer.record.disputed.length, 0);
        assert.equal(buyer.record.observed.inputTokens, line.counts.input);
        assert.equal(buyer.record.observed.outputTokens, line.counts.output);
        let amount = 0n;
        for (const { baseAtomic, cumulativeAtomic } of receiptIntervals(
          record.channel,
        )) {
          const start = BigInt(baseAtomic);
          const end = BigInt(cumulativeAtomic);
          amount += end - start;
          ranges.push([start, end]);
        }
        assert.equal(amount, line.approved);
      }
      let cursor = 0n;
      for (const [start, end] of ranges.sort(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0,
      )) {
        assert.equal(start, cursor);
        assert.ok(end > start);
        cursor = end;
      }
      assert.equal(
        cursor,
        lines.reduce((total, line) => total + line.approved, 0n),
      );
      return left.length;
    },
  };
}
