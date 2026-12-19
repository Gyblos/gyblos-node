import { join } from 'node:path';

import {
  app,
  dialog,
  ipcMain,
  shell,
  utilityProcess,
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';

import {
  LOGIN_ACTION as A,
  LOGIN_WORKER,
  parseLoginState,
  LOGIN_STATE as S,
  type LoginAction,
  type LoginState,
} from '@gyblos/config/desktop-login';
import { desktopNetworkProfile } from '@gyblos/config/home-desktop';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { BUYER_AUTH_LIMITS } from '@gyblos/protocol/buyer-auth';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { DESKTOP_LOGIN as IPC } from './constants';
import { desktopDiagnostics } from './desktop-diagnostics';
import { allowedLoginAction } from './login-model';
import { prepareWalletProfile } from './wallet/lifecycle';
import { DESKTOP_X402 } from './x402/constants';

const D = IPC.DIAGNOSTICS;

export function registerLogin(
  window: BrowserWindow,
  signal: AbortSignal,
  sink: DiagnosticSink | undefined,
  unlock: () => void,
) {
  const report = desktopDiagnostics({
    ...D,
    phases: Object.values(D.phases),
    codes: [D.code],
    sink,
  });
  const home = desktopNetworkProfile(
    app.getPath('userData'),
    SOLANA_NETWORKS.MAINNET,
  );
  prepareWalletProfile(home);
  const child = utilityProcess.fork(
    join(__dirname, DESKTOP_X402.SERVICE_FILE),
    [LOGIN_WORKER],
    {
      cwd: home,
      stdio: 'ignore',
      env: { GYBLOS_HOME: home },
    },
  );
  const session = loginSession(window, signal, child, unlock, report);
  function failed() {
    if (session.stopped()) return;
    report(D.phases.WORKER, D.code, DIAGNOSTIC_LEVELS.WARN);
    dialog.showErrorBox(
      'Sign-in unavailable',
      'Please reopen Gyblos to try again.',
    );
    app.quit();
  }
  child.on('message', (input: unknown) => {
    try {
      session.receive(input);
    } catch {
      failed();
    }
  });
  child.once('exit', failed);
  signal.addEventListener(
    'abort',
    () => {
      session.clear();
      child.kill();
    },
    { once: true },
  );
  const accepts = (event: IpcMainEvent | IpcMainInvokeEvent) =>
    !session.stopped() &&
    event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame;
  ipcMain.handle(IPC.READ, (event) =>
    accepts(event) ? session.read() : { phase: S.FAILED },
  );
  ipcMain.on(IPC.ACTION, (event, action: unknown) => {
    if (!accepts(event) || !allowedLoginAction(session.read(), action)) return;
    session.send(action);
  });
}

type LoginReport = (
  phase: (typeof D.phases)[keyof typeof D.phases],
  code: typeof D.code,
  level: typeof DIAGNOSTIC_LEVELS.WARN,
) => void;

function loginSession(
  window: BrowserWindow,
  signal: AbortSignal,
  child: ReturnType<typeof utilityProcess.fork>,
  unlock: () => void,
  report: LoginReport,
) {
  let state: LoginState = { phase: S.CHECK };
  let opened = false;
  let closing = false;
  let refresh: NodeJS.Timeout | undefined;
  let expiry: NodeJS.Timeout | undefined;
  const stopped = () => signal.aborted || window.isDestroyed() || closing;
  function restart() {
    if (stopped()) return;
    closing = true;
    window.hide();
    app.relaunch();
    app.quit();
  }
  function display(next: LoginState) {
    state = next;
    window.webContents.send(IPC.STATE, state);
  }
  function active(next: Extract<LoginState, { phase: typeof S.ACTIVE }>) {
    const remaining = next.expiresAt - Date.now();
    if (remaining <= 0 || remaining > BUYER_AUTH_LIMITS.accessMs)
      throw new Error('Expired desktop session.');
    if (!opened) {
      unlock();
      opened = true;
    }
    clear();
    refresh = setTimeout(
      () => {
        if (!stopped() && state.phase === S.ACTIVE)
          child.postMessage(A.REFRESH);
      },
      Math.max(0, remaining - IPC.EARLY_MS),
    );
    expiry = setTimeout(restart, remaining);
    display(next);
  }
  function receive(input: unknown) {
    if (stopped()) return;
    const next = parseLoginState(input);
    if (next.phase === S.ACTIVE) {
      if (state.phase !== S.ENDING) active(next);
      return;
    }
    if (next.phase === S.FAILED)
      report(D.phases.SESSION, D.code, DIAGNOSTIC_LEVELS.WARN);
    if (next.phase === S.REVOKE_FAILED) {
      report(D.phases.LOGOUT, D.code, DIAGNOSTIC_LEVELS.WARN);
      dialog.showErrorBox(
        'Sign-out not confirmed',
        'Gyblos could not confirm sign-out. Check your session when the app reopens.',
      );
    }
    if (opened && next.phase !== S.ENDING) return restart();
    display(next);
    if (next.phase === S.CODE)
      void shell
        .openExternal(BUYER_AUTH_LIMITS.verificationUri)
        .catch(() => report(D.phases.BROWSER, D.code, DIAGNOSTIC_LEVELS.WARN));
  }
  function clear() {
    clearTimeout(refresh);
    clearTimeout(expiry);
  }
  function send(action: LoginAction) {
    if (action === A.ALL || action === A.LOGOUT) {
      clearTimeout(refresh);
      display({ phase: S.ENDING });
    } else display({ phase: S.WAIT });
    child.postMessage(action);
  }
  return { stopped, receive, clear, send, read: () => state };
}
