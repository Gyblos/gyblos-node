import type { ChatTurnResult } from '@gyblos/buyer/chat-cli-turn';
import type { ownedChat } from '@gyblos/buyer/chat-owned';
import { CHAT_TURN_STATUSES } from '@gyblos/buyer/constants';
import { SESSION_VERDICTS } from '@gyblos/node/constants';
import { atomicToUsdc } from '@gyblos/node/node-config-price';
import {
  SESSION_REFUND_TEXT,
  type SettledAmounts,
} from '@gyblos/protocol/payment-session';
import type { DiagnosticTiming } from '@gyblos/runtime/diagnostics';

import { chatFailureEntry } from './buyer-chat-json';
import { uncertainMessage, walletShortfallText } from './buyer-chat-shortfall';
import { timingSummary } from './buyer-chat-timing';
import { CLI_FAILURE_CODES } from './cli-constants';
import { CHAT_ERRORS } from './cli-failure';
import {
  failureDocument,
  successDocument,
  writeResultLine,
} from './cli-result';

function turnMessage(result: ChatTurnResult) {
  if (result.wallet) return walletShortfallText(result.wallet).trim();
  if (result.code) return `Error: ${result.code}`;
  return uncertainMessage(result).trim() || (result.reason ?? '');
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

export function chargeText(
  { chargedAtomic, refundedAtomic, refundLost }: SettledAmounts,
  usdc?: boolean,
) {
  const charged = amountText(chargedAtomic, usdc);
  return refundedAtomic === null
    ? `Spent: ${charged}. ${refundLost ? SESSION_REFUND_TEXT.LOST : SESSION_REFUND_TEXT.NOT_SHOWN}`
    : `Configured RPC reports finalized charge ${charged}; refunded ${amountText(refundedAtomic, usdc)}.`;
}

function settlementText(
  settled: SettledAmounts | undefined,
  usdc?: boolean,
): string {
  return settled
    ? `${chargeText(settled, usdc)}\n`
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

interface ChatSink {
  write: (text: string) => void;
  document?: (text: string) => void;
  json?: boolean;
  usdc?: boolean;
}

export function reportRejected(sink: ChatSink, message: string) {
  sink.write(message);
  if (sink.json)
    writeResultLine(
      { stdout: sink.document ?? sink.write },
      failureDocument(CLI_FAILURE_CODES.USAGE, message.trim(), {
        code: CHAT_ERRORS.REJECTED,
        gyblos_never_sent: true,
      }),
    );
}

export function reportTurn(
  result: ChatTurnResult,
  sink: ChatSink,
  timing?: DiagnosticTiming | null,
  stopped?: string,
) {
  const { write, json, usdc } = sink;
  write('\n');
  const output = { stdout: sink.document ?? write };
  if (json) {
    if (result.status === CHAT_TURN_STATUSES.COMPLETE)
      writeResultLine(
        output,
        successDocument({
          text: result.text,
          ...(result.reasoning && { reasoning: result.reasoning }),
          ...(result.reasoningLevel && {
            reasoningLevel: result.reasoningLevel,
          }),
          usage: result.usage ?? null,
          payment: result.payment ?? null,
          ...(stopped === undefined ? {} : { stopped: true }),
          ...(timing === undefined ? {} : { timing }),
        }),
      );
    else
      writeResultLine(
        output,
        failureDocument(
          chatFailureEntry(result.code),
          stopped ?? turnMessage(result),
          turnDetail(result, timing),
        ),
      );
    return;
  }
  if (stopped) write(`${stopped}\n`);
  else if (result.code) write(`Error: ${result.code}\n`);
  if (result.wallet) write(walletShortfallText(result.wallet));
  else if (result.reason && !stopped) write(`${result.reason}\n`);
  if (result.usage)
    write(
      `Tokens: ${result.usage.input} input, ${result.usage.output} output\n`,
    );
  if (result.usage?.cachedInputTokens !== undefined)
    write(
      `Cached input: ${result.usage.cachedInputTokens} of ${result.usage.input} tokens\n`,
    );
  if (result.reasoningLevel)
    write(`Reasoning level used: ${result.reasoningLevel}\n`);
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
