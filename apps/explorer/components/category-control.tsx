'use client';

import { useSearchParams } from 'next/navigation';

import {
  isModelCategory,
  type ModelCategory,
} from '@gyblos/protocol/model-categories';

import { CATEGORY_FILTER } from '../lib/constants';
import { categoryHref } from '../lib/paging';
import { SegmentedControl } from './board/segmented-control';
import { useQueryNavigation } from './query-region';

type Choice = ModelCategory | typeof CATEGORY_FILTER.all;

const label = (category: ModelCategory) =>
  category.charAt(0).toUpperCase() + category.slice(1).replaceAll('-', ' ');

export function CategoryControl({
  categories,
  selected,
}: {
  categories: readonly ModelCategory[];
  selected: ModelCategory | null;
}) {
  const navigate = useQueryNavigation();
  const searchParams = useSearchParams();
  if (!categories.length) return null;
  const options: { value: Choice; label: string }[] = [
    { value: CATEGORY_FILTER.all, label: 'All' },
    ...categories.map((category) => ({
      value: category,
      label: label(category),
    })),
  ];

  return (
    <div className="mb-2.5 max-w-full overflow-x-auto p-0.5">
      <SegmentedControl
        label="Model category"
        options={options}
        selected={selected ?? CATEGORY_FILTER.all}
        onChange={(next) =>
          navigate(
            categoryHref(
              searchParams.toString(),
              isModelCategory(next) ? next : null,
            ),
          )
        }
      />
    </div>
  );
}
