import type { Icon } from '@phosphor-icons/react';
import type { KeyboardEvent } from 'react';

export type SegmentedOption<T extends string> = {
  value: T;
  label: string;
  icon?: Icon;
};
function Segment<T extends string>({
  option,
  active,
  iconOnly,
  onSelect,
}: {
  option: SegmentedOption<T>;
  active: boolean;
  iconOnly: boolean;
  onSelect(): void;
}) {
  const Icon = option.icon;
  return (
    <button
      type="button"
      role="radio"
      data-value={option.value}
      aria-checked={active}
      tabIndex={active ? 0 : -1}
      aria-label={option.label}
      title={iconOnly ? option.label : undefined}
      onClick={onSelect}
    >
      {Icon ? <Icon size={14} aria-hidden="true" /> : null}
      {iconOnly ? null : (
        <span className="pk-segmented-label">{option.label}</span>
      )}
    </button>
  );
}
export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
  iconOnly = false,
}: {
  label: string;
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange(value: T): void;
  className?: string;
  iconOnly?: boolean;
}) {
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0;
    if (!step) return;
    event.preventDefault();
    const index = options.findIndex((option) => option.value === value);
    const next = options[(index + step + options.length) % options.length];
    if (!next) return;
    onChange(next.value);
    event.currentTarget
      .querySelector<HTMLButtonElement>('[data-value="' + next.value + '"]')
      ?.focus();
  };
  return (
    <div
      className={'pk-segmented-control' + (className ? ' ' + className : '')}
      role="radiogroup"
      aria-label={label}
      onKeyDown={move}
    >
      {options.map((option) => (
        <Segment
          key={option.value}
          option={option}
          active={option.value === value}
          iconOnly={iconOnly}
          onSelect={() => onChange(option.value)}
        />
      ))}
    </div>
  );
}
