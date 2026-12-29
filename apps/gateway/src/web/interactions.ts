import { createContext, useContext } from 'react';

import {
  ACTION,
  createBrowser,
  EVENT,
  RESULT,
} from '@gyblos/sdk-analytics/browser';

import {
  CONSOLE_HEADER,
  CREDITS,
  JSON_TYPE,
  METHODS,
  PATHS,
  PRODUCT,
  WORKSPACE_HEADER,
  type Method,
} from '../constants';
import { LANGUAGES, type Language } from './constants';

export { ACTION };
type Surface = (typeof ACTION)[keyof typeof ACTION];
export function createInteractions(
  workspace?: string,
  request: (input: Request) => Promise<Response> = (input) => fetch(input),
  origin?: string,
) {
  let active = false;
  const client = createBrowser({
    consent: () => active,
    now: Date.now,
    id: () => crypto.randomUUID(),
    send: async (body, signal) => {
      const headers = new Headers({
        [CONSOLE_HEADER]: '1',
        'content-type': JSON_TYPE,
      });
      if (workspace) headers.set(WORKSPACE_HEADER, workspace);
      const url = new URL(PATHS.events, origin ?? window.location.origin);
      return (
        await request(
          new Request(url, {
            body,
            signal,
            method: 'POST',
            headers,
            credentials: 'same-origin',
            mode: 'same-origin',
            redirect: 'error',
            cache: 'no-store',
            keepalive: true,
          }),
        )
      ).ok;
    },
  });
  function send(...args: Parameters<typeof client.track>) {
    if (client.track(...args) === RESULT.QUEUED)
      void client.flush().catch(() => undefined);
  }
  const action = (surface: Surface) => send(EVENT.ACTION, { surface });
  return {
    action,
    allow() {
      active = true;
    },
    withdraw() {
      active = false;
      client.withdraw();
    },
    flush: client.flush,
    login: () => send(EVENT.LOGIN, { provider: 'github' }),
    copy: (language: Language) =>
      send(EVENT.COPY, {
        language:
          language === LANGUAGES.SHELL
            ? 'curl'
            : language === LANGUAGES.PYTHON
              ? 'python'
              : 'typescript',
      }),
    topup: () => send(EVENT.TOPUP, { surface: 'balance' }),
    order(method: Method, cents: number) {
      action(method === METHODS.CARD ? ACTION.CARD : ACTION.USDC);
      const dollars = cents / CREDITS.centsPerDollar;
      action(
        dollars < PRODUCT.small
          ? ACTION.SMALL
          : dollars < PRODUCT.large
            ? ACTION.MEDIUM
            : ACTION.LARGE,
      );
    },
  };
}
export const Interactions = createContext<
  ReturnType<typeof createInteractions> | undefined
>(undefined);
export const useInteractions = () => useContext(Interactions);
export function withdrawalChannel(withdraw?: () => void) {
  try {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(PATHS.consent);
    channel.onmessage = (event) => {
      if (event.data === false) withdraw?.();
    };
    return {
      notify() {
        try {
          channel.postMessage(false);
        } catch {
          return;
        }
      },
      close() {
        try {
          channel.close();
        } catch {
          return;
        }
      },
    };
  } catch {
    return;
  }
}
