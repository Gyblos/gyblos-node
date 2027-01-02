import { createContext, useContext } from 'react';

import {
  ACTION,
  createBrowser,
  createClientMeter,
  EVENT,
  isReference,
  LANDING,
  RESULT,
} from '@gyblos/sdk-analytics/browser';

import {
  CONSENT_HEADER,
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
let arrival: { ticket: string; started: number } | undefined;
export function captureArrival(hash: string, clear: () => void) {
  if (!hash.startsWith(LANDING.prefix)) return;
  arrival = undefined;
  try {
    clear();
    const ticket = hash.slice(LANDING.prefix.length);
    if (isReference(ticket)) arrival = { ticket, started: Date.now() };
  } catch {
    return;
  }
}
type Surface = (typeof ACTION)[keyof typeof ACTION];
type Requester = (input: Request) => Promise<Response>;
function sender(
  workspace: string | undefined,
  request: Requester,
  origin?: string,
) {
  return async (body: string, signal: AbortSignal, revision: string) => {
    const headers = new Headers({
      [CONSOLE_HEADER]: '1',
      [CONSENT_HEADER]: revision,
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
  };
}
export function createInteractions(
  workspace?: string,
  request: Requester = (input) => fetch(input),
  origin?: string,
) {
  let revision: string | undefined;
  const post = sender(workspace, request, origin);
  const client = createBrowser({
    consent: () => !!revision,
    now: Date.now,
    id: () => crypto.randomUUID(),
    send: (body, signal) =>
      revision ? post(body, signal, revision) : Promise.resolve(false),
  });
  function send(...args: Parameters<typeof client.track>) {
    if (client.track(...args) === RESULT.QUEUED)
      void client.flush().catch(() => undefined);
  }
  const action = (surface: Surface) => send(EVENT.ACTION, { surface });
  const timing = createClientMeter({
    consent: () => !!revision && !!workspace,
    now: () => performance.now(),
    record: (value) => send(EVENT.RESPONSE, value),
  });
  function pause() {
    revision = undefined;
    timing.withdraw();
    client.withdraw();
  }
  return {
    timing,
    action,
    allow(next: string | undefined) {
      if (next !== revision) pause();
      if (!next) return;
      revision = next;
      const hint = arrival;
      arrival = undefined;
      if (hint && Date.now() - hint.started < LANDING.ttl)
        send(EVENT.ARRIVAL, { ticket: hint.ticket });
    },
    pause,
    withdraw() {
      arrival = undefined;
      pause();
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
