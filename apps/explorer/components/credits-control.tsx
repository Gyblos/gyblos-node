'use client';

import { useSearchParams } from 'next/navigation';

import { creditsHref } from '../lib/paging';
import { SegmentedControl } from './board/segmented-control';
import { useQueryNavigation } from './query-region';

const CHOICE = { ANY: 'any', CREDITS: 'credits' } as const;
const OPTIONS = [
  { value: CHOICE.ANY, label: 'All models' },
  { value: CHOICE.CREDITS, label: 'Accept credits' },
];

export function CreditsControl({ selected }: { selected: boolean }) {
  const navigate = useQueryNavigation();
  const searchParams = useSearchParams();
  return (
    <SegmentedControl
      label="Gyblos credits"
      options={OPTIONS}
      selected={selected ? CHOICE.CREDITS : CHOICE.ANY}
      onChange={(next) =>
        navigate(creditsHref(searchParams.toString(), next === CHOICE.CREDITS))
      }
    />
  );
}
