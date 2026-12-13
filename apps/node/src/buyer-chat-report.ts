import type { ChatTurnResult } from '@gyblos/buyer/chat-cli-turn';
import { CHAT_TURN_STATUSES } from '@gyblos/buyer/constants';
import { SESSION_VERDICTS } from '@gyblos/node/constants';
import { atomicToUsdc } from '@gyblos/node/node-config-price';

import { chatFailureEntry } from './buyer-chat-json';
import { walletShortfallText } from './buyer-chat-shortfall';
import {
  failureDocument,
  successDocument,
  writeResultLine,
} from './cli-result';

export function reportTurn(
  result: ChatTurnResult,
  write: (text: string) => void,
  json?: boolean,
) {
  write('\n');
  const output = { stdout: write };
  if (json && result.code) {
    writeResultLine(
      output,
      failureDocument(
        chatFailureEntry(result.code),
        result.wallet
          ? walletShortfallText(result.wallet).trim()
          : `Error: ${result.code}`,
        {
          code: result.code,
          ...(result.neverSent === undefined
            ? {}
            : { gyblos_never_sent: result.neverSent }),
          ...(result.wallet ?? {}),
        },
      ),
    );
    return;
  }
  if (json && result.status === CHAT_TURN_STATUSES.COMPLETE) {
    writeResultLine(
      output,
      successDocument({
        text: result.text,
        usage: result.usage ?? null,
        payment: result.payment ?? null,
      }),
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
        ? `Approved this question: ${result.payment.session.approvedAtomic}; cumulative: ${result.payment.session.cumulativeAtomic} of ${result.payment.session.depositAtomic} atomic units; settlement pending.\n`
        : `Payment: ${verdict}; reported charge: ${charged ?? 'unknown'} atomic units (not confirmed)\n`,
    );
  }
}
