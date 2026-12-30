import { useEffect, useState } from 'react';

import {
  LOGIN_ACTION as A,
  LOGIN_STATE as S,
  WELCOME_STATUS as W,
  type Welcome,
} from '@gyblos/config/desktop-login';

export function useWelcomeCredit(asks = true) {
  const [credit, setCredit] = useState<Welcome>();
  const [wallet, setWallet] = useState<boolean>();
  const [pending, setPending] = useState(false);
  const [claimed, setClaimed] = useState(false);
  useEffect(() => {
    const login = window.desktopLogin;
    if (!login) return;
    const unsubscribe = login.subscribe((state) => {
      setPending(false);
      if (state.phase !== S.ACTIVE) {
        setCredit(undefined);
        return;
      }
      setWallet(state.useUsdc);
      if (state.welcome) setCredit(state.welcome);
      else if (asks) login.send(A.CREDIT_STATUS);
    });
    if (asks) login.send(A.CREDIT_STATUS);
    return unsubscribe;
  }, [asks]);
  const unread = credit?.status === W.UNAVAILABLE;
  if (!credit || (unread && wallet === undefined && !claimed)) return null;
  return {
    credit,
    wallet: wallet === true,
    creditSelected: wallet === false,
    pending,
    claimed,
    useWallet: () => {
      setPending(true);
      window.desktopLogin?.send(A.CREDIT_USDC);
    },
    claim: () => {
      setPending(true);
      setClaimed(true);
      window.desktopLogin?.send(A.CREDIT_CLAIM);
    },
  };
}
export type WelcomeCreditState = ReturnType<typeof useWelcomeCredit>;
