// Installs synthetic browser-only host adapters explicitly; importing this module has no side effects.
import {
  LOGIN_ACTION as A,
  LOGIN_STATE,
  WELCOME_STATUS as W,
  WELCOME_NODES,
  type LoginAction,
  type LoginState,
} from '@gyblos/config/desktop-login';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { desktopLinkUrl } from '@gyblos/desktop/links-host-model';
import { DESKTOP_LINK } from '@gyblos/desktop/links-model';
import { UI_VIEW } from '@gyblos/desktop/ui-constants';
import { BUYER_AUTH_LIMITS } from '@gyblos/protocol/buyer-auth';

import { PREVIEW, PREVIEW_DENSITY } from './constants';
import { createPreviewHost } from './host';

type View = (typeof UI_VIEW)[keyof typeof UI_VIEW];
const SCREEN_VIEW: Partial<Record<string, View>> = {
  chat: UI_VIEW.CHAT,
  connections: UI_VIEW.CONNECT,
  models: UI_VIEW.MODELS,
  applications: UI_VIEW.TOOLS,
  activity: UI_VIEW.ACTIVITY,
  payments: UI_VIEW.PAYMENTS,
  settings: UI_VIEW.SETTINGS,
  keys: UI_VIEW.KEYS,
  ways: UI_VIEW.WAYS,
  'design-system': UI_VIEW.SETTINGS,
};
declare global {
  interface Window {
    previewNavigate?: (view: View) => void;
  }
}
function withoutMotion(run: () => void) {
  const matchMedia = window.matchMedia.bind(window);
  window.matchMedia = () => matchMedia('all');
  run();
  window.matchMedia = matchMedia;
}
export function startPreview() {
  const query = new URLSearchParams(location.search);
  const access = query.get('access');
  const active = (): Extract<
    LoginState,
    { phase: typeof LOGIN_STATE.ACTIVE }
  > => ({
    phase: LOGIN_STATE.ACTIVE,
    accountId: '42',
    expiresAt: Date.now() + BUYER_AUTH_LIMITS.accessMs,
  });
  const listeners = new Set<(state: LoginState) => void>();
  const notify = (state: LoginState) =>
    listeners.forEach((listener) => listener(state));
  let expiry = 0;
  let useUsdc = false;
  const days = 30;
  const dayMs = 86400000;
  const validity = days * dayMs;

  if (access) query.set('onboarding', 'new');
  if (query.has('closeOffer'))
    window.addEventListener('preview-full', () =>
      notify({ ...active(), welcome: { status: W.FULL } }),
    );
  const code = 'DEMO-1234';
  Object.assign(window, createPreviewHost('?' + query.toString()), {
    desktopLinks: {
      async open(kind: unknown, value: unknown) {
        if (
          kind !== DESKTOP_LINK.SELLER ||
          !WELCOME_NODES.some(({ node }) => node === value)
        )
          return false;
        const url = desktopLinkUrl(kind, value, SOLANA_NETWORKS.MAINNET);
        if (!url) return false;
        window.open(url, '_blank', 'noopener,noreferrer');
        return true;
      },
      reportBug: () => Promise.resolve(false),
    },
    desktopLogin: {
      retryWorkspace: () => window.location.reload(),
      read: async (): Promise<LoginState> =>
        access === 'github' ? { phase: LOGIN_STATE.CODE, code } : active(),
      subscribe: (listener: (state: LoginState) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      send: (action: LoginAction) => {
        if (
          (action === A.CREDIT_STATUS || action === A.CREDIT_USDC) &&
          query.get('welcome') === 'spent'
        ) {
          useUsdc ||= action === A.CREDIT_USDC;
          notify({
            ...active(),
            ...(useUsdc && { useUsdc: true as const }),
            welcome: {
              status: W.GRANTED,
              valueUsdMicros: 0,
              expiresAt: Date.now() + validity,
            },
          });
          return;
        }
        if (query.get('welcome') === W.UNAVAILABLE) {
          useUsdc ||= action === A.CREDIT_USDC;
          notify({
            ...active(),
            useUsdc,
            welcome: { status: W.UNAVAILABLE },
          });
          return;
        }
        if (action === A.CREDIT_STATUS || action === A.CREDIT_CLAIM) {
          if (query.get('welcome') !== 'eligible') return;
          if (action === A.CREDIT_CLAIM) expiry ||= Date.now() + validity;
          notify({
            ...active(),
            welcome: expiry
              ? {
                  status: W.GRANTED,
                  valueUsdMicros: 5000000,
                  expiresAt: expiry,
                }
              : { status: W.ELIGIBLE },
          });
          return;
        }
        notify({ phase: LOGIN_STATE.OUT });
      },
      openGitHub: async () => {
        notify(active());
        return true;
      },
      copyCode: async () => {
        if (query.has('copy-failed')) return false;
        await navigator.clipboard.writeText(code);
        return true;
      },
    },
  });
  document.title = PREVIEW.title;
  const compact = query.get('density') !== PREVIEW_DENSITY.COMFORTABLE;
  delete document.documentElement.dataset.font;
  delete document.documentElement.dataset.density;
  if (compact)
    document.documentElement.dataset.density = PREVIEW_DENSITY.COMPACT;
  if (query.get('font') === 'inter' || (compact && !query.has('font')))
    document.documentElement.dataset.font = 'inter';
  const screen = query.get('screen') ?? '';
  const target = SCREEN_VIEW[screen];
  if (!target) return;
  const observer = new MutationObserver(() => {
    if (target === UI_VIEW.CHAT) {
      const chat = document.querySelector<HTMLButtonElement>(
        '.side-nav [aria-label="Chat"]',
      );
      if (!chat && !window.previewNavigate) return;
      observer.disconnect();
      if (chat && !chat.hasAttribute('aria-current'))
        withoutMotion(() => chat.click());
      return;
    }
    if (!window.previewNavigate) return;
    observer.disconnect();
    window.previewNavigate(target);
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
}
