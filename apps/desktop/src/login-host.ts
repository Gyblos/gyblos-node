import { join } from 'node:path';

import {
  app,
  clipboard,
  dialog,
  ipcMain,
  powerMonitor,
  shell,
  utilityProcess,
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';

import {
  LOGIN_ACTION as A,
  LOGIN_WORKER,
  LOGIN_STATE as S,
  type LoginState,
} from '@gyblos/config/desktop-login';
import { desktopNetworkProfile } from '@gyblos/config/home-desktop';
import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';
import { BUYER_SIDECAR } from '@gyblos/protocol/buyer-api';
import { BUYER_AUTH_LIMITS } from '@gyblos/protocol/buyer-auth';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { DESKTOP_LOGIN as IPC } from './constants';
import { desktopDiagnostics } from './desktop-diagnostics';
import { allowedLoginAction, creditMode, loginSession } from './login-model';
import { installRecoveryMenu } from './recovery-menu';
import { rendererUrl } from './renderer-protocol';
import { prepareWalletProfile } from './wallet/lifecycle';
import { DESKTOP_X402 } from './x402/constants';

const D = IPC.DIAGNOSTICS;

export function registerLogin(
  window: BrowserWindow,
  signal: AbortSignal,
  sink: DiagnosticSink | undefined,
  network: SolanaNetwork,
  unlock: () => void,
  suspend: () => void,
  openRecovery: (network: SolanaNetwork) => void,
) {
  const report = desktopDiagnostics({
    ...D,
    phases: Object.values(D.phases),
    codes: [D.code],
    sink,
  });
  const child = loginWorker(network);
  const logout = logoutCompletion(child);
  const menu = installRecoveryMenu((network) => {
    try {
      session.recover(() => {
        openRecovery(network);
        return network;
      });
    } catch {
      failed();
    }
  });
  const showBrowser = openBrowser(report);
  const session = loginSession({
    closed: () => signal.aborted || window.isDestroyed(),
    restart() {
      window.hide();
      app.relaunch();
      app.quit();
    },
    unlock,
    suspend,
    display(state) {
      menu.update(state);
      window.webContents.send(IPC.STATE, state);
    },
    post: (action) => child.postMessage(action),
    observe: observeLogin(report),
  });
  function failed() {
    if (session.stopped()) return;
    session.disconnect();
    report(D.phases.WORKER, D.code, DIAGNOSTIC_LEVELS.WARN);
    dialog.showErrorBox(
      'Sign-in unavailable',
      'Please reopen Gyblos to try again.',
    );
    app.quit();
  }
  powerMonitor.on('resume', session.resume);
  child.on('message', (input: unknown) => {
    try {
      session.receive(input);
    } catch {
      failed();
    }
  });
  child.once('exit', () => {
    if (session.read().phase !== S.RECOVERY) failed();
  });
  signal.addEventListener(
    'abort',
    () => {
      powerMonitor.off('resume', session.resume);
      session.clear();
      child.kill();
    },
    { once: true },
  );
  const finish = connectLogin(window, session, logout, showBrowser);
  return Object.assign(finish, {
    authorized: session.authorized,
    credit: welcomeCredit(session),
  });
}
function welcomeCredit(session: ReturnType<typeof loginSession>) {
  return {
    mode: () => creditMode(session.read()),
    granted: session.creditGranted,
  };
}
function connectLogin(
  window: BrowserWindow,
  session: ReturnType<typeof loginSession>,
  logout: ReturnType<typeof logoutCompletion>,
  showBrowser: () => Promise<boolean>,
) {
  const accepts = (event: IpcMainEvent | IpcMainInvokeEvent) =>
    !session.stopped() &&
    event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame;
  ipcMain.handle(
    IPC.COPY,
    (event, ...args: unknown[]) =>
      accepts(event) &&
      !args.length &&
      session.copyCode((code) => clipboard.writeText(code)),
  );
  ipcMain.handle(
    IPC.OPEN,
    (event, ...args: unknown[]) =>
      accepts(event) &&
      !args.length &&
      session.read().phase === S.CODE &&
      showBrowser(),
  );
  ipcMain.handle(IPC.READ, (event) =>
    accepts(event) ? session.read() : { phase: S.FAILED },
  );
  ipcMain.on(IPC.RETRY_WORKSPACE, (event, ...args: unknown[]) => {
    if (
      accepts(event) &&
      !args.length &&
      session.authorized() &&
      window.webContents.getURL() === rendererUrl()
    )
      window.webContents.reload();
  });
  ipcMain.on(IPC.ACTION, (event, action: unknown) => {
    if (!accepts(event) || !allowedLoginAction(session.read(), action)) return;
    if (action === A.LOGOUT || action === A.ALL) logout.begin();
    session.send(action);
  });
  return logout.wait;
}

function observeLogin(
  report: (
    phase: (typeof D.phases)[keyof typeof D.phases],
    code: typeof D.code,
    level: typeof DIAGNOSTIC_LEVELS.WARN,
  ) => void,
) {
  return (next: LoginState) => {
    if (next.phase === S.FAILED)
      report(D.phases.SESSION, D.code, DIAGNOSTIC_LEVELS.WARN);
    if (next.phase === S.REVOKE_FAILED) {
      report(D.phases.LOGOUT, D.code, DIAGNOSTIC_LEVELS.WARN);
      dialog.showErrorBox(
        'Sign-out not confirmed',
        'Gyblos could not confirm sign-out. Check your session when the app reopens.',
      );
    }
  };
}

function openBrowser(report: Parameters<typeof observeLogin>[0]) {
  return async () => {
    try {
      await shell.openExternal(BUYER_AUTH_LIMITS.verificationUri);
      return true;
    } catch {
      report(D.phases.BROWSER, D.code, DIAGNOSTIC_LEVELS.WARN);
      return false;
    }
  };
}

function loginWorker(network: SolanaNetwork) {
  const root = app.getPath('userData');
  const home = desktopNetworkProfile(root, network);
  const other = desktopNetworkProfile(
    root,
    network === SOLANA_NETWORKS.MAINNET
      ? SOLANA_NETWORKS.DEVNET
      : SOLANA_NETWORKS.MAINNET,
  );
  prepareWalletProfile(home);
  return utilityProcess.fork(
    join(__dirname, DESKTOP_X402.SERVICE_FILE),
    [LOGIN_WORKER, other],
    {
      cwd: home,
      stdio: 'ignore',
      env: { GYBLOS_HOME: home, [BUYER_SIDECAR.NETWORK_ENVIRONMENT]: network },
    },
  );
}

function logoutCompletion(child: ReturnType<typeof utilityProcess.fork>) {
  let done: Promise<void> | undefined;
  function begin() {
    done = new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        child.off('message', check);
        resolve();
      };
      const check = (input: unknown) => {
        if (
          input &&
          typeof input === 'object' &&
          'phase' in input &&
          (input.phase === S.OUT || input.phase === S.REVOKE_FAILED)
        )
          finish();
      };
      const timer = setTimeout(finish, IPC.LOGOUT_MS);
      child.on('message', check);
      child.once('exit', finish);
    });
  }
  return {
    begin,
    wait: async () => {
      await done;
    },
  };
}
