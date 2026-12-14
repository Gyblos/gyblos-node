import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { desktopDiagnostics } from '../desktop-diagnostics';
import {
  WALLET_DIAGNOSTIC_CODE_LEVELS,
  WALLET_DIAGNOSTIC_CODES,
  WALLET_DIAGNOSTIC_PHASES,
  WALLET_DIAGNOSTICS,
  WALLET_UNLOCK_DIAGNOSTICS,
  type WalletDiagnosticCode,
  type WalletDiagnosticPhase,
} from './constants';

export type WalletReport = (
  phase: WalletDiagnosticPhase,
  code: WalletDiagnosticCode,
) => void;

function channel(
  options: typeof WALLET_DIAGNOSTICS | typeof WALLET_UNLOCK_DIAGNOSTICS,
  sink: DiagnosticSink | undefined,
) {
  return desktopDiagnostics({
    ...options,
    phases: Object.values(WALLET_DIAGNOSTIC_PHASES),
    codes: Object.values(WALLET_DIAGNOSTIC_CODES),
    sink,
  });
}

export function walletFailure(sink: DiagnosticSink | undefined): WalletReport {
  const create = channel(WALLET_DIAGNOSTICS, sink);
  const unlock = channel(WALLET_UNLOCK_DIAGNOSTICS, sink);
  return (phase, code) =>
    (code === WALLET_DIAGNOSTIC_CODES.AUTO_UNLOCK_FAILED ? unlock : create)(
      phase,
      code,
      WALLET_DIAGNOSTIC_CODE_LEVELS[code],
    );
}
