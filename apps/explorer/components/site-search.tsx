'use client';

import { useRouter } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as KeyEvent,
} from 'react';
import {
  Button as AriaButton,
  Autocomplete,
  Collection,
  Dialog,
  Header,
  Input,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  Modal,
  ModalOverlay,
  RouterProvider,
  SearchField,
} from 'react-aria-components';

import { SEARCH, UNAVAILABLE } from '../lib/constants';
import type { SearchGroup, SearchMark } from '../lib/search';
import { Button } from './board/button';
import { Icon } from './board/icon';
import {
  AddressIcon,
  ChannelIcon,
  CloseIcon,
  SearchIcon,
  TransactionsIcon,
} from './icons';
import { MarkTile } from './mark-tile';
import { ModelLogo } from './model-logo';
import { Robot } from './robot';

const LABEL = 'Search sellers, models, addresses, transactions';

const ICONS = {
  address: AddressIcon,
  channel: ChannelIcon,
  transaction: TransactionsIcon,
} as const;

function ItemMark({ mark }: { mark: SearchMark }) {
  if (mark.type === 'seller') return <Robot nodeId={mark.nodeId} />;
  if (mark.type === 'model')
    return <ModelLogo modelId={mark.modelId} view={{ family: mark.family }} />;
  return <MarkTile icon={ICONS[mark.type]} />;
}

type InputKeyEvent = KeyEvent<HTMLInputElement>;
interface Answer {
  groups: SearchGroup[];
  complete: boolean;
}
interface Lookup {
  open: boolean;
  query: string;
  answer: Answer | null;
}
const UNREAD: Answer = { groups: [], complete: false };

function useResults(open: boolean, query: string) {
  const [lookup, setLookup] = useState<Lookup>({ open, query, answer: null });
  const matches = lookup.open === open && lookup.query === query;
  if (!matches) setLookup({ open, query, answer: null });

  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    const save = (answer: Answer) => {
      if (!abort.signal.aborted) setLookup({ open, query, answer });
    };
    const read = async () => {
      const params = new URLSearchParams({ [SEARCH.param]: query });
      try {
        const response = await fetch(`${SEARCH.path}?${params.toString()}`, {
          signal: abort.signal,
        });
        save(response.ok ? ((await response.json()) as Answer) : UNREAD);
      } catch {
        save(UNREAD);
      }
    };
    const timer = window.setTimeout(
      () => void read(),
      query ? SEARCH.delayMs : 0,
    );
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [open, query]);
  return open && matches ? lookup.answer : null;
}

function Results({
  found,
  query,
  onPick,
}: {
  found: Answer | null;
  query: string;
  onPick: () => void;
}) {
  return (
    <ListBox
      aria-label="Results"
      items={found?.groups ?? []}
      selectionMode="none"
      onAction={onPick}
      className="max-h-[400px] overflow-auto p-1.5 outline-none max-md:max-h-[calc(100dvh-3rem)]"
      renderEmptyState={() =>
        found && query ? (
          <p className="px-2 py-3 text-muted">
            {found.complete ? `No match for “${query}”` : UNAVAILABLE}
          </p>
        ) : null
      }
    >
      {(group) => (
        <ListBoxSection id={group.title}>
          <Header className="px-2 pt-2 pb-1 text-xs text-dim">
            {group.title}
          </Header>
          <Collection items={group.items}>
            {(item) => (
              <ListBoxItem
                id={item.href}
                href={item.href}
                textValue={item.title}
                {...(item.href.startsWith('/')
                  ? {}
                  : { target: '_blank', rel: 'noopener noreferrer' })}
                className="grid h-11 cursor-pointer grid-cols-[24px_auto_minmax(0,1fr)] items-center gap-2.5 rounded-md px-2 outline-none data-focused:bg-raised data-hovered:bg-raised md:h-9"
              >
                <ItemMark mark={item.mark} />
                <span className={item.code ? 'font-mono text-xs' : 'truncate'}>
                  {item.title}
                </span>
                <span className="truncate text-right text-xs text-dim">
                  {item.detail}
                </span>
              </ListBoxItem>
            )}
          </Collection>
        </ListBoxSection>
      )}
    </ListBox>
  );
}

interface Anchor {
  top: number;
  right: number;
  width: number;
}

function anchorOf(field: HTMLElement | null): Anchor | null {
  const box = field?.getBoundingClientRect();
  return box?.width
    ? {
        top: Math.max(SEARCH.gapPx, box.top - SEARCH.gapPx),
        right: window.innerWidth - box.right,
        width: Math.max(SEARCH.minWidthPx, box.width),
      }
    : null;
}

function useSearchDialog() {
  const field = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const change = useCallback((next: boolean) => {
    if (next) {
      setAnchor(anchorOf(field.current));
      setQuery('');
    }
    setOpen(next);
  }, []);
  useEffect(() => {
    const show = () => change(true);
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey))
        return;
      event.preventDefault();
      show();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener(SEARCH.openEvent, show);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(SEARCH.openEvent, show);
    };
  }, [change]);
  return { field, open, query, setQuery, anchor, change };
}

function SearchDialog({
  open,
  query,
  setQuery,
  anchor,
  change,
}: Omit<ReturnType<typeof useSearchDialog>, 'field'>) {
  const text = query.trim();
  const found = useResults(open, text);
  const openFirst = ({ key, currentTarget }: InputKeyEvent) => {
    if (key !== 'Enter' || !text || !found) return;
    const dialog = currentTarget.closest('[role="dialog"]');
    if (dialog?.querySelector('[role="option"][data-focused]')) return;
    dialog?.querySelector<HTMLElement>('[role="option"]')?.click();
  };
  return (
    <ModalOverlay
      isOpen={open}
      onOpenChange={change}
      isDismissable
      className="fixed inset-0 z-40 bg-shade transition-opacity duration-140 data-entering:opacity-0 data-exiting:opacity-0 data-exiting:duration-100"
    >
      <Modal
        {...(anchor ? { style: { ...anchor } } : {})}
        className="absolute max-w-full origin-top-right overflow-hidden border-edge bg-panel shadow-2xl transition-transform duration-160 ease-data data-entering:-translate-y-1 data-entering:scale-[0.985] max-md:inset-x-0 max-md:top-0 max-md:min-h-[60vh] max-md:border-b md:rounded-lg md:border"
      >
        <Dialog aria-label="Search" className="outline-none">
          <Autocomplete inputValue={query} onInputChange={setQuery}>
            <SearchField
              aria-label={LABEL}
              autoFocus
              className="flex h-11 items-center gap-2.5 border-b border-line pr-2 pl-3.5 text-dim"
            >
              <Icon icon={SearchIcon} className="size-4 shrink-0" />
              <Input
                placeholder="Seller, model, address or transaction"
                autoComplete="off"
                spellCheck={false}
                onKeyDown={openFirst}
                className="h-full min-w-0 flex-1 bg-transparent text-base text-ink outline-none placeholder:text-dim max-md:text-[16px] [&::-webkit-search-cancel-button]:hidden"
              />
              <AriaButton
                slot={null}
                aria-label="Close"
                onPress={() => change(false)}
                className="grid size-8 place-items-center rounded-sm text-dim outline-none hover:bg-raised hover:text-ink focus-visible:ring-2 focus-visible:ring-signal"
              >
                <Icon icon={CloseIcon} className="size-[15px]" />
              </AriaButton>
            </SearchField>
            <Results found={found} query={text} onPick={() => change(false)} />
          </Autocomplete>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

export function SiteSearch() {
  const router = useRouter();
  const { field, ...dialog } = useSearchDialog();
  const open = () => dialog.change(true);
  return (
    <RouterProvider navigate={(href) => router.push(href)}>
      <button
        ref={field}
        type="button"
        onClick={open}
        className="ml-auto flex h-8 min-w-0 max-w-[460px] flex-1 items-center gap-[7px] rounded-md border border-edge pr-1.5 pl-2.5 text-dim outline-none transition-colors duration-150 hover:border-dim focus-visible:ring-2 focus-visible:ring-signal max-md:hidden"
      >
        <Icon icon={SearchIcon} className="size-3.5 shrink-0" />
        <span className="flex-1 truncate text-left">{LABEL}</span>
        <kbd className="rounded-sm bg-raised px-[5px] font-sans text-[11px] leading-[18px] max-lg:hidden">
          ⌘K
        </kbd>
      </button>
      <button
        type="button"
        aria-label={LABEL}
        onClick={open}
        className="ml-auto grid size-11 place-items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-signal md:hidden"
      >
        <Icon icon={SearchIcon} className="size-[18px]" />
      </button>
      <SearchDialog {...dialog} />
    </RouterProvider>
  );
}

export function SearchButton() {
  return (
    <Button
      variant="control"
      onClick={() => window.dispatchEvent(new Event(SEARCH.openEvent))}
    >
      <Icon icon={SearchIcon} className="size-3.5" />
      Search
    </Button>
  );
}
