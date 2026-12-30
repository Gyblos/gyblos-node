// Main-frame bridge and private budget storage; the buyer runs as an isolated executable.
import { join } from 'node:path';

import { app, utilityProcess, type BrowserWindow } from 'electron';

import { RECOVERY_ENV } from '@gyblos/config/desktop-login';
import { desktopX402Paths } from '@gyblos/config/home-desktop';
import type { SolanaNetwork } from '@gyblos/config/network';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import {
  BUYER_SIDECAR,
  type ChannelCloseReply,
} from '@gyblos/protocol/buyer-api';
import {
  acquireProcessLock,
  readPrivateFile,
  writePrivateFile,
  type ProcessLock,
} from '@gyblos/runtime/private-file';

import { registerBuyerIpc } from './buyer-ipc';
import { closeThroughBuyer } from './channels/close';
import { CHANNEL_CLOSE_LIMITS } from './channels/constants';
import { desktopAnalytics } from './client-analytics';
import { desktopDiagnostics } from './desktop-diagnostics';
import { payerSync } from './payer-sync';
import {
  DESKTOP_RECOVERY,
  RECOVERY_CODE_LEVELS,
  RECOVERY_CODES,
  RECOVERY_DIAGNOSTICS,
  RECOVERY_PHASES,
} from './recovery/constants';
import { RecoveryPayerError } from './recovery/errors';
import { X402Budget } from './x402-budget';
import { X402Client, type CreditPort } from './x402-client';
import { buyerEnvironment, ManagedBuyer } from './x402-managed';
import {
  channelTermsRefusal,
  DESKTOP_X402,
  PaidSellerLimitError,
} from './x402-model';
import { readSidecarJson } from './x402-sidecar-read';
import { automaticBuyer, type ChannelTerms } from './x402-startup';
import { PAYER_REBIND, type PayerRebind } from './x402/constants';

interface PayingWallet {
  active(): Promise<string | null>;
  payingKey(address: string): Promise<Uint8Array | null>;
  fundable(payer: string): boolean;
  onChange(listener: () => Promise<unknown>): () => void;
}
function channelTermsWriter(
  write: (
    args: string[],
    failure: string,
    refusal: (code: number | null) => Error | undefined,
  ) => Promise<void>,
) {
  return {
    setChannelTerms: (terms: ChannelTerms) =>
      write(
        [BUYER_SIDECAR.SET_CHANNELS, JSON.stringify(terms)],
        'Could not save the payment channel settings.',
        channelTermsRefusal,
      ),
  };
}
function managedBuyer(
  profile: string,
  directory: string,
  client: X402Client,
  budget: X402Budget,
  connected: () => void,
  network: SolanaNetwork,
  recoveryOnly: boolean,
) {
  const environment = buyerEnvironment(
    profile,
    process.env.GYBLOS_RELAY_TOKEN || undefined,
    process.env,
    // Packaged releases upload receipts to the metrics collector; development runs do not.
    app.isPackaged ? app.getVersion() : undefined,
    network,
  );
  const fork = (args: string[], output = false) =>
    utilityProcess.fork(join(directory, DESKTOP_X402.SERVICE_FILE), args, {
      cwd: profile,
      stdio: output ? ['ignore', 'pipe', 'ignore'] : 'ignore',
      env: recoveryOnly
        ? { ...environment, [RECOVERY_ENV]: RECOVERY_ENV }
        : environment,
    });
  const read = (args: string[]) => readSidecarJson(fork(args, true));
  const write = (
    args: string[],
    failure: string,
    refusal?: (code: number | null) => Error | undefined,
  ) =>
    new Promise<void>((resolve, reject) => {
      const writer = fork(args);
      const timeout = setTimeout(() => writer.kill(), DESKTOP_X402.START_MS);
      writer.once('exit', (code) => {
        clearTimeout(timeout);
        if (code === 0) resolve();
        else reject(refusal?.(code) ?? new Error(failure));
      });
    });
  const service = new ManagedBuyer(
    (_home, _token, maxAtomic, autoPrices) =>
      fork(
        maxAtomic === undefined
          ? []
          : [
              maxAtomic,
              ...(autoPrices === undefined ? [] : [JSON.stringify(autoPrices)]),
            ],
      ),
    () => client.disconnect(),
  );
  const managed = automaticBuyer(
    {
      start: (maxAtomic, autoPrices) =>
        service.start(profile, undefined, maxAtomic, autoPrices),
      stop: () => service.stop(),
      stopWhenIdle: () =>
        service.stopWhenIdle(() => {
          if (!client.policy()) void managed.start().catch(() => {});
        }),
      retireWhenIdle: () =>
        service.retireWhenIdle(() => {
          if (!client.policy()) void managed.start().catch(() => {});
        }),
      setWhenExhausted: (setting) =>
        write(
          [BUYER_SIDECAR.SET_WHEN_EXHAUSTED, JSON.stringify(setting)],
          'Could not save the payment channel setting.',
        ),
      readChannelSettings: () => read([BUYER_SIDECAR.CHANNEL_SETTINGS]),
      setMaxChannels: (count) =>
        write(
          [BUYER_SIDECAR.SET_MAX_CHANNELS, String(count)],
          'Could not save the most channels open at once.',
        ),
      ...channelTermsWriter(write),
      setPayer: (address) =>
        write(
          [BUYER_SIDECAR.SET_PAYER, address],
          'Could not change the paying wallet.',
        ),
      connected,
      close: () => service.close(),
    },
    client,
    budget,
  );
  return {
    environment,
    managed,
    fork,
    post: (message: unknown) => service.post(message),
    listen: (callback: (message: unknown) => void) => service.listen(callback),
  };
}
function recoveredStep(message: unknown, channelId: string) {
  if (
    !message ||
    typeof message !== 'object' ||
    !('kind' in message) ||
    message.kind !== BUYER_SIDECAR.RECOVERED ||
    !('result' in message)
  )
    return undefined;
  const result = message.result;
  if (result === null) return { result };
  return result &&
    typeof result === 'object' &&
    'channelId' in result &&
    result.channelId === channelId
    ? { result }
    : undefined;
}
function recoveryWorker(
  fork: (args: string[]) => ReturnType<typeof utilityProcess.fork>,
) {
  return (channelId: string, key: Uint8Array) =>
    new Promise<unknown>((resolve, reject) => {
      const worker = fork([BUYER_SIDECAR.RECOVER, channelId]);
      let answer: { result: unknown } | undefined;
      const timeout = setTimeout(() => worker.kill(), DESKTOP_RECOVERY.RUN_MS);
      worker.on('spawn', () => {
        const bytes = Array.from(key);
        try {
          worker.postMessage({ kind: BUYER_SIDECAR.PAYER, key: bytes });
        } catch {
          worker.kill();
        } finally {
          bytes.fill(0);
          key.fill(0);
        }
      });
      worker.on('message', (message) => {
        answer = recoveredStep(message, channelId) ?? answer;
      });
      worker.once('exit', (code) => {
        clearTimeout(timeout);
        if (code === 0 && answer) resolve(answer.result);
        else reject(new Error('The withdraw did not finish.'));
      });
    });
}
function recoveryStep(
  wallet: PayingWallet,
  managed: { recover(run: () => Promise<unknown>): Promise<unknown> },
  fork: Parameters<typeof recoveryWorker>[0],
) {
  const recover = recoveryWorker(fork);
  return async (channelId: string, payer: string) => {
    const key = await wallet.payingKey(payer).catch(() => null);
    if (!key) throw new RecoveryPayerError();
    try {
      return await managed.recover(() => recover(channelId, key));
    } finally {
      key.fill(0);
    }
  };
}
async function rebindOutcome(
  change: () => Promise<void>,
): Promise<PayerRebind> {
  try {
    await change();
    return PAYER_REBIND.CHANGED;
  } catch (error) {
    return error instanceof PaidSellerLimitError
      ? PAYER_REBIND.DEFERRED
      : PAYER_REBIND.REFUSED;
  }
}
function syncPayingWallet(
  wallet: PayingWallet,
  client: X402Client,
  post: (message: unknown) => boolean,
  rebind: (address: string) => Promise<void>,
  window: BrowserWindow,
) {
  const sync = payerSync({
    active: () => wallet.active(),
    key: (address) => wallet.payingKey(address),
    payer: () => (client.managed() ? (client.policy()?.payer ?? null) : null),
    deliver(key) {
      const bytes = Array.from(key);
      try {
        return post({ kind: BUYER_SIDECAR.PAYER, key: bytes });
      } finally {
        bytes.fill(0);
      }
    },
    rebind: (address) => rebindOutcome(() => rebind(address)),
    bound: () => {
      if (!window.isDestroyed())
        window.webContents.mainFrame.send(DESKTOP_X402.PAYER_CHANNEL);
    },
  });
  return { sync, unsubscribe: wallet.onChange(() => sync(true)) };
}
function ownedBudget(profile: string) {
  const paths = desktopX402Paths(profile);
  let ownership: Promise<ProcessLock> | null = null;
  const budget = new X402Budget(
    {
      async read() {
        ownership ??= acquireProcessLock(paths.lock);
        await ownership;
        return readPrivateFile(paths.state, DESKTOP_X402.MAX_BYTES);
      },
      async write(text) {
        const lock = await ownership;
        if (!lock) throw new Error('Storage unavailable');
        await lock.verify();
        await writePrivateFile(paths.state, text, DESKTOP_X402.MAX_BYTES);
      },
    },
    desktopOpening({ GYBLOS_HOME: profile }),
  );
  return {
    budget,
    release: async () => (await ownership?.catch(() => null))?.release(),
  };
}
function channelCloser(
  post: (message: unknown) => boolean,
  listen: (callback: (message: unknown) => void) => (() => void) | null,
) {
  return (nodeId: string, late: (reply: ChannelCloseReply) => void) =>
    closeThroughBuyer(
      { post, listen },
      nodeId,
      CHANNEL_CLOSE_LIMITS.replyMs,
      late,
    );
}
export function registerDesktopX402(
  window: BrowserWindow,
  profile: string,
  directory: string,
  resolveOffer:
    | ReturnType<typeof import('./catalog/host').registerNetworkCatalog>
    | undefined,
  wallet: PayingWallet,
  network: SolanaNetwork,
  sink: import('@gyblos/runtime/diagnostics').DiagnosticSink | undefined,
  welcome: CreditPort,
  authorized: () => boolean,
) {
  const { budget, release } = ownedBudget(profile);
  const meter = desktopAnalytics(profile, process.env);
  const client = new X402Client(budget, fetch, network, sink, welcome, meter);
  let connected = () => {};
  const { environment, managed, fork, post, listen } = managedBuyer(
    profile,
    directory,
    client,
    budget,
    () => connected(),
    network,
    !resolveOffer,
  );
  client.listen = listen;
  const { sync, unsubscribe } = syncPayingWallet(
    wallet,
    client,
    post,
    (address) => managed.rebindPayer(address),
    window,
  );
  connected = () => void sync();
  const detach = resolveOffer
    ? registerBuyerIpc({
        authorized,
        window,
        environment,
        client,
        budget,
        resolveOffer,
        wallet,
        managed,
        sink,
      })
    : undefined;
  if (!resolveOffer) {
    const report = desktopDiagnostics({
      ...RECOVERY_DIAGNOSTICS,
      phases: [RECOVERY_PHASES.START],
      codes: [RECOVERY_CODES.STATE_FAILED],
      sink,
    });
    void managed
      .start()
      .catch(() =>
        report(
          RECOVERY_PHASES.START,
          RECOVERY_CODES.STATE_FAILED,
          RECOVERY_CODE_LEVELS[RECOVERY_CODES.STATE_FAILED],
        ),
      );
  }
  return {
    policy: () => client.policy(),
    recover: recoveryStep(wallet, managed, fork),
    closeChannel: channelCloser(post, listen),
    retire: () => managed.retire(),
    async close() {
      unsubscribe();
      detach?.();
      await Promise.all([client.close(), managed.close()]);
      await release();
    },
  };
}
