'use client';

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import {
  ToggleButton as AriaToggleButton,
  ToggleButtonGroup as AriaToggleButtonGroup,
  type ToggleButtonGroupProps as AriaToggleButtonGroupProps,
  type ToggleButtonProps as AriaToggleButtonProps,
} from 'react-aria-components';

import { cx } from '../../../utils/cx';
import { useDirection } from '../../foundations/direction/direction';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const SOLID_TRACK = 'bg-segmented-control-background p-0 pointer-fine:p-1';

export type SegmentedControlVariant = 'solid' | 'plain';

export interface SegmentedControlProps extends Omit<
  AriaToggleButtonGroupProps,
  'selectionMode' | 'disallowEmptySelection'
> {
  children?: ReactNode;
  variant?: SegmentedControlVariant;
  ref?: Ref<HTMLDivElement>;
}

type Thumb = { left: number; top: number; width: number; height: number };

function ThumbPill({ thumb }: { thumb: Thumb | null }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 overflow-hidden rounded-md"
    >
      {thumb && (
        <span
          className="absolute left-0 top-0 rounded-sm bg-segmented-control-selected-background shadow-2xs transition-[transform,width,height] duration-200 ease motion-reduce:transition-none"
          style={{
            transform: `translate(${thumb.left}px, ${thumb.top}px)`,
            width: thumb.width,
            height: thumb.height,
          }}
        />
      )}
    </span>
  );
}

export function SegmentedControl({
  className,
  children,
  variant = 'solid',
  ref,
  ...props
}: SegmentedControlProps) {
  const direction = useDirection();
  const innerRef = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<Thumb | null>(null);

  useIsomorphicLayoutEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    const measure = () => {
      const selected = el.querySelector<HTMLElement>('[data-selected]');
      if (selected) {
        setThumb({
          left: selected.offsetLeft,
          top: selected.offsetTop,
          width: selected.offsetWidth,
          height: selected.offsetHeight,
        });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    const observeItems = () =>
      el.querySelectorAll('button').forEach((item) => ro.observe(item));
    observeItems();
    const mo = new MutationObserver(() => {
      observeItems();
      measure();
    });
    mo.observe(el, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true,
      attributeFilter: ['data-selected'],
    });
    return () => {
      mo.disconnect();
      ro.disconnect();
    };
  }, [direction]);

  const setRefs = (node: HTMLDivElement | null) => {
    innerRef.current = node;
    if (typeof ref === 'function') ref(node);
    else if (ref) ref.current = node;
  };

  return (
    <AriaToggleButtonGroup
      ref={setRefs}
      selectionMode="single"
      disallowEmptySelection
      {...props}
      className={(state) =>
        cx(
          'relative inline-flex items-start gap-0.5 rounded-md',
          variant === 'solid' && SOLID_TRACK,
          typeof className === 'function' ? className(state) : className,
        )
      }
    >
      {variant === 'solid' && <ThumbPill thumb={thumb} />}
      {children}
    </AriaToggleButtonGroup>
  );
}

export interface SegmentedControlItemProps extends Omit<
  AriaToggleButtonProps,
  'children'
> {
  children?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

export function SegmentedControlItem({
  className,
  children,
  ref,
  ...props
}: SegmentedControlItemProps) {
  return (
    <AriaToggleButton
      ref={ref}
      {...props}
      className={(state) =>
        cx(
          'relative z-10 inline-flex cursor-pointer items-center justify-center rounded-sm px-2.5 py-1 text-center whitespace-nowrap',
          'transition-colors duration-200 ease motion-reduce:transition-none',
          'outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring',
          state.isSelected
            ? 'text-body-medium text-text-primary'
            : 'text-body-regular text-text-secondary hover:text-text-primary',
          state.isDisabled && 'cursor-not-allowed opacity-50',
          typeof className === 'function' ? className(state) : className,
        )
      }
    >
      {children}
    </AriaToggleButton>
  );
}
