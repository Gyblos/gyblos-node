import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';

import { desktopOnboardingStore } from './onboarding-store';
import { ONBOARDING } from './ui/constants';
import { onboardingMarker } from './ui/onboarding-state';

export function registerDesktopOnboarding(
  window: BrowserWindow,
  signal: AbortSignal,
  profile: string,
) {
  const store = desktopOnboardingStore(profile);
  const trusted = (event: IpcMainInvokeEvent) =>
    !signal.aborted &&
    !window.isDestroyed() &&
    event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame;
  ipcMain.handle(ONBOARDING.READ_CHANNEL, (event) => {
    if (!trusted(event)) throw new Error('Unsupported onboarding request');
    return store.read();
  });
  ipcMain.handle(ONBOARDING.WRITE_CHANNEL, async (event, value: unknown) => {
    if (!trusted(event)) throw new Error('Unsupported onboarding request');
    const marker = onboardingMarker(value);
    if (!marker) throw new Error('Unsupported onboarding marker');
    await store.write(marker);
    return true;
  });
  signal.addEventListener(
    'abort',
    () => {
      ipcMain.removeHandler(ONBOARDING.READ_CHANNEL);
      ipcMain.removeHandler(ONBOARDING.WRITE_CHANNEL);
    },
    { once: true },
  );
}
