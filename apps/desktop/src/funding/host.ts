// Main-process wiring; renderer receives only its validated buyer address and atomic amounts.
import { clipboard, ipcMain, shell, type BrowserWindow } from 'electron';

import type { HomeEnvironment } from '@gyblos/config/home';
import { switchingCredit } from '@gyblos/node/buyer-funding';
import type {
  BuyerApiPolicy,
  BuyerSellerChoice,
  BuyerWalletBalance,
  PaidChannelEligibility,
} from '@gyblos/protocol/buyer-api';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import type { ChannelSettings } from '../channel-settings';
import { fundingHandlers } from './handlers';
import { FUNDING } from './model';
import { fundingBalanceReport, fundingReads } from './reads';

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
  wallet: (payer: string) => Promise<BuyerWalletBalance | null>,
  sink: DiagnosticSink | undefined,
  channels: () => ChannelSettings | undefined,
) {
  const handlers = fundingHandlers({
    accepts: (event) =>
      authorized() &&
      !window.isDestroyed() &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame,
    policy,
    ...fundingReads(environment, wallet),
    observed: fundingBalanceReport(sink),
    resolveOffer,
    fundable,
    welcome,
    switching: (current, seller, availableAtomic) => {
      if (!managed()) return Promise.resolve(null);
      const whenExhausted = channels()?.whenExhausted;
      return switchingCredit(
        environment,
        current,
        seller,
        availableAtomic === null || !whenExhausted
          ? undefined
          : { availableAtomic, whenExhausted, now: Date.now() },
      );
    },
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
