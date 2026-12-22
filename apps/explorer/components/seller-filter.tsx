'use client';

import { useSearchParams } from 'next/navigation';

import { IDENTITY } from '../lib/constants';
import { sellerFilterHref, type SellerFilter } from '../lib/paging';
import { SegmentedControl } from './board/segmented-control';
import { useQueryNavigation } from './query-region';

const LABELS: Record<SellerFilter, string> = {
  all: 'All',
  verified: 'Verified',
  free: 'Free',
};
const OPTIONS = IDENTITY.filters.map((value) => ({
  value,
  label: LABELS[value],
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
