import type { BrowserWindow } from 'electron';

import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { registerInstallLocation } from './install-location-host';
import { registerDesktopLinks } from './links/host';
import { registerDesktopVersion } from './version-host';

export function registerAppHostServices(
  window: BrowserWindow,
  signal: AbortSignal,
  sink: DiagnosticSink | undefined,
) {
  registerDesktopVersion(window, signal);
  registerInstallLocation(window, signal, sink);
  registerDesktopLinks(window, signal, sink);
}
