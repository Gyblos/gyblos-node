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
const CODE_PHASES = {
  [CODES.BUYER_UNAVAILABLE]: PHASES.SOURCE,
  [CODES.SOURCE_UNAVAILABLE]: PHASES.SOURCE,
  [CODES.SELLER_UNRESOLVED]: PHASES.SOURCE,
  [CODES.CHANNEL_UNAVAILABLE]: PHASES.CHANNEL,
  [CODES.BUYER_CHANGED]: PHASES.READ,
  [CODES.USDC_UNAVAILABLE]: PHASES.READ,
  [CODES.SOL_UNAVAILABLE]: PHASES.READ,
} as const satisfies Record<FundingBalanceCode, string>;

export function fundingReads(
  environment: HomeEnvironment,
  buyer: (payer: string) => Promise<BuyerWalletBalance | null>,
) {
  const pending = new Map<string, Promise<BuyerWalletBalance | null>>();
  const throughBuyer = (payer: string, url: string, mint: string) => {
    const key = [payer, url, mint].join(' ');
    const read =
      pending.get(key) ?? buyer(payer).finally(() => pending.delete(key));
    pending.set(key, read);
    return read;
  };
  return {
    rpcUrl: async (policy: BuyerApiPolicy) =>
      (await localFundingRole(environment, policy))?.rpcUrl ?? null,
    async balance(payer: string, url: string, mint: string) {
      const wallet = await throughBuyer(payer, url, mint);
      return wallet ? wallet.balanceAtomic : buyerUsdcBalance(payer, url, mint);
    },
    async lamports(payer: string, url: string, mint: string) {
      const wallet = await throughBuyer(payer, url, mint);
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
  const last = new Map<boolean, FundingBalanceCode | undefined>();
  return (code: FundingBalanceCode | undefined, listed: boolean) => {
    if (code && code !== last.get(listed))
      report(CODE_PHASES[code], code, DIAGNOSTIC_LEVELS.WARN);
    last.set(listed, code);
  };
}
