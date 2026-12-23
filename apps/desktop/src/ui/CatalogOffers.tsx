import { useState, type ComponentProps } from 'react';

import {
  ALL_LABS,
  ALL_VARIANTS,
  CATALOG_SORT,
  catalogGroups,
  catalogOptions,
  COMPARE_LIMIT,
  EVERY_MODEL,
  nextSort,
  sellerOffers,
  toggleCompared,
  type CatalogFilters,
  type CatalogGroup,
} from './catalog-filters';
import { CatalogRow, type RowChoice } from './CatalogRow';
import { CatalogSellerDialog } from './CatalogSellerDialog';
import { CompareModels } from './CompareModels';
import { BUTTON_VARIANT, CONTEXT_FILTER } from './constants';
import { HISTORY } from './history-constants';
import { ArrowDown, ArrowUp, Columns, Gift, Star } from './Icons';
import { ChoiceMenu } from './Management';
import { savedFavorites, toggleSavedFavorite } from './model-favorites';
import { LISTED_FEE } from './model-price';
import { modelTitle } from './model-title';
import type { CatalogModel } from './model-types';
import { MotionPresence } from './Motion';
import { Pagination } from './Pagination';
import { SELLER_STRATEGY, useSellerPick } from './seller-pick';
import { lowestRate } from './SellerStrategies';
import { Button, List } from './UI';

type Change = (next: Partial<CatalogFilters>) => void;

type Props = {
  policy?: ComponentProps<typeof CatalogSellerDialog>['policy'];
  models: readonly CatalogModel[];
  query: string;
  selected: string;
  automatic: boolean;
  buyerModels: readonly string[];
  name: string | undefined;
  onOpen(name: string | undefined): void;
  onAuto(name: string): void;
  onSelect(id: string): void;
  clearQuery(): void;
};

export function CatalogOffers(props: Props) {
  const [filters, setFilters] = useState(EVERY_MODEL);
  const [favorites, setFavorites] = useState(savedFavorites);
  const [comparing, setComparing] = useState(false);
  const [compared, setCompared] = useState<readonly string[]>([]);
  const groups = catalogGroups(
    props.models,
    { ...filters, query: props.query },
    favorites,
  );
  const change: Change = (next) =>
    setFilters((current) => ({ ...current, ...next }));
  const choice: RowChoice = {
    comparing,
    compared,
    full: compared.length >= COMPARE_LIMIT,
    favorites,
    compare: (item) => setCompared(toggleCompared(compared, item)),
    favorite: (item) => setFavorites(toggleSavedFavorite(item)),
  };
  return (
    <>
      <CatalogToggles
        filters={filters}
        saved={favorites.size}
        comparing={comparing}
        change={change}
        compare={() => {
          setComparing(!comparing);
          setCompared([]);
        }}
      />
      <CatalogMenus
        models={props.models}
        filters={filters}
        count={groups.length}
        change={change}
      />
      {comparing && <CompareBar models={props.models} compared={compared} />}
      <CatalogList
        key={JSON.stringify([filters, props.query])}
        groups={groups}
        filters={filters}
        change={change}
        selectedId={props.selected}
        automatic={props.automatic}
        choice={choice}
        open={props.onOpen}
        clear={() => {
          setFilters(EVERY_MODEL);
          props.clearQuery();
        }}
      />
      <SellerChoice
        {...props}
        groups={groups}
        close={() => props.onOpen(undefined)}
      />
    </>
  );
}

type SellerChoiceProps = Props & {
  groups: readonly CatalogGroup[];
  close(): void;
};

function SellerChoice(props: SellerChoiceProps) {
  return (
    <MotionPresence>
      {props.name && (
        <SellerWindow key={props.name} {...props} name={props.name} />
      )}
    </MotionPresence>
  );
}

function SellerWindow({
  name,
  groups,
  close,
  ...props
}: SellerChoiceProps & { name: string }) {
  const offers = sellerOffers(groups, props.models, name);
  const auto = props.buyerModels.includes(name);
  const inUse =
    !props.automatic && offers.some(({ id }) => id === props.selected);
  const pick = useSellerPick(
    offers,
    offers.length ? lowestRate(offers) : undefined,
    {
      offerId: inUse ? props.selected : '',
      strategy: auto ? SELLER_STRATEGY.AUTO : SELLER_STRATEGY.CHEAPEST,
    },
  );
  if (!offers.length) return null;
  return (
    <CatalogSellerDialog
      name={name}
      policy={props.policy}
      offers={offers}
      pick={pick}
      choose={(id) => {
        close();
        props.onSelect(id);
      }}
      close={close}
      auto={
        auto
          ? () => {
              close();
              props.onAuto(name);
            }
          : undefined
      }
    />
  );
}

function CatalogToggles({
  filters,
  saved,
  comparing,
  change,
  compare,
}: {
  filters: CatalogFilters;
  saved: number;
  comparing: boolean;
  change: Change;
  compare(): void;
}) {
  return (
    <div className="ui-toolbar preview-rate-header">
      <div className="preview-price-controls">
        <Button
          aria-pressed={filters.free}
          onClick={() => change({ free: !filters.free })}
        >
          <Gift size={16} aria-hidden="true" />
          Free
        </Button>
        <Button
          aria-pressed={filters.favorites}
          onClick={() => change({ favorites: !filters.favorites })}
        >
          <Star
            size={16}
            weight={filters.favorites ? 'fill' : 'regular'}
            aria-hidden="true"
          />
          Favorites{saved > 0 && ' ' + saved}
        </Button>
        <Button aria-pressed={comparing} onClick={compare}>
          <Columns size={16} aria-hidden="true" />
          {comparing ? 'Cancel' : 'Compare'}
        </Button>
      </div>
      <span className="ui-help-text">
        Input / output per 1M tokens, {LISTED_FEE}
      </span>
    </div>
  );
}

function CatalogMenus({
  models,
  filters,
  count,
  change,
}: {
  models: readonly CatalogModel[];
  filters: CatalogFilters;
  count: number;
  change: Change;
}) {
  const { labs, variants, contexts } = catalogOptions(models);
  const known = (options: readonly string[], value: string, all: string) =>
    options.includes(value) ? value : all;
  const labels = contexts.map(({ label }) => label);
  const filtered =
    JSON.stringify({ ...filters, sort: '' }) !==
    JSON.stringify({ ...EVERY_MODEL, sort: '' });
  return (
    <div className="ui-toolbar preview-catalog-filters">
      <ChoiceMenu
        label="Model lab"
        value={known(labs, filters.lab, ALL_LABS)}
        options={labs}
        onChange={(lab) => change({ lab })}
      />
      {variants.length > 1 && (
        <ChoiceMenu
          label="Variant"
          value={known(variants, filters.variant, ALL_VARIANTS)}
          options={variants}
          onChange={(variant) => change({ variant })}
        />
      )}
      <ChoiceMenu
        label="Context"
        value={known(labels, filters.context, CONTEXT_FILTER.ANY)}
        options={labels}
        onChange={(context) => change({ context })}
      />
      <ChoiceMenu
        label="Sort models"
        value={filters.sort}
        options={Object.values(CATALOG_SORT)}
        onChange={(sort) => change({ sort })}
      />
      <small className="ui-help-text" aria-live="polite">
        {count === 1 ? '1 model' : count + ' models'}
      </small>
      {filtered && (
        <Button onClick={() => change({ ...EVERY_MODEL, sort: filters.sort })}>
          Clear filters
        </Button>
      )}
    </div>
  );
}

function CompareBar({
  models,
  compared,
}: {
  models: readonly CatalogModel[];
  compared: readonly string[];
}) {
  const [open, setOpen] = useState(false);
  const groups = catalogGroups(models, EVERY_MODEL, new Set()).filter(
    ({ name }) => compared.includes(name),
  );
  return (
    <div className="ui-toolbar preview-compare-bar">
      <span className="ui-help-text" aria-live="polite">
        {compared.length
          ? compared.map(modelTitle).join(', ')
          : 'Select two or three models using the boxes on the right.'}
      </span>
      <Button
        variant={BUTTON_VARIANT.PRIMARY}
        disabled={groups.length < 2}
        onClick={() => setOpen(true)}
      >
        Compare {compared.length} / {COMPARE_LIMIT}
      </Button>
      <MotionPresence>
        {open && <CompareModels groups={groups} close={() => setOpen(false)} />}
      </MotionPresence>
    </div>
  );
}

function CatalogList({
  groups,
  filters,
  change,
  clear,
  ...row
}: {
  groups: readonly CatalogGroup[];
  filters: CatalogFilters;
  change: Change;
  clear(): void;
} & Omit<ComponentProps<typeof CatalogRow>, 'group'>) {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState<number>(HISTORY.PAGE_SIZES[0]);
  const current = Math.min(page, Math.max(1, Math.ceil(groups.length / size)));
  return (
    <>
      <List label="Model catalog">
        {groups.length ? (
          <CatalogHeadings sort={filters.sort} change={change} />
        ) : (
          <div className="ui-list-empty" role="status">
            <p>
              {filters.favorites && !row.choice.favorites.size
                ? 'Star a model to keep it here.'
                : 'No models match.'}
            </p>
            <Button onClick={clear}>Show all models</Button>
          </div>
        )}
        {groups.slice((current - 1) * size, current * size).map((group) => (
          <CatalogRow key={group.name} group={group} {...row} />
        ))}
      </List>
      {groups.length >= HISTORY.PAGE_SIZES[0] && (
        <Pagination
          label="Model catalog pagination"
          page={current}
          pageSize={size}
          total={groups.length}
          onPage={setPage}
          onPageSize={(value) => {
            setSize(value);
            setPage(1);
          }}
        />
      )}
    </>
  );
}

function CatalogHeadings({
  sort,
  change,
}: {
  sort: CatalogFilters['sort'];
  change: Change;
}) {
  return (
    <div className="preview-model-columns">
      <Button
        variant={BUTTON_VARIANT.GHOST}
        onClick={() => change({ sort: nextSort(sort, CATALOG_SORT.NAME) })}
      >
        Model
        {sort === CATALOG_SORT.NAME && <ArrowUp size={12} />}
        {sort === CATALOG_SORT.NAME_REVERSED && <ArrowDown size={12} />}
      </Button>
      <span>Offers</span>
      <Button
        variant={BUTTON_VARIANT.GHOST}
        onClick={() => change({ sort: nextSort(sort, CATALOG_SORT.CHEAPEST) })}
      >
        {sort === CATALOG_SORT.CHEAPEST && <ArrowUp size={12} />}
        {sort === CATALOG_SORT.PRICIEST && <ArrowDown size={12} />}
        Input / output
      </Button>
    </div>
  );
}
