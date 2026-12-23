'use client';

import {
  SegmentedControl as BoardControl,
  SegmentedControlItem,
} from '../../boardui/components/base/segmented-control/segmented-control';
import { cx } from './cx';
import { Icon, type Drawing } from './icon';

export function SegmentedControl<Value extends string | number>({
  label,
  options,
  selected,
  onChange,
  className,
}: {
  label: string;
  options: readonly { value: Value; label: string; icon?: Drawing }[];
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
        className="h-8 items-center border border-edge p-px"
      >
        {options.map((option) => (
          <SegmentedControlItem
            key={option.value}
            id={option.value}
            className="h-7 gap-1.5 px-2.5 py-0 text-sm font-normal"
          >
            {option.icon ? (
              <Icon
                icon={option.icon}
                className="size-[15px] shrink-0 max-md:hidden"
              />
            ) : null}
            {option.label}
          </SegmentedControlItem>
        ))}
      </BoardControl>
    </div>
  );
}
