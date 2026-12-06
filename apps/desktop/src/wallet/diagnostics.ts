import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { desktopDiagnostics } from '../desktop-diagnostics';
import {
  WALLET_DIAGNOSTIC_CODE_LEVELS,
  WALLET_DIAGNOSTIC_CODES,
  WALLET_DIAGNOSTIC_PHASES,
  WALLET_DIAGNOSTICS,
  type WalletDiagnosticCode,
  type WalletDiagnosticPhase,
} from './constants';

export type WalletReport = (
  phase: WalletDiagnosticPhase,
  code: WalletDiagnosticCode,
) => void;

export function walletFailure(sink: DiagnosticSink | undefined): WalletReport {
  const report = desktopDiagnostics({
    ...WALLET_DIAGNOSTICS,
    phases: Object.values(WALLET_DIAGNOSTIC_PHASES),
    codes: Object.values(WALLET_DIAGNOSTIC_CODES),
    sink,
  });
  return (phase, code) =>
    report(phase, code, WALLET_DIAGNOSTIC_CODE_LEVELS[code]);
}
