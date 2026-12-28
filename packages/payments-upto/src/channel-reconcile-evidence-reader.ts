import { address, type createSolanaRpc, type Signature } from '@solana/kit';
import {
  createUptoChannelHistory,
  createUptoReceiptReader,
  hasUptoTransactionStatus,
  UPTO_COMMITMENT,
  UPTO_FINAL_COMMITMENT,
  UPTO_PROGRAM,
} from 'x402-upto-metered';

import { TIMEOUTS } from '@gyblos/config';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import { beforeAbort } from './buyer-observation-rpc';
import { observationSdk } from './buyer-observation-sdk';
import { matchesOpeningWire } from './channel-reconcile-evidence-original';
import { BUYER_OBSERVATION } from './constants';

type Rpc = ReturnType<typeof createSolanaRpc>;
export type EvidenceReader = ReturnType<typeof evidenceReader>;

export function evidenceReader(rpc: Rpc, external?: AbortSignal) {
  const signal = AbortSignal.any([
    AbortSignal.timeout(TIMEOUTS.rpc),
    ...(external ? [external] : []),
  ]);
  let remaining: number = BUYER_OBSERVATION.maxEvidenceReads;
  let failed = false;
  function read<T>(call: () => Promise<T>) {
    return beforeAbort(signal, () => {
      if (remaining === 0) return sessionFail(SESSION_CODES.UNVERIFIED);
      remaining--;
      return call();
    }).catch((error: unknown) => {
      failed = true;
      throw error;
    });
  }
  const sdk = observationSdk(rpc, signal, read);
  return {
    read,
    failed: () => failed,
    spare: () => remaining > BUYER_OBSERVATION.reservedReads,
    signal,
    sdk,
    history: createUptoChannelHistory(sdk),
    receipts: createUptoReceiptReader(sdk, UPTO_FINAL_COMMITMENT),
    async account(
      channelId: string,
      minContextSlot?: bigint,
      commitment:
        | typeof UPTO_COMMITMENT
        | typeof UPTO_FINAL_COMMITMENT = UPTO_FINAL_COMMITMENT,
    ) {
      const found = await read(() =>
        rpc
          .getAccountInfo(address(channelId), {
            encoding: 'base64',
            commitment,
            ...(minContextSlot === undefined ? {} : { minContextSlot }),
          })
          .send({ abortSignal: signal }),
      );
      return found.value?.owner === UPTO_PROGRAM.systemProgram
        ? { ...found, value: null }
        : found;
    },
    async opening(
      requested: Signature,
      message: Uint8Array,
      expected: { err: unknown },
    ) {
      const found = await read(() =>
        rpc
          .getTransaction(requested, {
            encoding: 'base64',
            commitment: UPTO_FINAL_COMMITMENT,
            maxSupportedTransactionVersion: 0,
          })
          .send({ abortSignal: signal }),
      );
      if (
        !found ||
        !hasUptoTransactionStatus(found.meta, expected) ||
        !matchesOpeningWire(found.transaction, requested, message)
      )
        return undefined;
      return found.meta;
    },
  };
}
