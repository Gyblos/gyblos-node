import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { desktopDiagnostics } from './desktop-diagnostics';
import {
  USDC_API_DIAGNOSTIC_CODE_LEVELS,
  USDC_API_DIAGNOSTIC_CODES,
  USDC_API_DIAGNOSTIC_PHASES,
  USDC_API_DIAGNOSTICS,
  type UsdcApiDiagnosticCode,
  type UsdcApiDiagnosticPhase,
} from './x402/constants';

export type UsdcApiReport = (
  phase: UsdcApiDiagnosticPhase,
  code: UsdcApiDiagnosticCode,
) => void;

export function usdcApiFailure(
  sink: DiagnosticSink | undefined,
): UsdcApiReport {
  const report = desktopDiagnostics({
    ...USDC_API_DIAGNOSTICS,
    phases: Object.values(USDC_API_DIAGNOSTIC_PHASES),
    codes: Object.values(USDC_API_DIAGNOSTIC_CODES),
    sink,
  });
  return (phase, code) =>
    report(phase, code, USDC_API_DIAGNOSTIC_CODE_LEVELS[code]);
}
