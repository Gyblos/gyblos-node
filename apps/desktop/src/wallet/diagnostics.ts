import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { desktopDiagnostics } from '../desktop-diagnostics';
import {
  WALLET_DIAGNOSTIC_CODE_LEVELS,
  WALLET_DIAGNOSTIC_CODES,
  WALLET_DIAGNOSTIC_PHASES,
  WALLET_DIAGNOSTICS,
  WALLET_RESTORE_DIAGNOSTICS,
  WALLET_UNLOCK_DIAGNOSTICS,
  type WalletDiagnosticCode,
  type WalletDiagnosticPhase,
} from './constants';

export type WalletReport = (
  phase: WalletDiagnosticPhase,
  code: WalletDiagnosticCode,
) => void;

function channel(
  options:
    | typeof WALLET_DIAGNOSTICS
    | typeof WALLET_RESTORE_DIAGNOSTICS
    | typeof WALLET_UNLOCK_DIAGNOSTICS,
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
  const operations: Partial<
    Record<WalletDiagnosticCode, ReturnType<typeof channel>>
  > = {
    [WALLET_DIAGNOSTIC_CODES.AUTO_UNLOCK_FAILED]: channel(
      WALLET_UNLOCK_DIAGNOSTICS,
      sink,
    ),
    [WALLET_DIAGNOSTIC_CODES.BACKUP_RECORD_FAILED]: channel(
      WALLET_RESTORE_DIAGNOSTICS,
      sink,
    ),
  };
  return (phase, code) =>
    (operations[code] ?? create)(
      phase,
      code,
      WALLET_DIAGNOSTIC_CODE_LEVELS[code],
    );
}
