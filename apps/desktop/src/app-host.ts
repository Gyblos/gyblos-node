import type { BrowserWindow } from 'electron';

import type { SolanaNetwork } from '@gyblos/config/network';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { registerInstallLocation } from './install-location-host';
import { registerDesktopLinks } from './links/host';
import { registerDesktopVersion } from './version-host';

export function registerAppHostServices(
  window: BrowserWindow,
  signal: AbortSignal,
  sink: DiagnosticSink | undefined,
  network: () => SolanaNetwork,
) {
  registerDesktopVersion(window, signal);
  registerInstallLocation(window, signal, sink);
  registerDesktopLinks(window, signal, sink, network);
}
