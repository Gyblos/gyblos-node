import {
  LOGIN_ACTION as A,
  LOGIN_STATE as S,
  type LoginAction,
  type LoginState,
} from '@gyblos/config/desktop-login';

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
