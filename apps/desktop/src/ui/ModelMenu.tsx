import { useRef, useState } from 'react';

import { MODEL_SOURCE } from './constants';
import {
  ArrowsOut,
  CaretRight,
  Check,
  Globe,
  SquaresFour,
  Star,
  Wallet,
} from './Icons';
import { LogoArt } from './LogoArt';
import { Facts, Pair } from './Management';
import { unofficialAuthor } from './model-author';
import { savedFavorites, toggleSavedFavorite } from './model-favorites';
import { chatModelFamily } from './model-mark';
import {
  groupMatches,
  menuGroups,
  publisherName,
  type ModelMenuGroup,
} from './model-menu-groups';
import { groupPrice, LISTED_FEE, usdPerMtok } from './model-price';
import { modelTitle } from './model-title';
import type { ModelOption } from './model-types';
import { ModelMark } from './ModelMark';
import { picksUnseen, turnedPaid, useShownModels } from './seller-pick';
import { SellerChoices } from './SellerChoices';
import { lowestRate, SellerStrategies } from './SellerStrategies';
import { Swap } from './Swap';
import { IconButton, MenuItem } from './UI';

export type AutoSeller = {
  buyerModels: readonly string[];
  paid: boolean;
  choose(name: string): void;
};
type Filter = { publisher: string; favorites: boolean };
const EVERY_MODEL: Filter = { publisher: '', favorites: false };

export function ModelMenu({
  opening,
  model,
  models,
  auto,
  query,
  showBrowse,
  networkOnly,
  close,
  onSelect,
  onCompare,
  onAddFunds,
  onBrowse,
}: {
  opening: number;
  model: ModelOption;
  models: readonly ModelOption[];
  auto?: AutoSeller;
  query: string;
  showBrowse: boolean;
  networkOnly: boolean;
  close(): void;
  onSelect(id: string): void;
  onCompare(name: string): void;
  onAddFunds(): void;
  onBrowse(): void;
}) {
  const [filter, setFilter] = useState(EVERY_MODEL);
  const [inspected, setInspected] = useState('');
  const [sellers, setSellers] = useState<string>();
  const [favorites, setFavorites] = useState(savedFavorites);
  const groups = menuGroups(models, model, auto?.buyerModels ?? []);
  const seen = useShownModels(opening, groups);
  const needle = query.trim().toLowerCase();
  const shown = groups.filter(
    (group) =>
      (!filter.publisher || group.publisher === filter.publisher) &&
      (!filter.favorites || favorites.has(group.name)) &&
      groupMatches(group, query),
  );
  const active =
    shown.find((group) => group.name === (sellers ?? inspected)) ??
    (needle ? undefined : shown.find((group) => group.selected)) ??
    shown[0];
  const open = groups.find((group) => group.name === sellers);
  const apply = (next: Filter) => {
    setSellers(undefined);
    setInspected('');
    setFilter(next);
  };
  return (
    <>
      <div className="gy-browser">
        <PublisherRail groups={groups} filter={filter} apply={apply} />
        <div
          key={`${filter.publisher} ${filter.favorites} ${needle}`}
          data-typing={needle ? true : undefined}
          className="preview-model-list"
        >
          {active && <span className="gy-highlight" aria-hidden="true" />}
          {shown.map((group) => (
            <ModelRow
              key={group.name}
              group={group}
              active={group === active}
              expanded={group.name === sellers}
              favorite={favorites.has(group.name)}
              inspect={() => setInspected(group.name)}
              onFavorite={() => setFavorites(toggleSavedFavorite(group.name))}
              onSellers={(next) => setSellers(next ? group.name : undefined)}
              onPick={() => {
                close();
                if (picksUnseen(seen, group)) onCompare(group.name);
                else onSelect(group.offers[0].id);
              }}
            />
          ))}
          {!shown.length && (
            <p className="dropdown-note" role="status">
              {filter.favorites && !favorites.size
                ? 'Star a model to save it here.'
                : 'No models found'}
            </p>
          )}
        </div>
        {active && <ModelDetails group={active} />}
      </div>
      {(showBrowse || networkOnly) && (
        <div className="preview-menu-actions">
          <small>In / out per 1M, {LISTED_FEE}</small>
          {networkOnly && (
            <IconButton
              role="menuitem"
              label="Add funds"
              onClick={() => {
                close();
                onAddFunds();
              }}
            >
              <Wallet size={16} />
            </IconButton>
          )}
          {showBrowse && (
            <IconButton
              role="menuitem"
              label="View all models"
              onClick={() => {
                close();
                onBrowse();
              }}
            >
              <ArrowsOut size={16} />
            </IconButton>
          )}
        </div>
      )}
      {open && (
        <SellerChoices
          name={open.name}
          count={open.offers.length}
          onDismiss={() => setSellers(undefined)}
        >
          <SellerStrategies
            name={open.name}
            offers={open.offers}
            turnedPaid={turnedPaid(seen, open)}
            selected={model.id}
            choose={(id) => {
              close();
              onSelect(id);
            }}
            auto={
              auto?.buyerModels.includes(open.name)
                ? {
                    paid: auto.paid,
                    choose: () => {
                      close();
                      auto.choose(open.name);
                    },
                  }
                : undefined
            }
            compare={() => {
              close();
              onCompare(open.name);
            }}
          />
        </SellerChoices>
      )}
    </>
  );
}

function PublisherRail({
  groups,
  filter,
  apply,
}: {
  groups: readonly ModelMenuGroup[];
  filter: Filter;
  apply(filter: Filter): void;
}) {
  const publishers = new Map(
    groups.map((group) => [group.publisher, group.offers[0]]),
  );
  return (
    <div className="gy-labs" role="group" aria-label="Filter by publisher">
      <IconButton
        label="All publishers"
        aria-pressed={!filter.publisher && !filter.favorites}
        onClick={() => apply(EVERY_MODEL)}
      >
        <SquaresFour size={16} />
      </IconButton>
      <IconButton
        label="Favorites"
        aria-pressed={filter.favorites}
        onClick={() => apply({ publisher: '', favorites: !filter.favorites })}
      >
        <Star size={16} weight={filter.favorites ? 'fill' : 'regular'} />
      </IconButton>
      {[...publishers].map(([name, item]) => {
        const family = chatModelFamily(item);
        const pressed = filter.publisher === name;
        return (
          <IconButton
            key={name}
            label={name}
            aria-pressed={pressed}
            onClick={() =>
              apply({ publisher: pressed ? '' : name, favorites: false })
            }
          >
            {family ? (
              <ModelMark family={family} name={name} />
            ) : (
              <Globe size={16} aria-hidden="true" />
            )}
          </IconButton>
        );
      })}
    </div>
  );
}

function ModelRow({
  group,
  active,
  expanded,
  favorite,
  inspect,
  onFavorite,
  onSellers,
  onPick,
}: {
  group: ModelMenuGroup;
  active: boolean;
  expanded: boolean;
  favorite: boolean;
  inspect(): void;
  onFavorite(): void;
  onSellers(open: boolean): void;
  onPick(): void;
}) {
  const { name, offers, selected, choosesSeller } = group;
  const row = useRef<HTMLDivElement>(null);
  const author = unofficialAuthor(name);
  return (
    <div className="gy-option" ref={row}>
      <MenuItem
        data-model-row={name}
        data-model={choosesSeller ? name : undefined}
        data-active={active || undefined}
        role="menuitemradio"
        checked={selected}
        aria-haspopup={choosesSeller ? 'menu' : undefined}
        aria-expanded={choosesSeller ? expanded : undefined}
        label={modelTitle(name)}
        title={modelTitle(name) === name ? undefined : name}
        leading={<ModelMark family={chatModelFamily(offers[0])} name={name} />}
        badge={
          <>
            {author && <span className="gy-author">by {author}</span>}
            {choosesSeller && (
              <CaretRight size={13} className="preview-menu-caret" />
            )}
            <span className="gy-slot" aria-hidden="true">
              {selected && <Check size={16} />}
            </span>
            <span
              className="gy-rate"
              data-free={offers.every((offer) => offer.free) || undefined}
            >
              {groupPrice(offers)}
            </span>
          </>
        }
        onPointerEnter={inspect}
        onFocus={inspect}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowRight' || !choosesSeller) return;
          event.preventDefault();
          onSellers(true);
          requestAnimationFrame(() =>
            row.current
              ?.closest('.preview-model-menu')
              ?.querySelector<HTMLElement>(
                '.preview-seller-flyout [role="menuitemradio"]:not(:disabled)',
              )
              ?.focus(),
          );
        }}
        onClick={() => (choosesSeller ? onSellers(!expanded) : onPick())}
      />
      <IconButton
        className="gy-star"
        label={(favorite ? 'Remove favorite ' : 'Favorite ') + modelTitle(name)}
        aria-pressed={favorite}
        onClick={onFavorite}
      >
        <Star size={14} weight={favorite ? 'fill' : 'regular'} />
      </IconButton>
    </div>
  );
}

function ModelDetails({ group }: { group: ModelMenuGroup }) {
  const best = lowestRate(group.offers);
  const family = chatModelFamily(best);
  const announced = best.source === MODEL_SOURCE.ANNOUNCED;
  const count = group.offers.length;
  const summary = announced
    ? count + (count === 1 ? ' offer' : ' offers')
    : publisherName(best);
  const price = (value: number) => (best.free ? 'Free' : usdPerMtok(value));
  return (
    <div className="gy-inspector" role="group" aria-label="Model details">
      {family && <LogoArt family={family} />}
      <div className="gy-label">
        <ModelMark key={family} family={family} name={group.name} />
        <strong>
          <Swap>{modelTitle(group.name)}</Swap>
        </strong>
      </div>
      <div className="gy-extra">
        <p>
          <Swap>{summary}</Swap>
        </p>
        <Facts compact>
          <Pair label="Context" value={<Swap>{group.context}</Swap>} />
          <Pair label="In / 1M" value={<Swap>{price(best.input)}</Swap>} />
          <Pair label="Out / 1M" value={<Swap>{price(best.output)}</Swap>} />
        </Facts>
      </div>
    </div>
  );
}
