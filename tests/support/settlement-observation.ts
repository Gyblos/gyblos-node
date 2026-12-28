import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { getBase58Decoder, getBase58Encoder, isSignature } from '@solana/kit';
import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

import { createBuyerObservationRpc } from '@gyblos/payments-upto';
import {
  batchSessionObserver,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { settlementShares } from '@gyblos/protocol/payment-binding';
import type { SessionSettlement } from '@gyblos/protocol/payment-session';

import { escrowRelease } from './escrow-release';

const rpcUrl = 'http://127.0.0.1:9';

function syntheticSignature(...parts: string[]) {
  return getBase58Decoder().decode(
    createHash('sha512').update(JSON.stringify(parts)).digest(),
  );
}

export async function observedSettlement(
  paths: Parameters<typeof batchSessionObserver>[0]['paths'],
  settlement: SessionSettlement | undefined,
  onReceipt?: () => void,
) {
  if (!settlement) return undefined;
  const history = await settlementHistory(paths, settlement);
  if (!history) return undefined;
  const { terms, closed, fetcher } = history;
  const rpc = createBuyerObservationRpc(rpcUrl, async (url, init) => {
    if (JSON.parse(String(init.body)).method === 'getTransaction')
      onReceipt?.();
    return fetcher(url, init);
  });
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
  assert.ok(transaction && refundedAtomic);
  const stored = await inspectBatchSession(paths);
  if (stored?.snapshot.channelId !== channelId) return undefined;
  const opened = syntheticSignature(channelId, 'open');
  const closed = isSignature(transaction)
    ? transaction
    : syntheticSignature(channelId, 'close', transaction);
  const later = syntheticSignature(channelId, 'later');
  const { terms } = stored;
  const journal = JSON.parse(await readFile(paths.state, 'utf8'));
  const slot =
    Number(journal.opening.channelConfig.openSlot) +
    UPTO_CHANNEL_ACCOUNT.openSlotWindow +
    1;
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
  const release = await escrowRelease({
    channelId,
    mint: terms.mint,
    payouts: paid.map(({ owner, uiTokenAmount }) => ({
      owner,
      amount: uiTokenAmount.amount,
    })),
  });
  const fetcher = async (_url: string, init: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init.body));
    function result() {
      switch (method) {
        case 'getGenesisHash':
          return terms.network.split(':')[1];
        case 'getEpochInfo':
          return { absoluteSlot: slot, blockHeight: 10 };
        case 'getAccountInfo':
          assert.equal(params[0], channelId);
          return { context: { slot }, value: null };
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
            innerInstructions: opening ? [] : release.innerInstructions,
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
              message: {
                accountKeys: opening ? [channelId] : release.accountKeys,
              },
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
