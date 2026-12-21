import {
  BuyerBalanceError,
  buyerBalanceReport,
  type BuyerBalanceReport,
} from '@gyblos/buyer/buyer-balance';
import { BUYER_BALANCE_CODES } from '@gyblos/buyer/constants';
import { atomicToUsdc } from '@gyblos/node/node-config-price';

import { CLI_FAILURE_CODES } from './cli-constants';
import { solAmount } from './cli-format';
import { jsonArguments, jsonFailure, jsonSuccess } from './cli-json';
import { EXIT } from './constants';

const USAGE = 'Usage: gyblos buyer balance [--json]';

export function buyerBalanceLines(report: BuyerBalanceReport): string[] {
  return [
    `Network: ${report.network}`,
    `Wallet: ${report.wallet}`,
    `USDC balance: ${atomicToUsdc(BigInt(report.usdcAtomic))} USDC`,
    `SOL balance: ${solAmount(BigInt(report.solLamports))} SOL`,
  ];
}

const FAILURE_ENTRY = {
  [BUYER_BALANCE_CODES.MISSING]: CLI_FAILURE_CODES.CONFIG_MISSING,
  [BUYER_BALANCE_CODES.UNAVAILABLE]: CLI_FAILURE_CODES.REMOTE_FAILED,
} as const;

export async function main(args: string[]) {
  const { json, args: words } = jsonArguments(args);
  const output = { stdout: (text: string) => process.stdout.write(text) };
  if (words.length > 0) {
    if (json) {
      process.exitCode = jsonFailure(
        output,
        CLI_FAILURE_CODES.USAGE,
        USAGE,
        EXIT.failure,
      );
      return;
    }
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  try {
    const report = await buyerBalanceReport(process.env);
    if (json) {
      process.exitCode = jsonSuccess(output, report);
      return;
    }
    for (const line of buyerBalanceLines(report)) console.log(line);
  } catch (error) {
    const message =
      error instanceof BuyerBalanceError
        ? error.message
        : 'Could not read the buyer balance.';
    const code = error instanceof BuyerBalanceError ? error.code : undefined;
    const entry =
      code === undefined ? CLI_FAILURE_CODES.UNEXPECTED : FAILURE_ENTRY[code];
    if (json) {
      process.exitCode = jsonFailure(output, entry, message, EXIT.failure, {
        code: code ?? null,
      });
      return;
    }
    console.error(message);
    process.exitCode = 1;
  }
}
