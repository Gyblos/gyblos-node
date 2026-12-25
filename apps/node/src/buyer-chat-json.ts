import { Writable } from 'node:stream';

import {
  BUYER_SELECTION_CODES,
  FREE_BUYER_CODES,
  PAID_BUYER_CODES,
} from '@gyblos/buyer/constants';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import {
  FREE_EXECUTION_CODES,
  PAYMENT_ERROR_CODES,
} from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { CLI_FAILURE_CODES, type CliFailureEntry } from './cli-constants';
import { failureEntry } from './cli-failure';

export const CHAT_USAGE =
  'Usage: gyblos buyer chat [--reasoning off|low|medium|high] [--seller <nodeId>] [--no-auto-channel] [--accept-price-change | --seller <nodeId> --price-tolerance 5 | --auto-price-ceilings] [--json] [--timing]\n';

const CHAT_REMOTE_CODES: ReadonlySet<string> = new Set([
  ...Object.values(FREE_BUYER_CODES),
  ...Object.values(PAID_BUYER_CODES),
  ...Object.values(FREE_EXECUTION_CODES),
  ...Object.values(PAID_EXECUTION_CODES),
  ...Object.values(SESSION_CODES),
  ...Object.values(SELLER_SELECTION_CODES),
  ...Object.values(BUYER_SELECTION_CODES),
  ...Object.values(PAYMENT_ERROR_CODES),
]);

export function chatFailureEntry(code: string | undefined): CliFailureEntry {
  if (code === undefined) return CLI_FAILURE_CODES.REMOTE_FAILED;
  const entry = failureEntry(code);
  return entry === CLI_FAILURE_CODES.UNEXPECTED && CHAT_REMOTE_CODES.has(code)
    ? CLI_FAILURE_CODES.REMOTE_FAILED
    : entry;
}

export const textStream = (write: (text: string) => void) =>
  new Writable({
    write(chunk: Buffer | string, _encoding, done) {
      write(chunk.toString());
      done();
    },
  });
