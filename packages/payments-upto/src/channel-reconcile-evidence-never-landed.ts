import {
  blockhash,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  type createSolanaRpc,
  type Signature,
} from '@solana/kit';
import type { BatchDepositPayload } from '@x402/svm';
import { UPTO_CHANNEL_ACCOUNT, UPTO_FINAL_COMMITMENT } from 'x402-upto-metered';

import {
  SESSION_CODES,
  sessionFail,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { beforeAbort } from './buyer-observation-rpc';
import { channelIn } from './channel-account';
import {
  evidenceReader,
  type EvidenceReader,
} from './channel-reconcile-evidence-reader';
import { readChannelTransfer } from './channel-reconcile-evidence-release';

type Rpc = ReturnType<typeof createSolanaRpc>;
interface Attempt {
  channelId: string;
  message: Uint8Array;
  sent: readonly Signature[];
  terms: PaymentSessionTerms;
}

function bankSlot(
  context: { slot: bigint } | undefined,
  atLeast: bigint,
): bigint {
  if (typeof context?.slot !== 'bigint' || context.slot < atLeast)
    return sessionFail(SESSION_CODES.UNVERIFIED);
  return context.slot;
}

interface Listed {
  own: boolean;
  unrelated: Set<string>;
}
async function openedByAnother(
  reader: EvidenceReader,
  { channelId, message, sent, terms }: Attempt,
  slot: bigint,
  seen: Listed,
) {
  if (sent.length === 0 || seen.own) return false;
  const listed = await beforeAbort(reader.signal, () =>
    reader.history.signatures(channelId, slot),
  );
  seen.own = sent.some((sending) => listed.signatures.includes(sending));
  if (!listed.complete || seen.own) return false;
  for (const transaction of listed.signatures) {
    if (seen.unrelated.has(transaction)) continue;
    if (!reader.spare()) return false;
    const { increased } = await readChannelTransfer(reader, {
      channelId,
      terms,
      transaction,
    });
    if (increased) {
      for (const own of sent)
        seen.own ||= !!(await reader.opening(own, message, { err: null }));
      return !seen.own;
    }
    seen.unrelated.add(transaction);
  }
  return false;
}

export function neverLandedOpenings(rpc: Rpc, terms: PaymentSessionTerms) {
  let valid: { lifetime: string; slot: bigint } | undefined;
  let absent: { deposit: string; slot: bigint } | undefined;
  const listed: Listed = { own: false, unrelated: new Set() };
  return async (
    opening: BatchDepositPayload,
    sent: readonly Signature[],
  ): Promise<boolean> => {
    const channelId = opening.voucher?.channelId;
    if (!channelId) return sessionFail(SESSION_CODES.UNVERIFIED);
    const message = Uint8Array.from(
      getTransactionDecoder().decode(
        Buffer.from(opening.deposit.transaction, 'base64'),
      ).messageBytes,
    );
    const lifetime =
      getCompiledTransactionMessageDecoder().decode(message).lifetimeToken;
    const seen = valid?.lifetime === lifetime ? valid.slot : undefined;
    const reader = evidenceReader(rpc);
    const found = await reader.read(() =>
      rpc
        .isBlockhashValid(blockhash(lifetime), {
          commitment: UPTO_FINAL_COMMITMENT,
          ...(seen !== undefined && { minContextSlot: seen }),
        })
        .send({ abortSignal: reader.signal }),
    );
    const slot = bankSlot(found.context, seen ?? 0n);
    if (typeof found.value !== 'boolean')
      return sessionFail(SESSION_CODES.UNVERIFIED);
    if (found.value) {
      valid = { lifetime, slot };
      absent = undefined;
      return false;
    }
    const { openSlot } = opening.channelConfig;
    const lastSlot =
      BigInt(openSlot) + BigInt(UPTO_CHANNEL_ACCOUNT.openSlotWindow);
    if (seen === undefined && slot <= lastSlot) return false;
    const account = await reader.account(channelId, slot);
    const bank = bankSlot(account.context, slot);
    const channel =
      account.value && (await channelIn(account.value, channelId, terms));
    if (
      account.value &&
      (!channel ||
        (channel.rentPayer === terms.feePayer &&
          !(await openedByAnother(
            reader,
            { channelId, message, sent, terms },
            slot,
            listed,
          ))))
    ) {
      absent = undefined;
      return false;
    }
    const deposit = opening.deposit.transaction;
    if (absent?.deposit === deposit) return bank > absent.slot;
    absent = { deposit, slot: bank };
    return false;
  };
}
