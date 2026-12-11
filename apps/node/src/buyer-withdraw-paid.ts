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
import { P2P_ROLES } from '@gyblos/protocol/constants';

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
  if (!input.isTTY) return false;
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

export async function main(
  withdraw?: ReturnType<typeof buyerChainWithdraw>,
  print: (line: string) => void = console.log,
  options: {
    yes?: boolean;
    confirm?: (question: string) => Promise<boolean>;
  } = {},
) {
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
      !(await (options.confirm ?? terminalConfirm)(mainnetQuestion(role.buyer)))
    ) {
      console.error(PAID_WITHDRAW_CODES.NOT_CONFIRMED);
      process.exitCode = PAID_WITHDRAW_EXIT.FAILED;
      return undefined;
    }
    const results = await (
      withdraw ?? buyerChainWithdraw(undefined, undefined, diagnostics.write)
    )(role, async (result) => {
      print(JSON.stringify(result));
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
    print(JSON.stringify({ summary, retryAfterSeconds }));
    const stopped = [
      ...(summary[WITHDRAW_STEPS.REFUSED] ? [PAID_WITHDRAW_CODES.REFUSED] : []),
      ...(summary[WITHDRAW_STEPS.FAILED] ? [PAID_WITHDRAW_CODES.FAILED] : []),
    ];
    for (const code of stopped) console.error(code);
    if (stopped.length) process.exitCode = PAID_WITHDRAW_EXIT.FAILED;
    else if (
      results.some((result) => AGAIN.includes(result.step) || !result.confirmed)
    )
      process.exitCode = PAID_WITHDRAW_EXIT.AGAIN;
    return results;
  } catch (error) {
    console.error(paidChainFailure(error, PAID_WITHDRAW_CODES));
    process.exitCode = PAID_WITHDRAW_EXIT.FAILED;
    return undefined;
  } finally {
    await diagnostics.close().catch(() => {});
  }
}

const USAGE =
  'Usage: gyblos buyer withdraw [--yes]\nWithdraws from closed payment channels. On mainnet it asks before it signs; --yes confirms for scripts.';
export async function withdrawCommand(args: readonly string[]) {
  if (args.includes(PAID_WITHDRAW_FLAGS.HELP)) {
    console.log(USAGE);
    return undefined;
  }
  if (args.some((argument) => argument !== PAID_WITHDRAW_FLAGS.YES)) {
    console.error(USAGE);
    process.exitCode = PAID_WITHDRAW_EXIT.FAILED;
    return undefined;
  }
  return main(undefined, undefined, {
    yes: args.includes(PAID_WITHDRAW_FLAGS.YES),
  });
}
