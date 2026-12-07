// Main-frame bridge and private budget storage; the buyer runs as an isolated executable.
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  app,
  clipboard,
  ipcMain,
  shell,
  utilityProcess,
  type BrowserWindow,
} from 'electron';

import { desktopX402Paths } from '@gyblos/config/home-desktop';
import type { SolanaNetwork } from '@gyblos/config/network';
import { reviewDesktopCharge } from '@gyblos/node/buyer-funding';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import { BUYER_SIDECAR } from '@gyblos/protocol/buyer-api';
import {
  acquireProcessLock,
  readPrivateFile,
  writePrivateFile,
  type ProcessLock,
} from '@gyblos/runtime/private-file';

import { registerFunding } from './funding/host';
import { payerSync } from './payer-sync';
import { DESKTOP_RECOVERY } from './recovery/constants';
import { RecoveryPayerError } from './recovery/errors';
import { createUsdcApiHandlers } from './usdc-api-handlers';
import { USDC_API } from './usdc-api-model';
import { X402Budget } from './x402-budget';
import { X402Client } from './x402-client';
import { createX402Handlers } from './x402-handlers';
import { buyerEnvironment, ManagedBuyer } from './x402-managed';
import {
  channelTermsRefusal,
  DESKTOP_X402,
  PaidSellerLimitError,
} from './x402-model';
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
      env: environment,
    });
  const read = (args: string[]) =>
    new Promise<unknown>((resolve) => {
      const reader = fork(args, true);
      let text = '';
      let status: number | null = null;
      let ended = !reader.stdout;
      const finish = () => {
        if (status === null || !ended) return;
        clearTimeout(timeout);
        try {
          resolve(status === 0 ? JSON.parse(text) : undefined);
        } catch {
          resolve(undefined);
        }
      };
      const timeout = setTimeout(() => {
        reader.kill();
        text = '';
        status = 1;
        ended = true;
        finish();
      }, DESKTOP_X402.START_MS);
      reader.stdout?.on('data', (chunk: Buffer) => {
        const room = DESKTOP_X402.SETTINGS_BYTES - Buffer.byteLength(text);
        if (room > 0) text += chunk.subarray(0, room).toString('utf8');
      });
      reader.stdout?.once('end', () => {
        ended = true;
        finish();
      });
      reader.once('exit', (code) => {
        status ??= code;
        finish();
      });
    });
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
  });
  return { sync, unsubscribe: wallet.onChange(() => sync(true)) };
}
function frameOwner(window: BrowserWindow) {
  return {
    contents: window.webContents,
    mainFrame: () => window.webContents.mainFrame,
    destroyed: () => window.isDestroyed(),
  };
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
function paidCopy(client: X402Client, wallet: PayingWallet) {
  return (value: string) => {
    if (value === client.policy()?.payer && !wallet.fundable(value))
      throw new Error('Unlock the paying wallet before copying it.');
    return clipboard.writeText(value);
  };
}
export function registerDesktopX402(
  window: BrowserWindow,
  profile: string,
  directory: string,
  resolveOffer: ReturnType<
    typeof import('./catalog/host').registerNetworkCatalog
  >,
  wallet: PayingWallet,
  network: SolanaNetwork,
) {
  const { budget, release } = ownedBudget(profile);
  const client = new X402Client(budget, fetch, network);
  let connected = () => {};
  const { environment, managed, fork, post } = managedBuyer(
    profile,
    directory,
    client,
    budget,
    () => connected(),
    network,
  );
  const { sync, unsubscribe } = syncPayingWallet(
    wallet,
    client,
    post,
    (address) => managed.rebindPayer(address),
  );
  connected = () => void sync();
  const closeFunding = registerFunding(
    window,
    environment,
    () => client.policy(),
    () => client.managed(),
    (seller) => client.inspectChannel(seller),
    resolveOffer.current,
    async (payer) => wallet.fundable(payer),
  );
  const owner = frameOwner(window);
  const handle = createX402Handlers(
    client,
    budget,
    owner,
    (url) => shell.openExternal(url),
    {
      ...managed,
      review: (ref, policy, signal) =>
        reviewDesktopCharge(environment, ref, policy, signal),
    },
    paidCopy(client, wallet),
    (progress) =>
      window.webContents.mainFrame.send(
        DESKTOP_X402.PROGRESS_CHANNEL,
        progress,
      ),
    resolveOffer.current,
  );
  const apiKeys = createUsdcApiHandlers(
    client,
    owner,
    (text) => clipboard.writeText(text),
    { home: homedir(), environment },
  );
  ipcMain.handle(USDC_API.CHANNEL, (event, ...args: unknown[]) =>
    apiKeys.run(event, args),
  );
  ipcMain.handle(USDC_API.REVEAL_CHANNEL, (event, ...args: unknown[]) =>
    apiKeys.reveal(event, args),
  );
  ipcMain.handle(DESKTOP_X402.CHANNEL, (event, ...args: unknown[]) =>
    handle(event, args),
  );
  return {
    policy: () => client.policy(),
    recover: recoveryStep(wallet, managed, fork),
    retire: () => managed.retire(),
    async close() {
      unsubscribe();
      closeFunding();
      apiKeys.close();
      ipcMain.removeHandler(USDC_API.CHANNEL);
      ipcMain.removeHandler(USDC_API.REVEAL_CHANNEL);
      await client.close();
      await managed.close();
      ipcMain.removeHandler(DESKTOP_X402.CHANNEL);
      await release();
    },
  };
}
