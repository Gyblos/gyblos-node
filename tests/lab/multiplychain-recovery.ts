import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import {
  createPaidBuyerReceipt,
  createPaidSellerReceipt,
  type PaidSellerReceiptInput,
} from '@gyblos/core/receipts';
import {
  openReceiptStore,
  type BuyerReceiptEvidence,
  type ReceiptStoreOptions,
} from '@gyblos/node/receipts';
import {
  ENGINE_KINDS,
  P2P_ROLES,
  RECEIPT_VERDICTS,
} from '@gyblos/protocol/constants';
import { RECEIPT_V2 } from '@gyblos/protocol/receipt-v2';

import { peerIdentity } from '../support/https-peer';

export interface BenchmarkSample {
  requestId: string;
  input: number;
  output: number;
  approved: bigint;
}

const budget = 20000n;

export function remainingBudget(approved: bigint) {
  assert.ok(approved >= 0n && approved < budget);
  return String(budget - approved);
}

export async function checkRecoveredReceipts(
  options: ReceiptStoreOptions,
  channel: string,
  samples: readonly BenchmarkSample[],
) {
  const pending = await openReceiptStore(options).listPending();
  assert.ok(samples.length > 0);
  assert.equal(pending.length, samples.length);
  const byId = new Map(
    pending.map(({ receipt }) => [receipt.seller.record.requestId, receipt]),
  );
  let total = 0n;
  for (const sample of samples) {
    const pair = byId.get(sample.requestId);
    assert.ok(pair);
    byId.delete(sample.requestId);
    const seller = pair.seller.record;
    const buyer = pair.buyer?.record;
    assert.ok(seller.version === RECEIPT_V2.version);
    assert.ok(buyer?.version === RECEIPT_V2.version);
    assert.equal(buyer.verdict, RECEIPT_VERDICTS.AGREED);
    assert.equal(buyer.disputed.length, 0);
    assert.equal(seller.channel.channelId, channel);
    assert.equal(seller.channel.baseAtomic, String(total));
    assert.equal(seller.amountAtomic, String(sample.approved));
    assert.equal(seller.usage.inputTokens, sample.input);
    assert.equal(seller.usage.outputTokens, sample.output);
    assert.equal(buyer.observed.inputTokens, sample.input);
    assert.equal(buyer.observed.outputTokens, sample.output);
    total += sample.approved;
    assert.ok(sample.approved > 0n && total <= budget);
    assert.equal(seller.channel.cumulativeAtomic, String(total));
  }
  assert.equal(byId.size, 0);
  return pending.length;
}

export async function benchmarkReceipts() {
  const caller = randomBytes(32);
  const seller = randomBytes(32);
  const buyerIdentity = await peerIdentity(caller);
  const sellerIdentity = await peerIdentity(seller);
  const purchases: BuyerReceiptEvidence[] = [];
  const sales: PaidSellerReceiptInput[] = [];
  return {
    identities: { caller: [...caller], seller: [...seller] },
    receipts: {
      engineKind: ENGINE_KINDS.OPENAI,
      publisher: {
        publish(input: PaidSellerReceiptInput) {
          sales.push(input);
        },
      },
    },
    receipt(input: BuyerReceiptEvidence) {
      purchases.push(input);
    },
    async store(home: string, samples: readonly BenchmarkSample[]) {
      const options = {
        role: P2P_ROLES.BUYER,
        environment: { GYBLOS_HOME: home },
        nodeId: buyerIdentity.nodeId,
      };
      const store = openReceiptStore(options);
      assert.equal(sales.length, samples.length);
      assert.equal(purchases.length, samples.length);
      for (const [i, sample] of samples.entries()) {
        const sale = sales[i]!;
        const purchase = purchases[i]!;
        assert.equal(sale.record.requestId, sample.requestId);
        assert.equal(purchase.context.requestId, sample.requestId);
        assert.equal(sale.record.sellerNodeId, sellerIdentity.nodeId);
        assert.equal(purchase.context.buyerNodeId, buyerIdentity.nodeId);
        const signed = await createPaidSellerReceipt(
          sale,
          sellerIdentity.signer,
        );
        const pair = await createPaidBuyerReceipt(
          { seller: signed.seller, ...purchase },
          buyerIdentity.signer,
        );
        await store.put(pair);
      }
      return options;
    },
  };
}
