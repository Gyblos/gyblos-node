'use client';

import { useSearchParams } from 'next/navigation';

import { TX_TYPE_LABELS } from '../lib/chain-txs-shape';
import { TX_TYPE, type TxType } from '../lib/constants';
import { typeHref } from '../lib/paging';
import { SegmentedControl } from './board/segmented-control';
import { useQueryNavigation } from './query-region';

const OPTIONS: { value: TxType | typeof TX_TYPE.all; label: string }[] = [
  { value: TX_TYPE.all, label: 'All' },
  ...TX_TYPE.values.map((value) => ({ value, label: TX_TYPE_LABELS[value] })),
];

export function TypeControl({ selected }: { selected: TxType | null }) {
  const navigate = useQueryNavigation();
  const searchParams = useSearchParams();
  return (
    <div className="max-w-full overflow-x-auto">
      <SegmentedControl
        label="Transaction type"
        options={OPTIONS}
        selected={selected ?? TX_TYPE.all}
        onChange={(next) =>
          navigate(
            typeHref(
              searchParams.toString(),
              next === TX_TYPE.all ? null : next,
            ),
          )
        }
      />
    </div>
  );
}
