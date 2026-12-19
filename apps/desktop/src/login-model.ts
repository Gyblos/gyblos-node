import {
  LOGIN_ACTION as A,
  parseLoginState,
  LOGIN_STATE as S,
  type LoginAction,
  type LoginState,
} from '@gyblos/config/desktop-login';
import { BUYER_AUTH_LIMITS } from '@gyblos/protocol/buyer-auth';

import { DESKTOP_LOGIN as IPC } from './constants';

export function allowedLoginAction(
  state: LoginState,
  action: unknown,
): action is LoginAction {
  switch (state.phase) {
    case S.OUT:
    case S.FAILED:
    case S.MISMATCH:
      return action === A.START;
    case S.CODE:
      return action === A.CANCEL;
    case S.LINK:
      return action === A.CANCEL || action === A.LINK;
    case S.ACTIVE:
      return action === A.LOGOUT || action === A.ALL;
    default:
      return false;
  }
}

declare global {
  interface Window {
    desktopLogin?: {
      read(): Promise<LoginState>;
      send(action: LoginAction): void;
      subscribe(listener: (state: LoginState) => void): () => void;
    };
  }
}

interface LoginPorts {
  closed(): boolean;
  restart(): void;
  unlock(): void;
  suspend(): void;
  display(state: LoginState): void;
  observe(state: LoginState): void;
  post(action: LoginAction): void;
}
export function loginSession(ports: LoginPorts) {
  let state: LoginState = { phase: S.CHECK };
  let opened = false;
  let closing = false;
  let refresh: NodeJS.Timeout | undefined;
  let expiry: NodeJS.Timeout | undefined;
  const stopped = () => ports.closed() || closing;
  function restart() {
    if (stopped()) return;
    closing = true;
    ports.restart();
  }
  function display(next: LoginState) {
    state = next;
    ports.display(state);
  }
  function active(next: Extract<LoginState, { phase: typeof S.ACTIVE }>) {
    const remaining = next.expiresAt - Date.now();
    if (remaining <= 0 || remaining > BUYER_AUTH_LIMITS.accessMs)
      throw new Error('Expired desktop session.');
    if (!opened) {
      ports.unlock();
      opened = true;
    }
    clear();
    refresh = setTimeout(
      () => {
        if (!stopped() && state.phase === S.ACTIVE) ports.post(A.REFRESH);
      },
      Math.max(0, remaining - IPC.EARLY_MS),
    );
    expiry = setTimeout(restart, remaining);
    display(next);
  }
  function accept(input: unknown) {
    if (stopped()) return;
    const next = parseLoginState(input);
    if (next.phase === S.ACTIVE) {
      if (state.phase !== S.ENDING) active(next);
      return;
    }
    ports.observe(next);
    if (opened && next.phase === S.FAILED) return;
    if (opened && next.phase !== S.ENDING) return restart();
    display(next);
  }
  function clear() {
    clearTimeout(refresh);
    clearTimeout(expiry);
  }
  function send(action: LoginAction) {
    if (action === A.ALL || action === A.LOGOUT) {
      clear();
      ports.suspend();
      display({ phase: S.ENDING });
    } else display({ phase: S.WAIT });
    ports.post(action);
  }
  function disconnect() {
    clear();
    if (opened) ports.suspend();
    opened = false;
  }
  function receive(input: unknown) {
    try {
      accept(input);
    } catch (error) {
      disconnect();
      throw error;
    }
  }
  return { stopped, receive, clear, send, disconnect, read: () => state };
}
