import {
  LOGIN_ACTION as A,
  LOGIN_REFRESH_EARLY_MS,
  parseLoginState,
  LOGIN_STATE as S,
  WELCOME_STATUS,
  type LoginAction,
  type LoginState,
  type Welcome,
} from '@gyblos/config/desktop-login';
import type { SolanaNetwork } from '@gyblos/config/network';
import { BUYER_AUTH_LIMITS } from '@gyblos/protocol/buyer-auth';

import { DESKTOP_LOGIN } from './constants';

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
    case S.RECOVERY:
      return action === A.RETURN;
    case S.ACTIVE:
      return (
        action === A.CREDIT_STATUS ||
        (action === A.CREDIT_USDC &&
          !state.useUsdc &&
          (state.useUsdc === false ||
            state.welcome?.status === WELCOME_STATUS.GRANTED ||
            state.welcome?.status === WELCOME_STATUS.EXPIRED)) ||
        (action === A.CREDIT_CLAIM &&
          state.welcome?.status === WELCOME_STATUS.ELIGIBLE) ||
        action === A.LOGOUT ||
        action === A.ALL
      );
    default:
      return false;
  }
}

declare global {
  interface Window {
    desktopLogin?: {
      copyCode(): Promise<boolean>;
      openGitHub(): Promise<boolean>;
      retryWorkspace(): void;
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
async function copyDeviceCode(
  state: LoginState,
  write: (code: string) => void | Promise<void>,
) {
  if (state.phase !== S.CODE) return false;
  try {
    await write(state.code);
    return true;
  } catch {
    return false;
  }
}

type ActiveLogin = Extract<LoginState, { phase: typeof S.ACTIVE }>;
const live = (state: LoginState): state is ActiveLogin =>
  state.phase === S.ACTIVE && state.expiresAt > Date.now();
export const creditMode = (state: LoginState) =>
  live(state) && state.useUsdc === false;

function creditMemory(read: () => void) {
  let credit: Welcome | undefined;
  return {
    note({ welcome, useUsdc }: ActiveLogin) {
      if (welcome) credit = welcome;
      else if (useUsdc === false) read();
    },
    granted: () =>
      credit?.status === WELCOME_STATUS.GRANTED &&
      credit.valueUsdMicros > 0 &&
      credit.expiresAt > Date.now(),
  };
}

export function loginSession(ports: LoginPorts) {
  let state: LoginState = { phase: S.CHECK };
  let opened = false;
  let closing = false;
  const credit = creditMemory(() => ports.post(A.CREDIT_STATUS));
  const { clear, schedule, resume, retry } = accessTimers(
    () => !stopped() && opened && state.phase !== S.ENDING,
    () => ports.post(A.REFRESH),
    () => display({ phase: S.CHECK }),
  );
  const stopped = () => ports.closed() || closing;
  function restart() {
    if (stopped()) return;
    closing = true;
    clear();
    ports.restart();
  }
  function display(next: LoginState) {
    state = next;
    ports.display(state);
  }
  function active(next: ActiveLogin) {
    const remaining = next.expiresAt - Date.now();
    if (opened && remaining <= 0) {
      clear();
      return resume();
    }
    if (remaining <= 0 || remaining > BUYER_AUTH_LIMITS.accessMs)
      throw new Error('Expired desktop session.');
    if (!opened) {
      ports.unlock();
      opened = true;
    }
    display(next);
    schedule(next.expiresAt);
    credit.note(next);
  }
  function accept(input: unknown) {
    if (state.phase === S.RECOVERY) return;
    if (stopped()) return;
    const next = parseLoginState(input);
    if (next.phase === S.RECOVERY) throw new Error('Unexpected worker state.');
    if (next.phase === S.ACTIVE) {
      if (state.phase !== S.ENDING) active(next);
      return;
    }
    ports.observe(next);
    if (opened && next.phase === S.FAILED) return retry();
    if (opened && next.phase !== S.ENDING) return restart();
    display(next);
  }
  const send = loginSender(ports, () => state, clear, restart, display);
  function disconnect() {
    clear();
    if (opened) ports.suspend();
    opened = false;
  }
  function recover(open: () => SolanaNetwork) {
    if (stopped() || opened || !allowedLoginAction(state, A.START))
      return false;
    display({ phase: S.RECOVERY, network: open() });
    return true;
  }
  return {
    async copyCode(write: (text: string) => void | Promise<void>) {
      return !stopped() && copyDeviceCode(state, write);
    },
    stopped,
    authorized: () => !stopped() && opened && live(state),
    creditGranted: () => creditMode(state) && credit.granted(),
    resume,
    receive: checkedMessage(accept, disconnect),
    clear,
    send,
    disconnect,
    recover,
    read: () => state,
  };
}

function accessTimers(
  enabled: () => boolean,
  renew: () => void,
  lock: () => void,
) {
  let refresh: NodeJS.Timeout | undefined;
  let expiry: NodeJS.Timeout | undefined;
  let pending = false;
  let until = 0;
  function clear() {
    clearTimeout(refresh);
    clearTimeout(expiry);
    pending = false;
  }
  function request() {
    if (pending || !enabled()) return;
    pending = true;
    renew();
  }
  function resume() {
    if (!enabled()) return;
    const remaining = until - Date.now();
    clearTimeout(refresh);
    clearTimeout(expiry);
    if (remaining <= 0) lock();
    else expiry = setTimeout(resume, remaining);
    if (remaining <= LOGIN_REFRESH_EARLY_MS) request();
    else refresh = setTimeout(request, remaining - LOGIN_REFRESH_EARLY_MS);
  }
  function schedule(expiresAt: number) {
    clear();
    until = expiresAt;
    resume();
  }
  function retry() {
    if (!pending || !enabled()) return;
    pending = false;
    clearTimeout(refresh);
    refresh = setTimeout(request, DESKTOP_LOGIN.REFRESH_RETRY_MS);
  }
  return { clear, schedule, resume, retry };
}

function checkedMessage(
  accept: (input: unknown) => void,
  disconnect: () => void,
) {
  return (input: unknown) => {
    try {
      accept(input);
    } catch (error) {
      disconnect();
      throw error;
    }
  };
}

function loginSender(
  ports: LoginPorts,
  read: () => LoginState,
  clear: () => void,
  restart: () => void,
  display: (state: LoginState) => void,
) {
  let claimed: LoginState | undefined;
  return (action: LoginAction) => {
    if (action === A.CREDIT_CLAIM || action === A.CREDIT_USDC) {
      const current = read();
      if (current === claimed || !allowedLoginAction(current, action)) return;
      claimed = current;
    }
    if (action === A.RETURN) return restart();
    if (action === A.ALL || action === A.LOGOUT) {
      clear();
      ports.suspend();
      display({ phase: S.ENDING });
    } else if (
      action !== A.CREDIT_USDC &&
      action !== A.CREDIT_CLAIM &&
      action !== A.CREDIT_STATUS
    )
      display({ phase: S.WAIT });
    ports.post(action);
  };
}
