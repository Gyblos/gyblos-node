// Buyer navigation and local conversation history; never starts inference or payments.
import { Key, Plus, Pulse } from '@phosphor-icons/react';

import { CHAT_STORAGE_STATE, type ChatArchiveState } from '../constants';
import type { ChatController } from './chat-controller';
import { AgentLogos } from './ConnectEntry';
import { MAIN_NAV, SIDEBAR_ACTION, UI_VIEW } from './constants';
import { ConversationHistory } from './ConversationHistory';
import {
  APP_MODE,
  CREW_SECTION,
  type AppMode,
  type CrewSection,
} from './crew-shared';
import type { View } from './model-types';
import { SidebarActionIcon } from './SidebarActionIcon';
import { SidebarIcon } from './SidebarIcon';
import { Button, IconButton } from './UI';

type Props = {
  view: View;
  collapsed: boolean;
  chat: ChatController;
  storageState: ChatArchiveState;
  navigate: (view: View) => void;
  onNewChat: () => void;
  onOpenChat: (id: string) => void;
  mode?: AppMode;
  crewSection?: CrewSection;
  onCrewSection?: (section: CrewSection) => void;
};

function NavigationItem({
  item,
  view,
  navigate,
}: {
  item: (typeof MAIN_NAV)[number];
  view: View;
  navigate: Props['navigate'];
}) {
  return (
    <IconButton
      className="preview-rail-item"
      title={item.label}
      label={item.label}
      aria-current={view === item.name ? 'page' : undefined}
      onClick={() => navigate(item.name)}
    >
      {item.name === UI_VIEW.CONNECT ? (
        <SidebarActionIcon kind={SIDEBAR_ACTION.LINK} />
      ) : item.name === UI_VIEW.PAYMENTS ? (
        <SidebarActionIcon kind={SIDEBAR_ACTION.WALLET} />
      ) : item.name === UI_VIEW.TOOLS ? (
        <SidebarActionIcon kind={SIDEBAR_ACTION.TOOLS} />
      ) : (
        <SidebarIcon name={item.name} />
      )}
    </IconButton>
  );
}

function ConversationList({
  chat,
  view,
  onOpenChat,
  storageState,
  collapsed,
  onNewChat,
  navigate,
}: Pick<
  Props,
  | 'chat'
  | 'view'
  | 'onOpenChat'
  | 'storageState'
  | 'collapsed'
  | 'onNewChat'
  | 'navigate'
>) {
  const loading = storageState === CHAT_STORAGE_STATE.LOADING;
  return (
    <section
      className="preview-chat-panel"
      aria-label="Conversation history"
      inert={collapsed}
      aria-hidden={collapsed || undefined}
    >
      <Button
        className="ui-nav-row preview-new-chat"
        disabled={loading}
        onClick={onNewChat}
      >
        <Plus size={16} />
        <span>New chat</span>
      </Button>
      <Button
        className="ui-nav-row preview-agents-entry"
        onClick={() => navigate(UI_VIEW.CONNECT)}
      >
        <AgentLogos />
        <span>Connect agents</span>
      </Button>
      <ConversationHistory
        chat={chat}
        chatVisible={view === UI_VIEW.CHAT}
        loading={loading}
        open={onOpenChat}
      />
    </section>
  );
}

const CREW_RAIL = [
  {
    section: CREW_SECTION.SHARING,
    label: 'Sharing',
    icon: <SidebarActionIcon kind={SIDEBAR_ACTION.LINK} />,
  },
  { section: CREW_SECTION.KEYS, label: 'Keys', icon: <Key size={16} /> },
  { section: CREW_SECTION.USAGE, label: 'Usage', icon: <Pulse size={16} /> },
] as const;
function CrewRail(props: Props) {
  const current = props.crewSection ?? CREW_SECTION.SHARING;
  return (
    <>
      {CREW_RAIL.map((item, index) => (
        <span key={item.section} style={{ display: 'contents' }}>
          {index === 0 && <h2 className="preview-rail-caption">Share</h2>}
          {index === 1 && <h2 className="preview-rail-caption">Review</h2>}
          <button
            type="button"
            className="preview-rail-item preview-rail-labeled"
            aria-current={
              props.view === UI_VIEW.TOOLS && current === item.section
                ? 'page'
                : undefined
            }
            onClick={() => {
              props.onCrewSection?.(item.section);
              props.navigate(UI_VIEW.TOOLS);
            }}
          >
            <span className="preview-rail-icon" aria-hidden="true">
              {item.icon}
            </span>
            <span className="preview-rail-label">{item.label}</span>
          </button>
        </span>
      ))}
      <span className="preview-rail-spacer" />
    </>
  );
}
export function BuyerSidebar(props: Props) {
  const crew = props.mode === APP_MODE.CREW;
  return (
    <aside
      id="app-sidebar"
      className="sidebar buyer-sidebar"
      data-mode={props.mode ?? APP_MODE.SOLO}
    >
      <nav aria-label="Main navigation" className="preview-rail">
        {crew ? (
          <CrewRail {...props} />
        ) : (
          MAIN_NAV.filter((item) => item.name !== UI_VIEW.ACTIVITY).map(
            (item) => (
              <NavigationItem
                key={item.name}
                item={item}
                view={props.view}
                navigate={props.navigate}
              />
            ),
          )
        )}
        {!crew && <span className="preview-rail-spacer" />}
        {crew ? (
          <button
            type="button"
            className="preview-rail-item preview-rail-labeled"
            aria-current={props.view === UI_VIEW.SETTINGS ? 'page' : undefined}
            onClick={() => props.navigate(UI_VIEW.SETTINGS)}
          >
            <span className="preview-rail-icon" aria-hidden="true">
              <SidebarActionIcon kind={SIDEBAR_ACTION.SETTINGS} />
            </span>
            <span className="preview-rail-label">Settings</span>
          </button>
        ) : (
          <IconButton
            label="Settings"
            className="preview-rail-item"
            aria-current={props.view === UI_VIEW.SETTINGS ? 'page' : undefined}
            onClick={() => props.navigate(UI_VIEW.SETTINGS)}
          >
            <SidebarActionIcon kind={SIDEBAR_ACTION.SETTINGS} />
          </IconButton>
        )}
      </nav>
      {!crew && <ConversationList {...props} />}
    </aside>
  );
}
