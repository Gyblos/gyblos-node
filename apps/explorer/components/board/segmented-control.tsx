'use client';

import {
  SegmentedControl as BoardControl,
  SegmentedControlItem,
} from '../../boardui/components/base/segmented-control/segmented-control';
import { cx } from './cx';

export function SegmentedControl<Value extends string | number>({
  label,
  options,
  selected,
  onChange,
  className,
}: {
  label: string;
  options: readonly { value: Value; label: string }[];
  selected: Value;
  onChange: (value: Value) => void;
  className?: string;
}) {
  return (
    <div
      className={cx(
        'max-w-full overflow-x-auto rounded-md [scrollbar-width:none]',
        className,
      )}
    >
      <BoardControl
        aria-label={label}
        selectedKeys={[selected]}
        onSelectionChange={(keys) => {
          const next = options.find((option) => keys.has(option.value));
          if (next && next.value !== selected) onChange(next.value);
        }}
        className="h-8 items-center border border-edge"
      >
        {options.map((option) => (
          <SegmentedControlItem
            key={option.value}
            id={option.value}
            className="h-[26px] px-2.5 py-0 text-sm font-normal"
          >
            {option.label}
          </SegmentedControlItem>
        ))}
      </BoardControl>
    </div>
  );
}
