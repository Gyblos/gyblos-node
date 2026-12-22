import type { HomeEnvironment } from '@gyblos/config/home';
import {
  buyerSolBalance,
  buyerUsdcBalance,
  localFundingRole,
} from '@gyblos/node/buyer-funding';
import type {
  BuyerApiPolicy,
  BuyerWalletBalance,
} from '@gyblos/protocol/buyer-api';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { desktopDiagnostics } from '../desktop-diagnostics';
import {
  FUNDING_BALANCE_DIAGNOSTICS,
  type FundingBalanceCode,
} from './constants';

const { codes: CODES, phases: PHASES } = FUNDING_BALANCE_DIAGNOSTICS;

export function fundingReads(
  environment: HomeEnvironment,
  buyer: (payer: string) => Promise<BuyerWalletBalance | null>,
) {
  const pending = new Map<string, Promise<BuyerWalletBalance | null>>();
  const throughBuyer = (payer: string) => {
    const read =
      pending.get(payer) ?? buyer(payer).finally(() => pending.delete(payer));
    pending.set(payer, read);
    return read;
  };
  return {
    rpcUrl: async (policy: BuyerApiPolicy) =>
      (await localFundingRole(environment, policy))?.rpcUrl ?? null,
    async balance(payer: string, url: string, mint: string) {
      const wallet = await throughBuyer(payer);
      return wallet ? wallet.balanceAtomic : buyerUsdcBalance(payer, url, mint);
    },
    async lamports(payer: string, url: string, mint: string) {
      const wallet = await throughBuyer(payer);
      return wallet ? wallet.solLamports : buyerSolBalance(payer, url, mint);
    },
  };
}

export function fundingBalanceReport(sink: DiagnosticSink | undefined) {
  const report = desktopDiagnostics({
    ...FUNDING_BALANCE_DIAGNOSTICS,
    phases: Object.values(PHASES),
    codes: Object.values(CODES),
    sink,
  });
  let last: FundingBalanceCode | undefined;
  return (code: FundingBalanceCode | undefined) => {
    if (code && code !== last)
      report(
        code === CODES.USDC_UNAVAILABLE || code === CODES.SOL_UNAVAILABLE
          ? PHASES.READ
          : PHASES.SOURCE,
        code,
        DIAGNOSTIC_LEVELS.WARN,
      );
    last = code;
  };
}
