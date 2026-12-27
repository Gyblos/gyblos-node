// Run it again after `retryAfterSeconds` while it exits 2.
import { stderr, stdin } from 'node:process';
import { createInterface } from 'node:readline/promises';
import type { Readable } from 'node:stream';

import {
  PAID_WITHDRAW_CODES,
  PAID_WITHDRAW_EXIT,
  PAID_WITHDRAW_FLAGS,
} from '@gyblos/buyer/constants';
import { buyerRole, paidChainFailure } from '@gyblos/buyer/paid-chain';
import { chainForMint } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import {
  buyerChainWithdraw,
  WITHDRAW_STEPS,
  type UptoBuyerWithdrawStep,
} from '@gyblos/node/buyer-withdraw';
import {
  createLocalDiagnostics,
  loadLocalDiagnostics,
} from '@gyblos/node/diagnostics-startup';
import {
  WITHDRAW_PHASES,
  type BatchRecoveryResult,
} from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { busyBuyer, missingBuyer } from './buyer-home-state';
import { CLI_FAILURE_CODES, type CliFailureEntry } from './cli-constants';
import { failureEntry, WITHDRAW_ERRORS, withdrawCode } from './cli-failure';
import {
  jsonArguments,
  jsonFailure,
  jsonSuccess,
  stdoutOutput,
} from './cli-json';
import { EXIT } from './constants';

const WITHDRAW_ENTRIES: Readonly<Record<string, CliFailureEntry>> = {
  [WITHDRAW_ERRORS.USAGE]: CLI_FAILURE_CODES.USAGE,
  [withdrawCode(PAID_WITHDRAW_CODES.NOT_CONFIRMED)]: CLI_FAILURE_CODES.USAGE,
  [withdrawCode(PAID_WITHDRAW_CODES.ROLE)]: CLI_FAILURE_CODES.CONFIG_MISSING,
  [withdrawCode(PAID_WITHDRAW_CODES.NETWORK)]: CLI_FAILURE_CODES.CONFIG_INVALID,
  [withdrawCode(PAID_WITHDRAW_CODES.INCOMPLETE)]:
    CLI_FAILURE_CODES.REMOTE_FAILED,
  [withdrawCode(PAID_WITHDRAW_CODES.REFUSED)]:
    CLI_FAILURE_CODES.PRIVATE_FILE_UNREADABLE,
  [withdrawCode(PAID_WITHDRAW_CODES.FAILED)]: CLI_FAILURE_CODES.REMOTE_FAILED,
  [withdrawCode(PAID_WITHDRAW_CODES.PHASES[WITHDRAW_PHASES.POOL])]:
    CLI_FAILURE_CODES.PRIVATE_FILE_UNREADABLE,
  [withdrawCode(PAID_WITHDRAW_CODES.PHASES[WITHDRAW_PHASES.OPENING])]:
    CLI_FAILURE_CODES.REMOTE_FAILED,
  [withdrawCode(PAID_WITHDRAW_CODES.PHASES[WITHDRAW_PHASES.OBSERVATION])]:
    CLI_FAILURE_CODES.REMOTE_FAILED,
  [withdrawCode(PAID_WITHDRAW_CODES.PHASES[WITHDRAW_PHASES.WITHDRAWAL])]:
    CLI_FAILURE_CODES.REMOTE_FAILED,
};

export function withdrawEntry(code: string): CliFailureEntry {
  return WITHDRAW_ENTRIES[code] ?? failureEntry(code);
}

function notConfirmed(
  output: { stdout: (text: string) => void },
  json: boolean,
) {
  if (!json) {
    console.error(PAID_WITHDRAW_CODES.NOT_CONFIRMED);
    return PAID_WITHDRAW_EXIT.FAILED;
  }
  return jsonFailure(
    output,
    withdrawEntry(withdrawCode(PAID_WITHDRAW_CODES.NOT_CONFIRMED)),
    PAID_WITHDRAW_CODES.NOT_CONFIRMED,
    PAID_WITHDRAW_EXIT.FAILED,
    { code: withdrawCode(PAID_WITHDRAW_CODES.NOT_CONFIRMED) },
  );
}

function finish(
  output: { stdout: (text: string) => void },
  json: boolean,
  results: readonly BatchRecoveryResult[],
  summary: Record<string, number>,
  retryAfterSeconds: number | null,
  stopped: readonly string[],
) {
  const again = results.some(
    (result) => AGAIN.includes(result.step) || !result.confirmed,
  );
  if (json && stopped.length)
    return jsonFailure(
      output,
      withdrawEntry(withdrawCode(stopped[0]!)),
      stopped.join('\n'),
      PAID_WITHDRAW_EXIT.FAILED,
      {
        code: withdrawCode(stopped[0]!),
        summary,
        retryAfterSeconds,
        results,
      },
    );
  if (json) {
    jsonSuccess(output, { results, summary, retryAfterSeconds });
    return again ? PAID_WITHDRAW_EXIT.AGAIN : EXIT.ok;
  }
  if (stopped.length) {
    for (const code of stopped) console.error(code);
    return PAID_WITHDRAW_EXIT.FAILED;
  }
  return again ? PAID_WITHDRAW_EXIT.AGAIN : undefined;
}

// Steps after which the channel still needs another run.
const AGAIN: readonly UptoBuyerWithdrawStep[] = [
  WITHDRAW_STEPS.CLAIMABLE,
  WITHDRAW_STEPS.CLOSE_REQUESTED,
  WITHDRAW_STEPS.WAITING,
];

export async function terminalConfirm(
  question: string,
  input: Readable & { isTTY?: boolean } = stdin,
) {
  if (!input.isTTY || !stderr.isTTY) return false;
  const prompt = createInterface({ input, output: stderr });
  try {
    const answer = await prompt.question(question);
    return ['y', 'yes'].includes(answer.trim().toLowerCase());
  } catch {
    return false;
  } finally {
    prompt.close();
  }
}

export const mainnetQuestion = (buyer: string) =>
  `This signs Solana mainnet transactions with the buyer wallet ${buyer} and pays their fees in SOL; unspent deposits return to that wallet. Continue? [y/N]: `;

async function withdrawFailure(
  output: { stdout: (text: string) => void },
  json: boolean,
  error: unknown,
) {
  const failure = paidChainFailure(error, PAID_WITHDRAW_CODES);
  const code = withdrawCode(failure);
  const home =
    (await missingBuyer(process.env)) ?? (await busyBuyer(error, process.env));
  const message = home?.cause ?? failure;
  if (json)
    return jsonFailure(
      output,
      home?.entry ?? withdrawEntry(code),
      message,
      PAID_WITHDRAW_EXIT.FAILED,
      { code },
    );
  console.error(message);
  return PAID_WITHDRAW_EXIT.FAILED;
}

export async function main(
  withdraw?: ReturnType<typeof buyerChainWithdraw>,
  print: (line: string) => void = console.log,
  options: {
    yes?: boolean;
    confirm?: (question: string) => Promise<boolean>;
    json?: boolean;
    output?: (text: string) => void;
  } = {},
) {
  const json = options.json === true;
  const output = options.output ? { stdout: options.output } : stdoutOutput();
  const diagnostics = createLocalDiagnostics(
    process.env,
    P2P_ROLES.BUYER,
    await loadLocalDiagnostics(process.env).catch(() => ({})),
  );
  try {
    const role = await buyerRole();
    if (
      role.role === P2P_ROLES.BUYER &&
      chainForMint(role.mint).network === SOLANA_NETWORKS.MAINNET &&
      !options.yes &&
      (json ||
        !(await (options.confirm ?? terminalConfirm)(
          mainnetQuestion(role.buyer),
        )))
    ) {
      process.exitCode = notConfirmed(output, json);
      return undefined;
    }
    const results = await (
      withdraw ?? buyerChainWithdraw(undefined, undefined, diagnostics.write)
    )(role, async (result) => {
      if (!json) print(JSON.stringify(result));
    });
    const summary = Object.fromEntries(
      Object.values(WITHDRAW_STEPS).map((step) => [
        step,
        results.filter((result) => result.step === step).length,
      ]),
    );
    const waits = results
      .map((result) => result.retryAfterSeconds)
      .filter((seconds) => seconds !== null);
    const retryAfterSeconds = waits.length ? Math.min(...waits) : null;
    if (!json) print(JSON.stringify({ summary, retryAfterSeconds }));
    const stopped = [
      ...(summary[WITHDRAW_STEPS.REFUSED] ? [PAID_WITHDRAW_CODES.REFUSED] : []),
      ...(summary[WITHDRAW_STEPS.FAILED] ? [PAID_WITHDRAW_CODES.FAILED] : []),
    ];
    const exit = finish(
      output,
      json,
      results,
      summary,
      retryAfterSeconds,
      stopped,
    );
    if (exit !== undefined) process.exitCode = exit;
    return results;
  } catch (error) {
    process.exitCode = await withdrawFailure(output, json, error);
    return undefined;
  } finally {
    await diagnostics.close().catch(() => {});
  }
}

const USAGE =
  'Usage: gyblos buyer withdraw [--yes] [--json]\nWithdraws from closed payment channels. On mainnet it asks before it signs; --yes confirms for scripts.';
export async function withdrawCommand(args: readonly string[]) {
  const { json, args: words } = jsonArguments(args);
  const output = stdoutOutput();
  if (words.some((argument) => argument !== PAID_WITHDRAW_FLAGS.YES)) {
    if (json)
      process.exitCode = jsonFailure(
        output,
        withdrawEntry(WITHDRAW_ERRORS.USAGE),
        USAGE,
        PAID_WITHDRAW_EXIT.FAILED,
        { code: WITHDRAW_ERRORS.USAGE },
      );
    else {
      console.error(USAGE);
      process.exitCode = PAID_WITHDRAW_EXIT.FAILED;
    }
    return undefined;
  }
  return main(undefined, undefined, {
    yes: words.includes(PAID_WITHDRAW_FLAGS.YES),
    json,
  });
}
