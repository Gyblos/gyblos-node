import type { ChatTurnResult } from '@gyblos/buyer/chat-cli-turn';
import type { ownedChat } from '@gyblos/buyer/chat-owned';
import { CHAT_TURN_STATUSES } from '@gyblos/buyer/constants';
import { SESSION_VERDICTS } from '@gyblos/node/constants';
import { atomicToUsdc } from '@gyblos/node/node-config-price';
import type { DiagnosticTiming } from '@gyblos/runtime/diagnostics';

import { chatFailureEntry } from './buyer-chat-json';
import { uncertainMessage, walletShortfallText } from './buyer-chat-shortfall';
import { timingSummary } from './buyer-chat-timing';
import {
  failureDocument,
  successDocument,
  writeResultLine,
} from './cli-result';

function turnMessage(result: ChatTurnResult) {
  if (result.wallet) return walletShortfallText(result.wallet).trim();
  if (result.code) return `Error: ${result.code}`;
  return uncertainMessage(result.neverSent).trim();
}

function turnDetail(
  result: ChatTurnResult,
  timing: DiagnosticTiming | null | undefined,
) {
  return {
    code: result.code ?? null,
    ...(result.neverSent === undefined
      ? {}
      : { gyblos_never_sent: result.neverSent }),
    ...(result.wallet ?? {}),
    ...(result.payment === undefined ? {} : { payment: result.payment }),
    ...(timing === undefined ? {} : { timing }),
  };
}

export function amountText(atomic: string, usdc?: boolean): string {
  return usdc
    ? `${atomicToUsdc(BigInt(atomic))} USDC`
    : `${atomic} atomic units`;
}

function settlementText(
  settled: { chargedAtomic: string; refundedAtomic: string } | undefined,
  usdc?: boolean,
): string {
  return settled
    ? `Configured RPC reports finalized charge ${amountText(settled.chargedAtomic, usdc)}; refunded ${amountText(settled.refundedAtomic, usdc)}.\n`
    : 'Settlement is pending; the original channel is retained.\n';
}

export async function settleChat(
  session: NonNullable<ReturnType<typeof ownedChat>['session']>,
  write: (text: string) => void,
  usdc?: boolean,
) {
  const settled = await Promise.resolve()
    .then(() => session.settle?.())
    .then(
      (value) => ({ value }),
      () => undefined,
    );
  write(
    settled
      ? settlementText(settled.value, usdc)
      : 'Settlement could not be verified; the original channel is retained.\n',
  );
}

export function reportTurn(
  result: ChatTurnResult,
  write: (text: string) => void,
  json?: boolean,
  timing?: DiagnosticTiming | null,
  usdc?: boolean,
) {
  write('\n');
  const output = { stdout: write };
  if (json) {
    if (result.status === CHAT_TURN_STATUSES.COMPLETE)
      writeResultLine(
        output,
        successDocument({
          text: result.text,
          usage: result.usage ?? null,
          payment: result.payment ?? null,
          ...(timing === undefined ? {} : { timing }),
        }),
      );
    else
      writeResultLine(
        output,
        failureDocument(
          chatFailureEntry(result.code),
          turnMessage(result),
          turnDetail(result, timing),
        ),
      );
    return;
  }
  if (result.code) write(`Error: ${result.code}\n`);
  if (result.wallet) write(walletShortfallText(result.wallet));
  if (result.usage)
    write(
      `Tokens: ${result.usage.input} input, ${result.usage.output} output\n`,
    );
  const continuation = result.payment?.session?.continuation;
  if (continuation)
    write(
      `Continued with a new ${amountText(continuation.depositAtomic, usdc)} channel with ${continuation.sellerNodeId}.\n`,
    );
  if (result.payment) {
    const { verdict, charged } = result.payment;
    write(
      verdict === SESSION_VERDICTS.APPROVED && result.payment.session
        ? `Approved this question: ${amountText(result.payment.session.approvedAtomic, usdc)}; cumulative: ${usdc ? atomicToUsdc(BigInt(result.payment.session.cumulativeAtomic)) : result.payment.session.cumulativeAtomic} of ${amountText(result.payment.session.depositAtomic, usdc)}; settlement pending.\n`
        : `Payment: ${verdict}; reported charge: ${charged === null ? 'unknown' : amountText(charged, usdc)} (not confirmed)\n`,
    );
  }
  if (timing !== undefined)
    write(
      `${timing === null ? 'Timing: not recorded.' : timingSummary(timing)}\n`,
    );
}
