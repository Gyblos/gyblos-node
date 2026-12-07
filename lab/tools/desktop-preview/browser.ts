// Installs synthetic browser-only host adapters explicitly; importing this module has no side effects.
import { UI_VIEW } from '@gyblos/desktop/catalog-state';
import {
  ONBOARDING,
  ONBOARDING_MARKER,
} from '@gyblos/desktop/onboarding-state';

import {
  PREVIEW,
  PREVIEW_DENSITY,
  PREVIEW_MODE,
  PREVIEW_ONBOARDING,
  PREVIEW_QUERY,
} from './constants';
import { createPreviewHost } from './host';
import type { AgentExamples } from './input';

type View = (typeof UI_VIEW)[keyof typeof UI_VIEW];
const SCREEN_VIEW: Partial<Record<string, View>> = {
  chat: UI_VIEW.CHAT,
  connections: UI_VIEW.CONNECT,
  models: UI_VIEW.MODELS,
  applications: UI_VIEW.TOOLS,
  activity: UI_VIEW.ACTIVITY,
  payments: UI_VIEW.PAYMENTS,
  settings: UI_VIEW.SETTINGS,
  portal: UI_VIEW.TOOLS,
  'design-system': UI_VIEW.SETTINGS,
};
declare global {
  interface Window {
    previewNavigate?: (view: View) => void;
  }
}
export function startPreview(examples: AgentExamples) {
  Object.assign(window, createPreviewHost(location.search, examples));
  document.title = PREVIEW.title;
  const query = new URLSearchParams(location.search);
  if (query.has(PREVIEW_ONBOARDING.QUERY))
    localStorage.removeItem(ONBOARDING.STORAGE_KEY);
  else localStorage.setItem(ONBOARDING.STORAGE_KEY, ONBOARDING_MARKER.VERIFIED);
  const compact = query.get('density') !== PREVIEW_DENSITY.COMFORTABLE;
  delete document.documentElement.dataset.font;
  delete document.documentElement.dataset.density;
  if (compact)
    document.documentElement.dataset.density = PREVIEW_DENSITY.COMPACT;
  if (query.get('font') === 'inter' || (compact && !query.has('font')))
    document.documentElement.dataset.font = 'inter';
  const screen = query.get('screen') ?? '';
  const target =
    SCREEN_VIEW[screen] ??
    (!screen && query.get(PREVIEW_QUERY.MODE) === PREVIEW_MODE.PORTAL
      ? UI_VIEW.TOOLS
      : undefined);
  if (!target || target === UI_VIEW.CHAT) return;
  let calls = 0;
  const poll = window.setInterval(() => {
    if (!window.previewNavigate) return;
    calls += 1;
    window.previewNavigate(target);
    if (calls >= PREVIEW.routePollCalls) window.clearInterval(poll);
  }, PREVIEW.routePollMs);
  window.setTimeout(
    () => window.clearInterval(poll),
    PREVIEW.routePollTimeoutMs,
  );
}
