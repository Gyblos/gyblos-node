// Shared window header. Navigation and panel actions never invoke inference or payment services.
import {
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

import type { SolanaNetwork } from '@gyblos/config/network';

import { WINDOW_PLATFORM } from '../constants';
import { DESKTOP_NETWORKS, NETWORK_LABELS } from '../network-model';
import { networkFocusIndex } from '../network-view';
import { windowPlatform } from '../window-chrome';
import type { ChatController } from './chat-controller';
import { MAIN_NAV, UI_VIEW } from './constants';
import { ConversationMenu } from './ConversationMenu';
import { useDesktopNetwork } from './DesktopNetworkState';
import { networkSelectorVisible, useDeveloperMode } from './developer-mode';
import { ArrowLeft, ArrowRight, Info, SidebarSimple } from './Icons';
import type { View } from './model-types';
import type { Navigation } from './navigation-state';
import { IconButton } from './UI';

const NETWORK_SWITCH_FAILED =
  'Could not switch network. Finish open payments and try again.';

type Props = {
  route: Navigation;
  chat: ChatController;
  onNewChat(): void;
  collapsed: boolean;
  contextOpen: boolean;
  onSidebar: () => void;
  onBack: () => void;
  onForward: () => void;
  onContext: () => void;
  notify(message: string): void;
  children?: ReactNode;
};
function screenLabel(view: View | undefined) {
  return MAIN_NAV.find((item) => item.name === view)?.label ?? view;
}
function useTitleBounds() {
  const header = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = header.current;
    const leading = element?.querySelector('.ui-window-leading');
    const trailing = element?.querySelector('.top-actions');
    if (!element || !leading || !trailing) return;
    const measure = () => {
      const bounds = element.getBoundingClientRect();
      const gap = parseFloat(getComputedStyle(element).columnGap) || 0;
      const inset =
        Math.max(
          leading.getBoundingClientRect().right - bounds.left,
          bounds.right - trailing.getBoundingClientRect().left,
        ) + gap;
      element.style.setProperty('--window-title-inset', inset + 'px');
    };
    const observer = new ResizeObserver(measure);
    for (const target of [element, leading, trailing]) observer.observe(target);
    measure();
    return () => observer.disconnect();
  }, []);
  return header;
}
function PaymentNetworkLabel({ notify }: { notify(message: string): void }) {
  const { network, pending, switchable, select } = useDesktopNetwork();
  const developer = useDeveloperMode();
  const choose = (next: SolanaNetwork) => {
    void select(next).then((selected) => {
      if (!selected) notify(NETWORK_SWITCH_FAILED);
    });
  };
  if (!networkSelectorVisible(developer, network)) return null;
  return (
    <div
      className="preview-network"
      role="radiogroup"
      aria-label="Payment network"
      aria-busy={pending}
      onKeyDown={(event) => {
        const radios = [
          ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
            '[role="radio"]:not(:disabled)',
          ),
        ];
        const index = networkFocusIndex(
          event.key,
          radios.findIndex((radio) => radio === document.activeElement),
          radios.length,
          event.altKey || event.ctrlKey || event.metaKey,
        );
        if (index === undefined) return;
        event.preventDefault();
        radios[index]?.focus();
      }}
    >
      {DESKTOP_NETWORKS.map((item, index) => (
        <button
          key={item}
          type="button"
          role="radio"
          aria-checked={network === item}
          tabIndex={
            network === item || (network === null && index === 0) ? 0 : -1
          }
          disabled={pending || (!switchable && network !== item)}
          title={
            !switchable && network !== item
              ? NETWORK_LABELS[item] + ' is unavailable'
              : undefined
          }
          data-network={NETWORK_LABELS[item].toLowerCase()}
          onClick={() => choose(item)}
        >
          <span className="preview-network-dot" aria-hidden="true" />
          {NETWORK_LABELS[item]}
        </button>
      ))}
    </div>
  );
}
function WindowNavigation(props: Props) {
  const previous = props.route.history.at(-1);
  const next = props.route.future[0];
  return (
    <div className="ui-window-leading">
      <span className="ui-native-controls-space" aria-hidden="true" />
      <IconButton
        label={props.collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        aria-controls="app-sidebar"
        aria-expanded={!props.collapsed}
        onClick={props.onSidebar}
      >
        <SidebarSimple size={16} aria-hidden="true" />
      </IconButton>
      <nav className="ui-window-navigation" aria-label="Screen history">
        <IconButton
          label="Go back"
          aria-description={
            previous ? `Back to ${screenLabel(previous)}` : 'No previous screen'
          }
          disabled={!previous}
          onClick={props.onBack}
        >
          <ArrowLeft size={16} aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Go forward"
          aria-description={
            next ? `Forward to ${screenLabel(next)}` : 'No next screen'
          }
          disabled={!next}
          onClick={props.onForward}
        >
          <ArrowRight size={16} aria-hidden="true" />
        </IconButton>
      </nav>
    </div>
  );
}
export function WindowTitlebar(props: Props) {
  const header = useTitleBounds();
  const snapshot = useSyncExternalStore(
    props.chat.subscribe,
    props.chat.getSnapshot,
  );
  const conversation = snapshot.sessions.find(
    (item) => item.id === snapshot.activeId,
  );
  const title =
    props.route.current === UI_VIEW.CHAT
      ? conversation?.messages.length
        ? conversation.title
        : 'New chat'
      : screenLabel(props.route.current);
  const platform = windowPlatform(
    window.desktopWindow?.platform ?? WINDOW_PLATFORM.WEB,
  );
  return (
    <header
      ref={header}
      className="topbar ui-window-chrome"
      data-platform={platform}
      data-route={props.route.current}
    >
      <WindowNavigation {...props} />
      <h1 id="route-title" className="ui-window-title">
        {title}
      </h1>
      <div className="top-actions">
        <PaymentNetworkLabel notify={props.notify} />
        {props.route.current === UI_VIEW.CHAT && (
          <ConversationMenu
            onNewChat={props.onNewChat}
            chat={props.chat}
            notify={props.notify}
          />
        )}
        {props.children}
        {(props.route.current === UI_VIEW.CONNECT ||
          props.route.current === UI_VIEW.CHAT) && (
          <IconButton
            label={
              props.route.current === UI_VIEW.CHAT
                ? props.contextOpen
                  ? 'Hide conversation details'
                  : 'Show conversation details'
                : props.contextOpen
                  ? 'Hide connection context'
                  : 'Show connection context'
            }
            id={
              props.route.current === UI_VIEW.CHAT
                ? 'chat-details-toggle'
                : undefined
            }
            aria-pressed={props.contextOpen}
            onClick={props.onContext}
          >
            <Info size={16} aria-hidden="true" />
          </IconButton>
        )}
      </div>
    </header>
  );
}
