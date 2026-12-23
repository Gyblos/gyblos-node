'use client';

import { useSearchParams } from 'next/navigation';

import { TX_TYPE_LABELS } from '../lib/chain-txs-shape';
import { TX_TYPE, type TxType } from '../lib/constants';
import { typeHref } from '../lib/paging';
import type { Drawing } from './board/icon';
import { SegmentedControl } from './board/segmented-control';
import {
  DepositIcon,
  PaidOutIcon,
  RentReturnedIcon,
  SettledIcon,
} from './icons';
import { useQueryNavigation } from './query-region';

const ICONS: Record<TxType, Drawing> = {
  deposit: DepositIcon,
  settled: SettledIcon,
  payout: PaidOutIcon,
  reclaim: RentReturnedIcon,
};
const OPTIONS: {
  value: TxType | typeof TX_TYPE.all;
  label: string;
  icon?: Drawing;
}[] = [
  { value: TX_TYPE.all, label: 'All' },
  ...TX_TYPE.values.map((value) => ({
    value,
    label: TX_TYPE_LABELS[value],
    icon: ICONS[value],
  })),
];

export function TypeControl({ selected }: { selected: TxType | null }) {
  const navigate = useQueryNavigation();
  const searchParams = useSearchParams();
  return (
    <SegmentedControl
      label="Transaction type"
      options={OPTIONS}
      selected={selected ?? TX_TYPE.all}
      onChange={(next) =>
        navigate(
          typeHref(searchParams.toString(), next === TX_TYPE.all ? null : next),
        )
      }
    />
  );
}
