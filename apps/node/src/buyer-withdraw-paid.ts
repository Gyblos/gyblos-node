// `pnpm buyer:withdraw:paid`: takes each stuck paid channel one step toward a refund on devnet, signed
// and paid by the buyer's wallet; prints one JSON line per channel and a summary, never keys or URLs.
// Run it again after `retryAfterSeconds` while it exits 2.
import {
  PAID_WITHDRAW_CODES,
  PAID_WITHDRAW_EXIT,
} from '@gyblos/buyer/constants';
import { buyerRole, paidChainFailure } from '@gyblos/buyer/paid-chain';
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

export async function main(
  withdraw?: ReturnType<typeof buyerChainWithdraw>,
  print: (line: string) => void = console.log,
) {
  const diagnostics = createLocalDiagnostics(
    process.env,
    P2P_ROLES.BUYER,
    await loadLocalDiagnostics(process.env).catch(() => ({})),
  );
  try {
    const role = await buyerRole();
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
