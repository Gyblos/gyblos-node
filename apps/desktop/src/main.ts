import { mkdtempSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  app,
  BrowserWindow,
  ipcMain,
  nativeTheme,
  net,
  protocol,
} from 'electron';

import { desktopNetworkProfile } from '@gyblos/config/home-desktop';
import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';
import { openLocalDiagnostics } from '@gyblos/node/diagnostics-startup';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { registerAppHostServices } from './app-host';
import { registerNetworkCatalog } from './catalog/host';
import { registerChatArchive } from './chat-archive-host';
import { refusalMessage, refusedSwitch } from './command-line';
import { DESKTOP, PROBE_STATUS, STARTUP_WINDOW } from './constants';
import { registerLogin } from './login-host';
import { networkFailure } from './network/diagnostics';
import { registerDesktopNetwork, reloadDesktopWindow } from './network/host';
import { networkSelector } from './network/session';
import { desktopNetworkStore } from './network/store';
import { registerDesktopNode } from './node-host';
import { registerDesktopOnboarding } from './onboarding-host';
import { probeInUtility } from './probe-host';
import { failedProbe, type ProbeResult } from './probe-model';
import { registerDesktopPromo } from './promo-host';
import { registerDesktopRecovery } from './recovery/host';
import {
  RENDERER_PRIVILEGES,
  RENDERER_PROTOCOL,
  rendererRequestPath,
  rendererUrl,
} from './renderer-protocol';
import { releaseClipboardSecret } from './secret-clipboard-electron';
import { registerDesktopSecrets } from './secret-clipboard-host';
import { cleanupDesktopSession } from './session-cleanup';
import { armSmokeWatchdog } from './smoke-watchdog';
import { registerStartupProgress } from './startup-progress-host';
import { settleDesktopStartup, startupHandoff } from './startup-window';
import { BRAND_COLORS } from './theme';
import { registerDesktopUpdate } from './update-host';
import { WALLET } from './wallet/constants';
import { registerDesktopWallet } from './wallet/host';
import {
  focusExistingWindow,
  prepareWalletProfile,
  waitForWalletBeforeQuit,
} from './wallet/lifecycle';
import { dockIconFile, windowChrome, windowPreferences } from './window-chrome';
import { registerDesktopX402 } from './x402-host';

function createProbeWindow(startup = false) {
  const window = new BrowserWindow({
    ...windowChrome(process.platform, startup),
    title: DESKTOP.TITLE,
    width: startup ? STARTUP_WINDOW.WIDTH : DESKTOP.WIDTH,
    height: startup ? STARTUP_WINDOW.HEIGHT : DESKTOP.HEIGHT,
    minWidth: startup ? STARTUP_WINDOW.WIDTH : DESKTOP.MIN_WIDTH,
    minHeight: startup ? STARTUP_WINDOW.HEIGHT : DESKTOP.MIN_HEIGHT,
    show: false,
    resizable: !startup,
    backgroundColor: nativeTheme.shouldUseDarkColors
      ? BRAND_COLORS.panel
      : BRAND_COLORS.panelLight,
    webPreferences: windowPreferences(
      join(__dirname, 'preload.cjs'),
      app.isPackaged,
    ),
  });
  const session = window.webContents.session;
  session.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  session.setPermissionCheckHandler(() => false);
  session.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, callback) => callback({ cancel: true }),
  );
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  return window;
}

async function loadDesktopWindows(
  window: BrowserWindow,
  loading: BrowserWindow | null,
  signal: AbortSignal,
) {
  if (!loading) {
    await window.loadURL(`${rendererUrl()}?probe=1`);
    return;
  }
  const handoff = startupHandoff(
    window,
    loading,
    signal,
    registerStartupProgress(loading, signal),
  );
  handoff.prepared();
  try {
    await loading.loadURL(
      `${rendererUrl()}?${STARTUP_WINDOW.QUERY}=${STARTUP_WINDOW.QUERY_VALUE}`,
    );
    if (handoff.cancelled()) return;
    await window.loadURL(rendererUrl());
  } catch (error) {
    if (handoff.cancelled()) return;
    if (!loading.isDestroyed()) loading.destroy();
    throw error;
  }
}

type DesktopServices = {
  wallet: ReturnType<typeof registerDesktopWallet> | undefined;
  node: ReturnType<typeof registerDesktopNode> | null;
  chats: ReturnType<typeof registerChatArchive> | null;
  x402: ReturnType<typeof registerDesktopX402> | null;
  shuttingDown?: Promise<void>;
  finishLogin?: () => Promise<void>;
  recovery: (() => void) | null;
  promo: (() => void) | null;
  diagnostics: Awaited<ReturnType<typeof openLocalDiagnostics>> | null;
};
async function createDesktopServices(smoke: boolean): Promise<DesktopServices> {
  const profile = app.getPath('userData');
  return {
    wallet: undefined,
    node: null,
    chats: null,
    x402: null,
    recovery: null,
    promo: null,
    diagnostics: smoke
      ? null
      : await openLocalDiagnostics(
          { GYBLOS_HOME: profile },
          P2P_ROLES.BUYER,
          profile,
        ),
  };
}
function installDesktopServices(
  services: DesktopServices,
  window: BrowserWindow,
  smoke: boolean,
  signal: AbortSignal,
  network: SolanaNetwork,
) {
  const sink = services.diagnostics?.write;
  const wallet = registerDesktopWallet(
    window,
    join(app.getPath('appData'), WALLET.ROOT),
    smoke,
    signal,
    smoke ? undefined : { GYBLOS_HOME: app.getPath('userData') },
    sink,
  );
  services.wallet = wallet;
  registerDesktopSecrets(window);
  if (!smoke) {
    const profile = app.getPath('userData');
    const resolveOffer = registerNetworkCatalog(window, signal, network);
    registerDesktopUpdate(window, signal);
    registerDesktopOnboarding(window, signal, profile);
    services.chats = registerChatArchive(window, profile);
    const openBuyer = (selected: SolanaNetwork) => {
      if (services.shuttingDown) return;
      const home = desktopNetworkProfile(profile, selected);
      prepareWalletProfile(home);
      const x402 = registerDesktopX402(
        window,
        home,
        __dirname,
        resolveOffer,
        wallet,
        selected,
        sink,
      );
      services.x402 = x402;
      services.recovery = registerDesktopRecovery({
        window,
        profile: home,
        environment: { GYBLOS_HOME: home },
        network: selected,
        sink,
        policy: () => x402.policy(),
        listed: () => resolveOffer.listedSellers(),
        step: (channelId, payer) => x402.recover(channelId, payer),
        close: (nodeId, late) => x402.closeChannel(nodeId, late),
      });
      services.promo?.();
      services.promo = registerDesktopPromo({
        window,
        directory: __dirname,
        profile: home,
        environment: { GYBLOS_HOME: home },
      });
    };
    openBuyer(network);
    const store = desktopNetworkStore(profile);
    const selector = networkSelector({
      initial: network,
      async retire() {
        const current = services.x402;
        if (!current || !(await current.retire())) return false;
        services.x402 = null;
        services.recovery?.();
        services.recovery = null;
        services.promo?.();
        services.promo = null;
        await current.close().catch(() => {});
        return true;
      },
      persist: (selected) => store.write(selected),
      async open(selected) {
        resolveOffer.select(selected);
        openBuyer(selected);
      },
      reload: () => reloadDesktopWindow(window),
      relaunch() {
        app.relaunch();
        app.quit();
      },
      failed: networkFailure(sink),
    });
    registerDesktopNetwork(window, selector);
    registerAppHostServices(window, signal, sink, selector.current);
    services.node = registerDesktopNode(window, __dirname, signal);
  }
}

function registerDesktopQuit(
  controller: AbortController,
  services: () => DesktopServices,
) {
  app.on(
    'before-quit',
    waitForWalletBeforeQuit(
      async () => {
        await services().finishLogin?.();
        controller.abort();
        const { wallet, node, chats, x402, recovery, promo, diagnostics } =
          services();
        recovery?.();
        promo?.();
        await Promise.allSettled([
          wallet?.settled() ?? Promise.resolve(),
          node?.close() ?? Promise.resolve(),
          chats?.close() ?? Promise.resolve(),
          services().shuttingDown ?? x402?.close() ?? Promise.resolve(),
          releaseClipboardSecret(),
        ]);
        await diagnostics?.close().catch(() => {});
      },
      () => app.quit(),
    ),
  );
}

function failProbe() {
  process.stdout.write(`${JSON.stringify(failedProbe())}\n`);
  app.exit(1);
}

function registerRendererScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: RENDERER_PROTOCOL.SCHEME, privileges: RENDERER_PRIVILEGES },
  ]);
}

function applyDockIcon() {
  const dockIcon = dockIconFile(process.platform, app.isPackaged);
  if (dockIcon) app.dock?.setIcon(join(__dirname, 'renderer', dockIcon));
}

async function prepareRenderer(root: string) {
  await app.whenReady();
  protocol.handle(RENDERER_PROTOCOL.SCHEME, (request) => {
    const path = rendererRequestPath(request.url, root);
    return path
      ? net.fetch(pathToFileURL(path).toString())
      : new Response('Not found.', { status: 404 });
  });
}

function bootstrapDesktop() {
  const refused = refusedSwitch(process.argv.slice(1), app.isPackaged);
  if (refused) {
    writeSync(2, `${refusalMessage(refused)}\n`);
    app.exit(1);
    return false;
  }
  registerRendererScheme();
  return true;
}

function registerProbe(
  window: BrowserWindow,
  smoke: boolean,
  controller: AbortController,
  cancelWatchdog: () => void,
) {
  if (smoke) window.webContents.on('render-process-gone', failProbe);
  let pending: Promise<ProbeResult> | undefined;
  ipcMain.handle(DESKTOP.CHANNEL, (event) => {
    if (
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame
    )
      throw new Error('Unsupported probe sender.');
    pending ??= probeInUtility(__dirname, controller.signal);
    if (smoke) {
      return pending.then((result) => {
        cancelWatchdog();
        process.stdout.write(`${JSON.stringify(result)}\n`);
        setTimeout(() => {
          app.exit(result.status === PROBE_STATUS.PASSED ? 0 : 1);
        }, DESKTOP.EXIT_DELAY_MS);
        return result;
      });
    }
    return pending;
  });
}

async function main() {
  if (!bootstrapDesktop()) return;
  const smoke = process.argv.includes(DESKTOP.SMOKE_FLAG);
  let network: SolanaNetwork = SOLANA_NETWORKS.MAINNET;
  app.setName(WALLET.APP_NAME);
  if (!smoke) {
    const profile = join(app.getPath('appData'), WALLET.PROFILE);
    prepareWalletProfile(profile);
    app.setPath('userData', profile);
    network = await desktopNetworkStore(profile).read();
    if (!app.requestSingleInstanceLock()) {
      app.quit();
      return;
    }
  }
  const controller = new AbortController();
  const services = await createDesktopServices(smoke);
  const cancelWatchdog = smoke ? armSmokeWatchdog(failProbe) : () => {};
  registerDesktopQuit(controller, () => services);
  app.on('quit', () => {
    cancelWatchdog();
    controller.abort();
  });
  const home = mkdtempSync(join(tmpdir(), 'gyblos-desktop-probe-'));
  if (smoke) app.setPath('userData', home);
  app.setPath('sessionData', home);
  app.on('quit', () =>
    cleanupDesktopSession(home, () => {
      process.stderr.write('Temporary desktop session cleanup failed.\n');
    }),
  );
  await prepareRenderer(join(__dirname, 'renderer'));
  applyDockIcon();
  const window = createProbeWindow();
  const loading = smoke ? null : createProbeWindow(true);
  const { signal } = controller;
  const unlock = () =>
    installDesktopServices(services, window, smoke, signal, network);
  if (smoke) unlock();
  else
    services.finishLogin = registerLogin(
      window,
      signal,
      services.diagnostics?.write,
      unlock,
      () => {
        services.shuttingDown ??=
          services.x402?.close().catch(() => {}) ?? Promise.resolve();
      },
    );
  app.on('second-instance', () => {
    focusExistingWindow(loading && !loading.isDestroyed() ? loading : window);
  });
  registerProbe(window, smoke, controller, cancelWatchdog);
  window.on('closed', () => app.quit());
  await settleDesktopStartup(
    loadDesktopWindows(window, loading, signal),
    () => services.node?.close() ?? Promise.resolve(),
  );
}
void main().catch(() => {
  process.stderr.write('Desktop probe startup failed.\n');
  app.exit(1);
});
