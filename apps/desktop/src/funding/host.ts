// Main-process wiring; renderer receives only its validated buyer address and atomic amounts.
import { clipboard, ipcMain, shell, type BrowserWindow } from 'electron';

import type { HomeEnvironment } from '@gyblos/config/home';
import {
  buyerSolBalance,
  buyerUsdcBalance,
  localFundingRole,
  switchingCredit,
} from '@gyblos/node/buyer-funding';
import type {
  BuyerApiPolicy,
  BuyerSellerChoice,
  PaidChannelEligibility,
} from '@gyblos/protocol/buyer-api';

import { fundingHandlers } from './handlers';
import { FUNDING } from './model';

export function registerFunding(
  window: BrowserWindow,
  environment: HomeEnvironment,
  policy: () => BuyerApiPolicy | null,
  managed: () => boolean,
  inspectChannel: (
    seller: BuyerSellerChoice,
  ) => Promise<PaidChannelEligibility>,
  prepareChannel: (seller: BuyerSellerChoice) => Promise<boolean>,
  resolveOffer: (id: string) => Promise<BuyerSellerChoice | undefined>,
  fundable: (payer: string) => Promise<boolean>,
  welcome: (policy: BuyerApiPolicy) => Promise<boolean>,
  authorized: () => boolean,
) {
  const handlers = fundingHandlers({
    accepts: (event) =>
      authorized() &&
      !window.isDestroyed() &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame,
    policy,
    rpcUrl: async (current) =>
      (await localFundingRole(environment, current))?.rpcUrl ?? null,
    balance: (payer, url, mint) => buyerUsdcBalance(payer, url, mint),
    lamports: (payer, url, mint) => buyerSolBalance(payer, url, mint),
    resolveOffer,
    fundable,
    welcome,
    switching: (current, seller) =>
      managed()
        ? switchingCredit(environment, current, seller)
        : Promise.resolve(null),
    remaining: (_current, seller) => inspectChannel(seller),
    prepare: (seller) => prepareChannel(seller),
    copy: (text) => clipboard.writeText(text),
    open: (url) => shell.openExternal(url),
  });
  ipcMain.handle(FUNDING.balance, (event, ...args: unknown[]) =>
    handlers.balance(event, args),
  );
  ipcMain.handle(FUNDING.copy, (event, ...args: unknown[]) =>
    handlers.copy(event, args),
  );
  ipcMain.handle(FUNDING.faucet, (event, ...args: unknown[]) =>
    handlers.faucet(event, args),
  );
  ipcMain.handle(FUNDING.prepare, (event, ...args: unknown[]) =>
    handlers.prepare(event, args),
  );
  return () => {
    ipcMain.removeHandler(FUNDING.balance);
    ipcMain.removeHandler(FUNDING.copy);
    ipcMain.removeHandler(FUNDING.faucet);
    ipcMain.removeHandler(FUNDING.prepare);
  };
}
