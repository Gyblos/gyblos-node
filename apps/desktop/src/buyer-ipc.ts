import { homedir } from 'node:os';

import { app, clipboard, ipcMain, shell, type BrowserWindow } from 'electron';

import { reviewDesktopCharge } from '@gyblos/node/buyer-funding';

import { registerFunding } from './funding/host';
import { writeClipboardText } from './secret-clipboard-electron';
import { createUsdcApiHandlers } from './usdc-api-handlers';
import { USDC_API } from './usdc-api-model';
import type { X402Budget } from './x402-budget';
import type { X402Client } from './x402-client';
import { createX402Handlers } from './x402-handlers';
import { DESKTOP_X402 } from './x402-model';

type FundingWallet = { fundable(payer: string): boolean };

function frameOwner(window: BrowserWindow, authorized: () => boolean) {
  return {
    contents: window.webContents,
    mainFrame: () => window.webContents.mainFrame,
    destroyed: () => window.isDestroyed() || !authorized(),
  };
}
function paidCopy(client: X402Client, wallet: FundingWallet) {
  return (value: string) => {
    if (value === client.policy()?.payer && !wallet.fundable(value))
      throw new Error('Unlock the paying wallet before copying it.');
    return clipboard.writeText(value);
  };
}
export function registerBuyerIpc({
  authorized,
  window,
  environment,
  client,
  budget,
  resolveOffer,
  wallet,
  managed,
  sink,
}: {
  authorized(): boolean;
  window: BrowserWindow;
  environment: NodeJS.ProcessEnv;
  client: X402Client;
  budget: X402Budget;
  resolveOffer: ReturnType<
    typeof import('./catalog/host').registerNetworkCatalog
  >;
  wallet: FundingWallet;
  managed: ReturnType<typeof import('./x402-startup').automaticBuyer>;
  sink: import('@gyblos/runtime/diagnostics').DiagnosticSink | undefined;
}) {
  const closeFunding = registerFunding(
    window,
    environment,
    () => client.policy(),
    () => client.managed(),
    (seller) => client.inspectChannel(seller),
    (seller) => client.prepareChannel(seller),
    resolveOffer.current,
    async (payer) => wallet.fundable(payer),
    (policy) => client.welcome(policy),
    authorized,
    (payer) => client.walletBalance(payer),
    sink,
    () => managed.channelSettings(),
  );
  const owner = frameOwner(window, authorized);
  const handle = createX402Handlers(
    client,
    budget,
    owner,
    (url) => shell.openExternal(url),
    {
      ...managed,
      review: (ref, policy, signal) =>
        reviewDesktopCharge(environment, ref, policy, signal),
      changed: () => {
        if (!owner.destroyed())
          window.webContents.mainFrame.send(DESKTOP_X402.PAYER_CHANNEL);
      },
    },
    paidCopy(client, wallet),
    (progress) =>
      window.webContents.mainFrame.send(
        DESKTOP_X402.PROGRESS_CHANNEL,
        progress,
      ),
    resolveOffer.current,
  );
  const apiKeys = createUsdcApiHandlers(client, owner, writeClipboardText, {
    home: homedir(),
    environment,
    profile: app.getPath('userData'),
    sink,
  });
  ipcMain.handle(USDC_API.CHANNEL, (event, ...args: unknown[]) =>
    apiKeys.run(event, args),
  );
  ipcMain.handle(DESKTOP_X402.CHANNEL, (event, ...args: unknown[]) =>
    handle(event, args),
  );
  return () => {
    closeFunding();
    apiKeys.close();
    ipcMain.removeHandler(USDC_API.CHANNEL);
    ipcMain.removeHandler(DESKTOP_X402.CHANNEL);
  };
}
