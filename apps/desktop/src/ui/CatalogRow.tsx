import { RESPONSE_METRICS } from '../constants';
import { offerCount, type CatalogGroup } from './catalog-filters';
import { Check, CheckSquare, Square, Star } from './Icons';
import { chatModelFamily } from './model-mark';
import { contextRange, publisherName } from './model-menu-groups';
import { groupPrice, usdPerMtok } from './model-price';
import { modelTitle } from './model-title';
import type { ModelOption } from './model-types';
import { ModelMark } from './ModelMark';
import { IconButton } from './UI';

export type RowChoice = {
  comparing: boolean;
  compared: readonly string[];
  full: boolean;
  favorites: ReadonlySet<string>;
  compare(name: string): void;
  favorite(name: string): void;
};

export function CatalogRow({
  group,
  selectedId,
  automatic,
  choice,
  open,
}: {
  group: CatalogGroup;
  selectedId: string;
  automatic: boolean;
  choice: RowChoice;
  open(name: string): void;
}) {
  const { name, offers } = group;
  const [first] = offers;
  const auto = automatic && selectedId === 'auto/' + name;
  const selected = auto || offers.some(({ id }) => id === selectedId);
  const count = offerCount(group);
  return (
    <div className="preview-model-item" data-current={selected}>
      <button
        type="button"
        className="preview-model-head preview-model-summary"
        aria-haspopup="dialog"
        title={name}
        onClick={() => open(name)}
      >
        <ModelMark family={chatModelFamily(first)} name={name} />
        <span className="preview-model-copy">
          <strong>
            {modelTitle(name)}
            {selected && <Check size={14} aria-label="In use" />}
          </strong>
          <small>
            {publisherName(first)}, {contextRange(offers)}
            {auto && ', Auto'}
          </small>
        </span>
        <span className="preview-model-stats">
          <small>{count === 1 ? '1 offer' : count + ' offers'}</small>
          <InputPriceRange offers={offers} selected={selectedId} />
        </span>
        <span className="ui-price">
          <strong>{groupPrice(offers)}</strong>
        </span>
        <span aria-hidden="true" />
      </button>
      <RowAction name={name} choice={choice} />
    </div>
  );
}

function RowAction({ name, choice }: { name: string; choice: RowChoice }) {
  const compared = choice.compared.includes(name);
  const favorite = choice.favorites.has(name);
  return choice.comparing ? (
    <IconButton
      className="preview-row-action"
      label={
        (compared ? 'Remove from comparison ' : 'Compare ') + modelTitle(name)
      }
      disabled={choice.full && !compared}
      aria-pressed={compared}
      onClick={() => choice.compare(name)}
    >
      {compared ? (
        <CheckSquare weight="fill" size={16} />
      ) : (
        <Square size={16} />
      )}
    </IconButton>
  ) : (
    <IconButton
      className="preview-row-action"
      label={(favorite ? 'Remove favorite ' : 'Favorite ') + modelTitle(name)}
      aria-pressed={favorite}
      onClick={() => choice.favorite(name)}
    >
      <Star size={16} weight={favorite ? 'fill' : 'regular'} />
    </IconButton>
  );
}

function InputPriceRange({
  offers,
  selected,
}: {
  offers: readonly ModelOption[];
  selected: string;
}) {
  const prices = offers.map((offer) => offer.input);
  const minimum = Math.min(...prices);
  const maximum = Math.max(...prices);
  if (minimum === maximum) return null;
  const active = offers.find((offer) => offer.id === selected);
  const position = active
    ? (RESPONSE_METRICS.PERCENT_SCALE * (active.input - minimum)) /
      (maximum - minimum)
    : 0;
  return (
    <span
      className="preview-price-range"
      aria-label={
        'Input price from ' + usdPerMtok(minimum) + ' to ' + usdPerMtok(maximum)
      }
    >
      <span>{usdPerMtok(minimum)}</span>
      <span className="preview-price-track">
        {active && <span style={{ left: position + '%' }} />}
      </span>
      <span>{usdPerMtok(maximum)}</span>
    </span>
  );
}
