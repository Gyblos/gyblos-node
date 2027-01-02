'use client';

import { useSearchParams } from 'next/navigation';

import { IDENTITY } from '../lib/constants';
import { sellerFilterHref, type SellerFilter } from '../lib/paging';
import type { Drawing } from './board/icon';
import { SegmentedControl } from './board/segmented-control';
import { FreeIcon, VerifiedIcon } from './icons';
import { useQueryNavigation } from './query-region';

const LABELS: Record<SellerFilter, string> = {
  all: 'All',
  verified: 'Verified',
  free: 'Free',
  credits: 'Accepts credits',
};
const ICONS: Partial<Record<SellerFilter, Drawing>> = {
  verified: VerifiedIcon,
  free: FreeIcon,
};
const OPTIONS = IDENTITY.filters.map((value) => ({
  value,
  label: LABELS[value],
  icon: ICONS[value],
}));

export function SellerFilterControl({ selected }: { selected: SellerFilter }) {
  const navigate = useQueryNavigation();
  const searchParams = useSearchParams();
  return (
    <SegmentedControl
      label="Filter sellers"
      options={OPTIONS}
      selected={selected}
      onChange={(next) =>
        navigate(sellerFilterHref(searchParams.toString(), next))
      }
    />
  );
}
