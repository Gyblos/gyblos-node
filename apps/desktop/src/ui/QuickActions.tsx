import { useEffect, useState, useSyncExternalStore } from 'react';

import type { ChatController } from './chat-controller';
import { MAIN_NAV, UI_VIEW } from './constants';
import { ChatCircle, GearSix } from './Icons';
import { Modal } from './Modal';
import { chatModelFamily } from './model-mark';
import { modelTitle } from './model-title';
import type { CatalogModel, View } from './model-types';
import { ModelMark } from './ModelMark';
import { QUICK_KIND, quickActions, type QuickAction } from './quick-actions';
import { SidebarIcon } from './SidebarIcon';
import { Button, SearchField } from './UI';

const OPTION_ID = 'gy-command-';
const PAGES = [
  ...MAIN_NAV.map(({ name, label }) => ({ id: name, label })),
  { id: UI_VIEW.SETTINGS, label: 'Settings' },
];
const DETAIL = {
  [QUICK_KIND.PAGE]: 'Go to',
  [QUICK_KIND.CHAT]: 'Conversation',
  [QUICK_KIND.MODEL]: 'Model',
} as const;

type Props = {
  chat: ChatController;
  models: readonly CatalogModel[];
  close(): void;
  navigate(view: View): void;
  onOpenChat(id: string): void;
  onModel(offer: CatalogModel): void;
};

function useQuickLists({ chat, models }: Pick<Props, 'chat' | 'models'>) {
  const { sessions } = useSyncExternalStore(chat.subscribe, chat.getSnapshot);
  const offers = new Map<string, CatalogModel>();
  for (const model of models) {
    const known = offers.get(model.name);
    if (!known || (model.free && !known.free)) offers.set(model.name, model);
  }
  const chats = sessions
    .map(({ id, title, messages, draft }) => ({
      id,
      label: messages.length ? title : draft.trim(),
    }))
    .filter(({ label }) => label)
    .reverse();
  const names = [...offers.keys()].map((name) => ({
    id: name,
    label: modelTitle(name),
  }));
  return { offers, lists: { pages: PAGES, chats, models: names } };
}

export function QuickActions(props: Props) {
  const { offers, lists } = useQuickLists(props);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const items = quickActions(lists, query);
  const selected = Math.min(index, items.length - 1);
  useEffect(() => {
    document
      .getElementById(OPTION_ID + selected)
      ?.scrollIntoView({ block: 'nearest' });
  }, [selected, query]);
  const run = ({ kind, id }: QuickAction) => {
    props.close();
    if (kind === QUICK_KIND.CHAT) props.onOpenChat(id);
    const page = PAGES.find((item) => item.id === id);
    if (kind === QUICK_KIND.PAGE && page) props.navigate(page.id);
    const offer = offers.get(id);
    if (kind === QUICK_KIND.MODEL && offer) props.onModel(offer);
  };
  return (
    <Modal title="Quick actions" size="sm" close={props.close}>
      <SearchField
        autoFocus
        label="Search quick actions"
        placeholder="Search pages, models or chats"
        value={query}
        role="combobox"
        aria-expanded
        aria-controls="gy-results"
        aria-autocomplete="list"
        aria-activedescendant={selected >= 0 ? OPTION_ID + selected : undefined}
        onValueChange={(text) => {
          setQuery(text);
          setIndex(0);
        }}
        onKeyDown={(event) => {
          if (!items.length || event.nativeEvent.isComposing) return;
          const item = items[selected];
          if (event.key === 'Enter' && item) {
            event.preventDefault();
            run(item);
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            setIndex((selected + step + items.length) % items.length);
          }
        }}
      />
      <div id="gy-results" role="listbox" aria-label="Quick actions">
        {items.map((item, position) => (
          <Button
            key={item.key}
            id={OPTION_ID + position}
            role="option"
            tabIndex={-1}
            aria-selected={position === selected}
            onClick={() => run(item)}
          >
            <QuickIcon item={item} offer={offers.get(item.id)} />
            <span>{item.label}</span>
            <small>{DETAIL[item.kind]}</small>
          </Button>
        ))}
      </div>
      {!items.length && (
        <p role="status">No matches. Try a model name or chat title.</p>
      )}
      <small className="ui-help-text">
        ↑ ↓ to move, Enter to select, Esc to close
      </small>
    </Modal>
  );
}

function QuickIcon({
  item,
  offer,
}: {
  item: QuickAction;
  offer: CatalogModel | undefined;
}) {
  if (item.kind === QUICK_KIND.CHAT)
    return <ChatCircle size={16} aria-hidden="true" />;
  if (item.kind === QUICK_KIND.MODEL && offer)
    return <ModelMark family={chatModelFamily(offer)} name={offer.name} />;
  const page = MAIN_NAV.find(({ name }) => name === item.id);
  return page ? (
    <SidebarIcon name={page.name} />
  ) : (
    <GearSix size={16} aria-hidden="true" />
  );
}
