import { Users } from 'lucide-react';

import type { NetworkBuyers } from '../lib/collector';
import { DISPLAY } from '../lib/constants';
import type { RangeDays } from '../lib/range';
import { buyersText, newBuyersText } from '../lib/usage';
import { StatCard, type Variant } from './board/stat-card';

const MIN = DISPLAY.minPublicBuyers;

export function BuyersCard({
  buyers,
  days,
  variant,
  className,
}: {
  buyers: NetworkBuyers | null;
  days: RangeDays;
  variant?: Variant;
  className?: string;
}) {
  const side = (figure: 'free' | 'paid') =>
    buyersText(buyers?.[figure].allTime ?? null);
  const rows = variant === 'footer' ? 'row-span-4' : 'row-span-3';
  return (
    <div
      className={`${rows} grid grid-rows-subgrid gap-y-0 ${className ?? ''}`}
    >
      <StatCard
        variant={variant}
        icon={Users}
        label="Buyers, all time"
        hint={`Distinct buyers up to the end of yesterday: free buyers by node ID, paid buyers by wallet (or by node ID when the receipt names no wallet), never added together. A buyer counts from its first receipt reported by the seller and not disputed by the buyer, and stays counted if that receipt is disputed later. New: that first receipt falls in the range. Counts below ${MIN} are shown as < ${MIN}.`}
        sides={{ free: side('free'), paid: side('paid') }}
        caption={
          <span
            data-loading-field=""
            className="block min-h-8 @min-[28rem]:min-h-4"
          >
            {newBuyersText(buyers, days)}
          </span>
        }
      />
    </div>
  );
}
