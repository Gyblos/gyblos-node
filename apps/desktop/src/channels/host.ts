import { ipcMain, type BrowserWindow } from 'electron';

import type { HomeEnvironment } from '@gyblos/config/home';
import {
  listBuyerChannels,
  readWalletChannels,
} from '@gyblos/node/buyer-channels';
import { buyerSolBalance, localFundingRole } from '@gyblos/node/buyer-funding';
import type {
  BuyerApiPolicy,
  ChannelCloseReply,
} from '@gyblos/protocol/buyer-api';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { DESKTOP_CHANNELS } from '../channels-model';
import { desktopDiagnostics } from '../desktop-diagnostics';
import { desktopChannelClose, desktopChannelRetry } from './close';
import {
  CHANNEL_CLOSE_CODES,
  CHANNEL_CLOSE_DIAGNOSTICS,
  CHANNEL_CLOSE_PHASES,
  CHANNEL_LIST_CODES,
  CHANNEL_LIST_DIAGNOSTICS,
  CHANNEL_LIST_PHASES,
  type ChannelClosePhase,
} from './constants';
import { channelCloseHandlers, channelListHandlers } from './handlers';
import { desktopChannelList } from './list';
import { solReads, walletScans } from './scans';

async function solLamports(
  environment: HomeEnvironment,
  policy: BuyerApiPolicy | null,
) {
  if (!policy) return null;
  const role = await localFundingRole(environment, policy);
  return role ? buyerSolBalance(policy.payer, role.rpcUrl, policy.mint) : null;
}
export function registerDesktopChannels(options: {
  authorized(): boolean;
  window: BrowserWindow;
  environment: HomeEnvironment;
  sink: DiagnosticSink | undefined;
  policy(): BuyerApiPolicy | null;
  close(
    nodeId: string,
    late: (reply: ChannelCloseReply) => void,
  ): Promise<ChannelCloseReply | null>;
  withdraw(channelId: string): Promise<void>;
  retry(channelId: string): Promise<boolean>;
  requested(): Promise<ReadonlySet<string>>;
}) {
  const { window, environment } = options;
  const diagnostics = desktopDiagnostics({
    component: CHANNEL_LIST_DIAGNOSTICS.component,
    operation: CHANNEL_LIST_DIAGNOSTICS.operation,
    phases: Object.values(CHANNEL_LIST_PHASES),
    codes: Object.values(CHANNEL_LIST_CODES),
    sink: options.sink,
  });
  let unread = false;
  const scan = async () => {
    const found = await readWalletChannels(environment).catch(() => null);
    if (!found && !unread)
      diagnostics(
        CHANNEL_LIST_PHASES.ELSEWHERE,
        CHANNEL_LIST_CODES.ELSEWHERE_UNREAD,
        DIAGNOSTIC_LEVELS.WARN,
      );
    unread = !found;
    return found;
  };
  const wallet = () => {
    const policy = options.policy();
    return policy ? policy.network + policy.payer : '';
  };
  const scans = walletScans({ scan, now: Date.now, wallet });
  const sol = solReads({
    read: () => solLamports(environment, options.policy()),
    wallet,
  });
  const handlers = channelListHandlers({
    accepts: (event) =>
      options.authorized() &&
      !window.isDestroyed() &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame,
    list: (read) =>
      desktopChannelList({
        environment,
        now: Date.now,
        solLamports: () => sol(read.scan),
        requested: () => options.requested().catch(() => new Set<string>()),
        reading: (rows) => scans(rows, read),
      }),
    failed: (phase) =>
      diagnostics(
        phase,
        CHANNEL_LIST_CODES.LIST_FAILED,
        CHANNEL_LIST_DIAGNOSTICS.level,
      ),
  });
  ipcMain.handle(DESKTOP_CHANNELS.LIST_CHANNEL, (event, ...args: unknown[]) =>
    handlers.list(event, args),
  );
  const closing = registerChannelClose(options);
  return () => {
    closing();
    ipcMain.removeHandler(DESKTOP_CHANNELS.LIST_CHANNEL);
  };
}
function registerChannelClose(
  options: Parameters<typeof registerDesktopChannels>[0],
) {
  const { window, environment } = options;
  const diagnostics = desktopDiagnostics({
    component: CHANNEL_CLOSE_DIAGNOSTICS.component,
    operation: CHANNEL_CLOSE_DIAGNOSTICS.operation,
    phases: Object.values(CHANNEL_CLOSE_PHASES),
    codes: Object.values(CHANNEL_CLOSE_CODES),
    sink: options.sink,
  });
  const rows = () => listBuyerChannels(environment, Date.now());
  const failed = (phase: ChannelClosePhase) =>
    diagnostics(
      phase,
      phase === CHANNEL_CLOSE_PHASES.RETRY
        ? CHANNEL_CLOSE_CODES.RETRY_FAILED
        : CHANNEL_CLOSE_CODES.CLOSE_FAILED,
      CHANNEL_CLOSE_DIAGNOSTICS.level,
    );
  const handlers = channelCloseHandlers({
    accepts: (event) =>
      options.authorized() &&
      !window.isDestroyed() &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame,
    close: desktopChannelClose({
      rows,
      close: options.close,
      withdraw: options.withdraw,
      lateFailed: () => failed(CHANNEL_CLOSE_PHASES.LATE_WITHDRAW),
    }),
    retry: desktopChannelRetry({ rows, retry: options.retry }),
    failed,
  });
  ipcMain.handle(DESKTOP_CHANNELS.CLOSE_CHANNEL, (event, ...args: unknown[]) =>
    handlers.close(event, args),
  );
  ipcMain.handle(DESKTOP_CHANNELS.RETRY_CHANNEL, (event, ...args: unknown[]) =>
    handlers.retry(event, args),
  );
  return () => {
    ipcMain.removeHandler(DESKTOP_CHANNELS.CLOSE_CHANNEL);
    ipcMain.removeHandler(DESKTOP_CHANNELS.RETRY_CHANNEL);
  };
}
