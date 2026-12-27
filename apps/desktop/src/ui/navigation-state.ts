// Keeps chronological screen visits for both sidebar and contextual navigation.
// This state never affects chat, payment operations or browser history.
import {
  HISTORY_KEY,
  ROUTE_ORDER,
  SLIDE_DIRECTION,
  UI_VIEW,
} from './constants';
import type { View } from './model-types';

export { UI_VIEW } from './constants';
export { HISTORY_KEY } from './constants';

type ShortcutEvent = Pick<
  KeyboardEvent,
  'key' | 'altKey' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'defaultPrevented'
>;

export function historyShortcut(event: ShortcutEvent, blocked: boolean) {
  return !blocked &&
    !event.defaultPrevented &&
    event.altKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    (event.key === HISTORY_KEY.BACK || event.key === HISTORY_KEY.FORWARD)
    ? event.key
    : null;
}

export function navigationSlideDirection(current: View, next: View) {
  return ROUTE_ORDER.indexOf(next) > ROUTE_ORDER.indexOf(current)
    ? SLIDE_DIRECTION.FORWARD
    : SLIDE_DIRECTION.BACKWARD;
}

type WorkspaceShortcut =
  | { history: typeof HISTORY_KEY.BACK | typeof HISTORY_KEY.FORWARD }
  | { toggleSidebar: true }
  | { openQuickActions: true }
  | { newChat: true }
  | { destination: View | undefined };

export function resolveWorkspaceShortcut(
  event: ShortcutEvent,
  context: {
    editing: boolean;
    dialogOpen: boolean;
    view: View;
    chatBusy: boolean;
    navigation: readonly { name: View }[];
  },
): WorkspaceShortcut | null {
  const { editing, dialogOpen, view, chatBusy, navigation } = context;
  const history = historyShortcut(event, editing || dialogOpen);
  if (history) return { history };
  if (!(event.metaKey || event.ctrlKey) || event.altKey || dialogOpen)
    return null;
  const key = event.key.toLowerCase();
  if (key === 'b') return { toggleSidebar: true };
  if (key === 'k') return { openQuickActions: true };
  if (key === 'n' && view === UI_VIEW.CHAT && !chatBusy)
    return { newChat: true };
  if (/^[1-9]$/.test(key) && Number(key) <= navigation.length)
    return { destination: navigation[Number(key) - 1]?.name };
  return null;
}

export type Navigation = { current: View; history: View[]; future: View[] };
export function createNavigation(): Navigation {
  return { current: UI_VIEW.CHAT, history: [], future: [] };
}
export function navigate(state: Navigation, next: View): Navigation {
  if (state.current === next) return state;
  return {
    current: next,
    history: [...state.history, state.current],
    future: [],
  };
}
export function back(state: Navigation): Navigation {
  const previous = state.history.at(-1);
  return previous
    ? {
        current: previous,
        history: state.history.slice(0, -1),
        future: [state.current, ...state.future],
      }
    : state;
}

export function forward(state: Navigation): Navigation {
  const next = state.future[0];
  return next
    ? {
        current: next,
        history: [...state.history, state.current],
        future: state.future.slice(1),
      }
    : state;
}
