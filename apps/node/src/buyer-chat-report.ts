import type { ChatTurnResult } from '@gyblos/buyer/chat-cli-turn';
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

export function usdcText(atomic: string): string {
  return `${atomicToUsdc(BigInt(atomic))} USDC`;
}

export function reportTurn(
  result: ChatTurnResult,
  write: (text: string) => void,
  json?: boolean,
  timing?: DiagnosticTiming | null,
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
      `Continued with a new ${atomicToUsdc(BigInt(continuation.depositAtomic))} USDC channel with ${continuation.sellerNodeId}.\n`,
    );
  if (result.payment) {
    const { verdict, charged } = result.payment;
    write(
      verdict === SESSION_VERDICTS.APPROVED && result.payment.session
        ? `Approved this question: ${usdcText(result.payment.session.approvedAtomic)}; cumulative: ${atomicToUsdc(BigInt(result.payment.session.cumulativeAtomic))} of ${usdcText(result.payment.session.depositAtomic)}; settlement pending.\n`
        : `Payment: ${verdict}; reported charge: ${charged === null ? 'unknown' : usdcText(charged)} (not confirmed)\n`,
    );
  }
  if (timing !== undefined)
    write(
      `${timing === null ? 'Timing: not recorded.' : timingSummary(timing)}\n`,
    );
}
