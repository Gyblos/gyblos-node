import { ipcMain, shell, type BrowserWindow } from 'electron';

import type { HomeEnvironment } from '@gyblos/config/home';
import type { SolanaNetwork } from '@gyblos/config/network';
import { buyerSolBalance, localFundingRole } from '@gyblos/node/buyer-funding';
import { buyerRecoveryChannels } from '@gyblos/node/buyer-recovery-channels';
import type {
  BuyerApiPolicy,
  ChannelCloseReply,
} from '@gyblos/protocol/buyer-api';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { registerDesktopChannels } from '../channels/host';
import { RESPONSE_METRICS } from '../constants';
import { desktopDiagnostics } from '../desktop-diagnostics';
import { x402Explorer } from '../x402-model';
import {
  DESKTOP_RECOVERY,
  RECOVERY_CODE_LEVELS,
  RECOVERY_CODES,
  RECOVERY_DIAGNOSTICS,
  RECOVERY_PHASES,
  type RecoveryCode,
  type RecoveryPhase,
} from './constants';
import { recoveryHandlers } from './handlers';
import { recoveryIntentStore } from './intents';
import { recoveryRows } from './rows';
import { recoveryRunner } from './runner';

interface RecoveryOptions {
  window: BrowserWindow;
  profile: string;
  environment: HomeEnvironment;
  network: SolanaNetwork;
  sink: DiagnosticSink | undefined;
  policy(): BuyerApiPolicy | null;
  listed(): Promise<ReadonlySet<string> | null>;
  step(channelId: string, payer: string): Promise<unknown>;
  close(
    nodeId: string,
    late: (reply: ChannelCloseReply) => void,
  ): Promise<ChannelCloseReply>;
}
type Report = (phase: RecoveryPhase, code: RecoveryCode) => void;
function retryAt() {
  return (
    Date.now() + DESKTOP_RECOVERY.RETRY_SECONDS * RESPONSE_METRICS.MS_PER_SECOND
  );
}
async function liveChannels(environment: HomeEnvironment) {
  return new Set(
    (await buyerRecoveryChannels(environment)).map((row) => row.channelId),
  );
}
function recoverySchedule(
  options: RecoveryOptions,
  intents: ReturnType<typeof recoveryIntentStore>,
  report: Report,
) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let closed = false;
  const runner = recoveryRunner({
    intents,
    step: (channelId, payer) => options.step(channelId, payer),
    now: Date.now,
    schedule,
    cancel(channelId) {
      clearTimeout(timers.get(channelId));
      timers.delete(channelId);
    },
    report: (code) => report(RECOVERY_PHASES.STEP, code),
  });
  function schedule(at: number, channelId: string) {
    if (closed) return;
    clearTimeout(timers.get(channelId));
    const timer = setTimeout(
      () => {
        timers.delete(channelId);
        const payer = options.policy()?.payer;
        if (!payer) return schedule(retryAt(), channelId);
        void runner.run(channelId, payer, true).then((started) => {
          if (!started) schedule(retryAt(), channelId);
        });
      },
      Math.max(0, at - Date.now()),
    );
    timers.set(channelId, timer);
  }
  return {
    runner,
    schedule,
    close() {
      closed = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
function recoveryRowsReader(
  options: RecoveryOptions,
  intents: ReturnType<typeof recoveryIntentStore>,
  report: Report,
) {
  const { environment } = options;
  return async () => {
    const policy = options.policy();
    const [channels, listed, current, role] = await Promise.all([
      buyerRecoveryChannels(environment),
      options.listed().catch(() => null),
      intents.read().catch(() => {
        report(RECOVERY_PHASES.LIST, RECOVERY_CODES.STATE_FAILED);
        return {};
      }),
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
  const { window, environment } = options;
  const diagnostics = desktopDiagnostics({
    ...RECOVERY_DIAGNOSTICS,
    phases: Object.values(RECOVERY_PHASES),
    codes: Object.values(RECOVERY_CODES),
    sink: options.sink,
  });
  const report: Report = (phase, code) =>
    diagnostics(phase, code, RECOVERY_CODE_LEVELS[code]);
  const intents = recoveryIntentStore(options.profile, () =>
    liveChannels(environment),
  );
  const scheduled = recoverySchedule(options, intents, report);
  const handlers = recoveryHandlers({
    accepts: (event) =>
      !window.isDestroyed() &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame,
    payer: () => options.policy()?.payer ?? null,
    rows: recoveryRowsReader(options, intents, report),
    run: (channelId, payer) => scheduled.runner.run(channelId, payer),
    open: (signature) =>
      shell.openExternal(x402Explorer(signature, options.network)),
    now: Date.now,
    failed: (phase) => report(phase, RECOVERY_CODES.HANDLER_FAILED),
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
  const closeChannels = registerDesktopChannels({
    window,
    environment,
    sink: options.sink,
    policy: options.policy,
    close: options.close,
    async withdraw(channelId) {
      const held = (await intents.read())[channelId];
      if (!held || held.done || held.halted)
        await intents.update(channelId, { startedAt: Date.now() });
      scheduled.schedule(Date.now(), channelId);
    },
    async requested() {
      const held = Object.entries(await intents.read());
      return new Set(
        held
          .filter(([, intent]) => intent.requested && !intent.done)
          .map(([channelId]) => channelId),
      );
    },
  });
  void Promise.all([intents.read(), liveChannels(environment)]).then(
    ([held, live]) => scheduled.runner.resume(held, live),
    () => report(RECOVERY_PHASES.STEP, RECOVERY_CODES.STATE_FAILED),
  );
  return () => {
    scheduled.close();
    closeChannels();
    for (const channel of CHANNELS) ipcMain.removeHandler(channel);
  };
}
