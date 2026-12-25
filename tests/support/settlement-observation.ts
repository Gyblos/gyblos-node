import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { getBase58Decoder, getBase58Encoder, isSignature } from '@solana/kit';

import { createBuyerObservationRpc } from '@gyblos/payments-upto';
import {
  batchSessionObserver,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { settlementShares } from '@gyblos/protocol/payment-binding';
import type { SessionSettlement } from '@gyblos/protocol/payment-session';

const rpcUrl = 'http://127.0.0.1:9';

function syntheticSignature(...parts: string[]) {
  return getBase58Decoder().decode(
    createHash('sha512').update(JSON.stringify(parts)).digest(),
  );
}

export async function observedSettlement(
  paths: Parameters<typeof batchSessionObserver>[0]['paths'],
  settlement: SessionSettlement | undefined,
  onLaterReceipt?: () => void,
) {
  if (!settlement) return undefined;
  const history = await settlementHistory(paths, settlement, onLaterReceipt);
  if (!history) return undefined;
  const { terms, closed, fetcher } = history;
  const rpc = createBuyerObservationRpc(rpcUrl, fetcher);
  const observed = await batchSessionObserver({
    paths,
    terms,
    rpcUrl,
    rpc,
  }).settlement(settlement.channelId);
  assert.deepEqual(observed, {
    ...settlement,
    transaction: closed,
  });
  return observed;
}

export async function settlementHistory(
  paths: Parameters<typeof batchSessionObserver>[0]['paths'],
  settlement: SessionSettlement,
  onLaterReceipt?: () => void,
) {
  const { channelId, chargedAtomic, refundedAtomic, transaction } = settlement;
  assert.ok(transaction);
  const stored = await inspectBatchSession(paths);
  if (stored?.snapshot.channelId !== channelId) return undefined;
  const opened = syntheticSignature(channelId, 'open');
  const closed = isSignature(transaction)
    ? transaction
    : syntheticSignature(channelId, 'close', transaction);
  const later = syntheticSignature(channelId, 'later');
  const { terms } = stored;
  const journal = JSON.parse(await readFile(paths.state, 'utf8'));
  const deposit = Buffer.from(journal.opening.deposit.transaction, 'base64');
  assert.equal(deposit[0], 2);
  deposit.set(getBase58Encoder().encode(opened), 1);
  const shares = settlementShares(chargedAtomic, terms.protocolFeeBps);
  const balance = (owner: string, amount: string) => ({
    mint: terms.mint,
    owner,
    uiTokenAmount: { amount },
  });
  const escrow = balance(
    channelId,
    String(BigInt(chargedAtomic) + BigInt(refundedAtomic)),
  );
  const paid = [
    balance(terms.buyer, refundedAtomic),
    balance(terms.payTo, shares.sellerAtomic),
    balance(terms.treasury, shares.feeAtomic),
  ];
  const fetcher = async (_url: string, init: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init.body));
    function result() {
      switch (method) {
        case 'getGenesisHash':
          return terms.network.split(':')[1];
        case 'getEpochInfo':
          return { absoluteSlot: 10, blockHeight: 10 };
        case 'getSignaturesForAddress':
          assert.equal(params[0], channelId);
          return (
            onLaterReceipt ? [later, closed, opened] : [closed, opened]
          ).map((signature) => ({
            signature,
            err: null,
          }));
        case 'getTransaction': {
          if (params[0] === later) {
            onLaterReceipt?.();
            return {
              meta: { err: null, preTokenBalances: [], postTokenBalances: [] },
              transaction: {
                signatures: [later],
                message: { accountKeys: [channelId] },
              },
            };
          }
          const opening = params[0] === opened;
          if (!opening) assert.equal(params[0], closed);
          const meta = {
            err: null,
            preTokenBalances: opening ? [] : [escrow],
            postTokenBalances: opening ? [escrow] : paid,
          };
          if (params[1].encoding === 'base64') {
            assert.ok(opening);
            return {
              meta,
              transaction: [deposit.toString('base64'), 'base64'],
            };
          }
          return {
            meta,
            transaction: {
              signatures: [opening ? opened : closed],
              message: { accountKeys: [channelId] },
            },
          };
        }
        default:
          assert.fail('Unexpected synthetic observation');
      }
    }
    return Response.json({ jsonrpc: '2.0', id, result: result() });
  };
  return { terms, closed, fetcher };
}
