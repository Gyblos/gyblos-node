// Buyer navigation and local conversation history; never starts inference or payments.
import { CHAT_STORAGE_STATE, type ChatArchiveState } from '../constants';
import type { ChatController } from './chat-controller';
import { BUTTON_VARIANT, MAIN_NAV, SIDEBAR_ACTION, UI_VIEW } from './constants';
import { ConversationHistory } from './ConversationHistory';
import { ChartBar, MagnifyingGlass, PlugsConnected, Plus } from './Icons';
import type { View } from './model-types';
import { SidebarActionIcon } from './SidebarActionIcon';
import { SidebarIcon } from './SidebarIcon';
import { Button } from './UI';
import type { WelcomeCreditState } from './useWelcomeCredit';
import { presentation } from './WelcomeCredit';

type Props = {
  view: View;
  collapsed: boolean;
  chat: ChatController;
  storageState: ChatArchiveState;
  navigate: (view: View) => void;
  onNewChat: () => void;
  onOpenChat: (id: string) => void;
  onQuickActions: () => void;
  onCreateKey: () => void;
  credit: WelcomeCreditState;
  notify: (message: string) => void;
};

function NavigationIcon({ name }: { name: View }) {
  if (name === UI_VIEW.CONNECT)
    return <PlugsConnected size={16} aria-hidden="true" />;
  if (name === UI_VIEW.ACTIVITY)
    return <ChartBar size={16} aria-hidden="true" />;
  if (name === UI_VIEW.PAYMENTS)
    return <SidebarActionIcon kind={SIDEBAR_ACTION.WALLET} />;
  if (name === UI_VIEW.TOOLS)
    return <SidebarActionIcon kind={SIDEBAR_ACTION.TOOLS} />;
  if (name === UI_VIEW.SETTINGS)
    return <SidebarActionIcon kind={SIDEBAR_ACTION.SETTINGS} />;
  return <SidebarIcon name={name} />;
}

function NavigationItem({
  item,
  view,
  collapsed,
  navigate,
}: {
  item: { name: View; label: string };
  view: View;
  collapsed: boolean;
  navigate: Props['navigate'];
}) {
  return (
    <Button
      className="ui-nav-row ui-sidebar-motion-control"
      aria-label={item.label}
      title={collapsed ? item.label : undefined}
      aria-current={view === item.name ? 'page' : undefined}
      onClick={() => navigate(item.name)}
    >
      <NavigationIcon name={item.name} />
      <span>{item.label}</span>
    </Button>
  );
}

function ConversationList({
  chat,
  onOpenChat,
  storageState,
  collapsed,
  onNewChat,
  notify,
}: Pick<
  Props,
  'chat' | 'onOpenChat' | 'storageState' | 'collapsed' | 'onNewChat' | 'notify'
>) {
  const loading = storageState === CHAT_STORAGE_STATE.LOADING;
  return (
    <section
      className="side-chats"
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
      <ConversationHistory
        chat={chat}
        chatVisible
        loading={loading}
        open={onOpenChat}
        notify={notify}
      />
    </section>
  );
}

function SidebarCredit({
  credit,
  open,
}: {
  credit: WelcomeCreditState;
  open(): void;
}) {
  if (!credit) return null;
  const { eligible, expiry, balance } = presentation(credit.credit);
  if (!eligible && !expiry) return null;
  return (
    <Button className="side-credit" onClick={open}>
      <span>
        <strong>Credit</strong>
        <span>{eligible ? '$0.00' : balance}</span>
      </span>
      <small>
        {eligible
          ? '$5 to claim'
          : 'Expires on ' +
            new Date(expiry).toLocaleDateString('en-US', {
              month: 'long',
              day: 'numeric',
            })}
      </small>
    </Button>
  );
}

export function BuyerSidebar(props: Props) {
  const { view, collapsed, navigate } = props;
  return (
    <aside
      id="app-sidebar"
      className="sidebar buyer-sidebar buyer-sidebar--labels"
    >
      <nav aria-label="Main navigation" className="side-nav">
        <Button
          className="ui-nav-row"
          aria-label="Quick actions"
          title={collapsed ? 'Quick actions' : undefined}
          aria-haspopup="dialog"
          aria-keyshortcuts="Meta+K Control+K"
          onClick={props.onQuickActions}
        >
          <MagnifyingGlass size={16} aria-hidden="true" />
          <span>Quick actions</span>
        </Button>
        {[...MAIN_NAV, { name: UI_VIEW.SETTINGS, label: 'Settings' }].map(
          (item) => (
            <NavigationItem
              key={item.name}
              item={item}
              view={view}
              collapsed={collapsed}
              navigate={navigate}
            />
          ),
        )}
      </nav>
      {view === UI_VIEW.CHAT && <ConversationList {...props} />}
      <div className="side-foot" inert={collapsed}>
        {view !== UI_VIEW.KEYS && (
          <Button
            className="key-cta"
            variant={BUTTON_VARIANT.PRIMARY}
            onClick={props.onCreateKey}
          >
            <Plus size={16} aria-hidden="true" />
            Create API key
          </Button>
        )}
        <SidebarCredit
          credit={props.credit}
          open={() => navigate(UI_VIEW.PAYMENTS)}
        />
      </div>
    </aside>
  );
}
