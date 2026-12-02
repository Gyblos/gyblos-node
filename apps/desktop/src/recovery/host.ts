import { ipcMain, shell, type BrowserWindow } from 'electron';

import type { HomeEnvironment } from '@gyblos/config/home';
import { buyerSolBalance, localFundingRole } from '@gyblos/node/buyer-funding';
import { buyerRecoveryChannels } from '@gyblos/node/buyer-recovery-channels';
import type { BuyerApiPolicy } from '@gyblos/protocol/buyer-api';

import { x402Explorer } from '../x402-model';
import { DESKTOP_RECOVERY } from './constants';
import { recoveryHandlers } from './handlers';
import { recoveryIntentStore } from './intents';
import { recoveryRows } from './rows';
import { recoveryRunner } from './runner';

interface RecoveryOptions {
  window: BrowserWindow;
  profile: string;
  environment: HomeEnvironment;
  network: string;
  policy(): BuyerApiPolicy | null;
  listed(): Promise<ReadonlySet<string> | null>;
  step(channelId: string, payer: string): Promise<unknown>;
}
function retryAt() {
  return (
    Date.now() + DESKTOP_RECOVERY.RETRY_SECONDS * DESKTOP_RECOVERY.MS_PER_SECOND
  );
}
function recoverySchedule(
  options: RecoveryOptions,
  intents: ReturnType<typeof recoveryIntentStore>,
) {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let closed = false;
  const runner = recoveryRunner({
    intents,
    step: (channelId, payer) => options.step(channelId, payer),
    now: Date.now,
    schedule,
  });
  function schedule(at: number, channelId: string) {
    if (closed) return;
    const timer = setTimeout(
      () => {
        timers.delete(timer);
        const payer = options.policy()?.payer;
        if (!payer) return schedule(retryAt(), channelId);
        void runner.run(channelId, payer).then(
          (started) => {
            if (!started) schedule(retryAt(), channelId);
          },
          () => schedule(retryAt(), channelId),
        );
      },
      Math.max(0, at - Date.now()),
    );
    timers.add(timer);
  }
  return {
    runner,
    schedule,
    close() {
      closed = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}
function recoveryRowsReader(
  options: RecoveryOptions,
  intents: ReturnType<typeof recoveryIntentStore>,
) {
  const { environment } = options;
  return async () => {
    const policy = options.policy();
    const [channels, listed, current, role] = await Promise.all([
      buyerRecoveryChannels(environment),
      options.listed().catch(() => null),
      intents.read(),
      policy ? localFundingRole(environment, policy).catch(() => null) : null,
    ]);
    const solLamports =
      policy && role
        ? await buyerSolBalance(policy.payer, role.rpcUrl, policy.mint).catch(
            () => null,
          )
        : null;
    return recoveryRows({ channels, listed, intents: current, solLamports });
  };
}
const CHANNELS = [
  DESKTOP_RECOVERY.LIST_CHANNEL,
  DESKTOP_RECOVERY.START_CHANNEL,
  DESKTOP_RECOVERY.OPEN_CHANNEL,
] as const;
export function registerDesktopRecovery(options: RecoveryOptions) {
  const { window } = options;
  const intents = recoveryIntentStore(options.profile);
  const scheduled = recoverySchedule(options, intents);
  const handlers = recoveryHandlers({
    accepts: (event) =>
      !window.isDestroyed() &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame,
    payer: () => options.policy()?.payer ?? null,
    rows: recoveryRowsReader(options, intents),
    run: (channelId, payer) => scheduled.runner.run(channelId, payer),
    open: (signature) =>
      shell.openExternal(x402Explorer(signature, options.network)),
    now: Date.now,
  });
  ipcMain.handle(DESKTOP_RECOVERY.LIST_CHANNEL, (event, ...args: unknown[]) =>
    handlers.list(event, args),
  );
  ipcMain.handle(DESKTOP_RECOVERY.START_CHANNEL, (event, ...args: unknown[]) =>
    handlers.start(event, args),
  );
  ipcMain.handle(DESKTOP_RECOVERY.OPEN_CHANNEL, (event, ...args: unknown[]) =>
    handlers.openTransaction(event, args),
  );
  void intents.read().then(
    (held) => {
      for (const [channelId, intent] of Object.entries(held))
        if (!intent.done)
          scheduled.schedule(intent.readyAt ?? Date.now(), channelId);
    },
    () => {},
  );
  return () => {
    scheduled.close();
    for (const channel of CHANNELS) ipcMain.removeHandler(channel);
  };
}
