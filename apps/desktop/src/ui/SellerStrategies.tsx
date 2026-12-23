import {
  Check,
  CurrencyCircleDollar,
  Lightning,
  ShieldCheck,
  Sparkle,
  type Icon,
} from './Icons';
import { Modal } from './Modal';
import { priceRange } from './model-price';
import type { ModelOption } from './model-types';
import { OfferTable } from './OfferTable';
import { Tag } from './Tag';
import { MenuItem } from './UI';

function Strategy({
  icon: Icon,
  label,
  detail,
  price,
  checked = false,
  choose,
}: {
  icon: Icon;
  label: string;
  detail: string;
  price?: string;
  checked?: boolean;
  choose?: () => void;
}) {
  return (
    <MenuItem
      data-strategy
      role="menuitemradio"
      label={label}
      detail={detail}
      disabled={!choose}
      checked={checked}
      leading={
        <span className="preview-strategy-icon">
          <Icon size={16} />
        </span>
      }
      badge={
        price ? (
          <span className="preview-offer-price">{price}</span>
        ) : (
          !choose && <Tag>Unavailable</Tag>
        )
      }
      trailing={
        checked ? (
          <Check size={16} aria-hidden="true" />
        ) : (
          <span className="preview-check-slot" aria-hidden="true" />
        )
      }
      onClick={choose}
    />
  );
}
export function lowestRate(offers: readonly ModelOption[]) {
  return offers.reduce((best, item) =>
    (item.free && !best.free) ||
    (item.free === best.free &&
      item.input + item.output < best.input + best.output)
      ? item
      : best,
  );
}
export function SellerStrategies({
  name,
  offers,
  turnedPaid,
  auto,
  selected,
  choose,
  compare,
}: {
  name: string;
  offers: readonly ModelOption[];
  turnedPaid: boolean;
  auto?: { paid: boolean; choose(): void };
  selected: string;
  choose: (id: string) => void;
  compare: () => void;
}) {
  const lowest = lowestRate(offers);
  return (
    <>
      <Strategy
        icon={Sparkle}
        label="Auto"
        detail={
          !auto
            ? 'No automatic route for this model'
            : auto.paid
              ? 'Choose a seller within your limits'
              : 'Free offers only'
        }
        checked={selected === 'auto/' + name}
        choose={auto?.choose}
      />
      <Strategy
        icon={CurrencyCircleDollar}
        label="Cheapest"
        detail={
          lowest.free
            ? 'Free offer'
            : turnedPaid
              ? 'The free offer is gone'
              : 'Lowest combined input and output rate'
        }
        price={
          lowest.free ? 'Free' : turnedPaid ? undefined : priceRange(lowest)
        }
        checked={selected === lowest.id}
        choose={turnedPaid ? undefined : () => choose(lowest.id)}
      />
      <Strategy icon={Lightning} label="Fastest" detail="No measured latency" />
      <Strategy
        icon={ShieldCheck}
        label="Most reliable"
        detail="No measured reliability"
      />
      {offers.length > 1 && (
        <MenuItem
          footer
          label={'Compare ' + offers.length + ' offers'}
          onClick={compare}
        />
      )}
    </>
  );
}
export function OfferComparison({
  name,
  offers,
  selected,
  close,
  choose,
}: {
  name: string;
  offers: readonly ModelOption[];
  selected: string;
  close(): void;
  choose(id: string): void;
}) {
  return (
    <Modal title={name} size="lg" close={close}>
      <p className="ui-help-text">
        Advertised input and output prices per million tokens.
      </p>
      <OfferTable
        name={name}
        offers={offers}
        selected={selected}
        choose={choose}
      />
    </Modal>
  );
}
