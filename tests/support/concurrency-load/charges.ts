import type { StoredReceipt } from '@gyblos/node/receipts';

import type { EngineCall } from './engine-stream';
import { missing } from './report';
import type { LoadAnswer } from './stream-ask';

export interface SellerCharge {
  buyerNodeId: string;
  channelId: string;
  inputTokens: number;
  outputTokens: number;
  amountAtomic: string;
  baseAtomic: string;
  cumulativeAtomic: string;
}

export interface ChargeEvidence {
  answers: readonly LoadAnswer[];
  calls: readonly EngineCall[];
  buyerNodeIds: readonly string[];
  paid: (buyer: number) => boolean;
  charges: readonly SellerCharge[];
}

export function sellerCharges(receipts: readonly StoredReceipt[]) {
  return receipts.flatMap(({ receipt }): SellerCharge[] => {
    const { record } = receipt.seller;
    if (!('channel' in record) || record.amountAtomic === '0') return [];
    return [
      {
        buyerNodeId: record.buyerNodeId,
        channelId: record.channel.channelId,
        inputTokens: record.usage.inputTokens,
        outputTokens: record.usage.outputTokens,
        amountAtomic: record.amountAtomic,
        baseAtomic: record.channel.baseAtomic,
        cumulativeAtomic: record.channel.cumulativeAtomic,
      },
    ];
  });
}

function chainBroken(charges: readonly SellerCharge[]) {
  return [...new Set(charges.map((charge) => charge.channelId))].some((id) => {
    let total = 0n;
    return charges
      .filter((charge) => charge.channelId === id)
      .sort((left, right) =>
        Number(BigInt(left.baseAtomic) - BigInt(right.baseAtomic)),
      )
      .some((charge) => {
        const joined = BigInt(charge.baseAtomic) === total;
        total += BigInt(charge.amountAtomic);
        return !joined || BigInt(charge.cumulativeAtomic) !== total;
      });
  });
}

const chargeRow = (charge: SellerCharge) =>
  [
    charge.inputTokens,
    charge.outputTokens,
    charge.amountAtomic,
    charge.cumulativeAtomic,
  ].join('/');

export function chargeChecks(evidence: ChargeEvidence) {
  const good = evidence.answers.filter((answer) => answer.error === null);
  const goodTags = new Set(good.map((answer) => answer.tag));
  const callTags = evidence.calls.flatMap((call) => call.tag ?? []);
  const refusedTags = new Set(
    evidence.answers
      .map((answer) => answer.tag)
      .filter((tag) => !goodTags.has(tag)),
  );
  const strangers = evidence.charges.filter(
    (charge) => !evidence.buyerNodeIds.includes(charge.buyerNodeId),
  );
  const buyers = evidence.buyerNodeIds.map((nodeId, buyer) => {
    const charges = evidence.charges.filter(
      (charge) => charge.buyerNodeId === nodeId,
    );
    const charged = charges.map(chargeRow);
    const answered = good
      .filter((answer) => answer.buyer === buyer && evidence.paid(buyer))
      .map((answer) =>
        [
          answer.inputTokens,
          answer.outputTokens,
          answer.approvedAtomic ?? 'none',
          answer.cumulativeAtomic ?? 'none',
        ].join('/'),
      );
    const named = (rows: string[]) =>
      rows.map((row) => `buyer ${buyer}: ${row}`);
    return {
      lost: named(missing(answered, charged)),
      extra: named(missing(charged, answered)),
      broken: chainBroken(charges) ? [`buyer ${buyer}`] : [],
    };
  });
  return {
    refusedButServed: [...refusedTags].filter((tag) => callTags.includes(tag)),
    servedTwice: [
      ...new Set(
        callTags.filter((tag, index) => callTags.indexOf(tag) !== index),
      ),
    ],
    chargesLost: buyers.flatMap((row) => row.lost),
    chargesWithoutAnswer: [
      ...buyers.flatMap((row) => row.extra),
      ...strangers.map((charge) => `unknown buyer: ${chargeRow(charge)}`),
    ],
    brokenChannels: buyers.flatMap((row) => row.broken),
  };
}
