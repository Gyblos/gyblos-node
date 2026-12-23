import { useLayoutEffect, useRef, type ReactNode } from 'react';

import { MENU_GEOMETRY } from './constants';
import { moveMenuFocus } from './menu-keyboard';
import { modelTitle } from './model-title';

const FLYOUT = { GUTTER: 12, MIN_WIDTH: 200 } as const;

export function SellerChoices({
  name,
  count,
  onDismiss,
  children,
}: {
  name: string;
  count: number;
  onDismiss(): void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useLayoutEffect(() => {
    const flyout = panel.current;
    const menu = flyout?.parentElement?.closest<HTMLElement>(
      '.preview-model-menu',
    );
    if (!flyout || !menu) return;
    return attachFlyout(menu, flyout, () => dismiss.current());
  }, []);
  return (
    <div
      ref={panel}
      role="menu"
      aria-label={'Seller for ' + modelTitle(name)}
      popover="manual"
      className="compact-dropdown preview-seller-flyout"
      onToggle={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'Escape') {
          moveMenuFocus(event);
          event.stopPropagation();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.parentElement
          ?.querySelector<HTMLElement>(
            '[data-model-row="' + CSS.escape(name) + '"]',
          )
          ?.focus();
        onDismiss();
      }}
    >
      <p className="preview-flyout-title">
        <strong>{modelTitle(name)}</strong>
        <small>{count === 1 ? '1 offer' : count + ' offers'}</small>
      </p>
      {children}
    </div>
  );
}

function attachFlyout(
  menu: HTMLElement,
  flyout: HTMLElement,
  dismiss: () => void,
) {
  const reposition = () =>
    menu.dispatchEvent(new Event(MENU_GEOMETRY.REPOSITION));
  const room = () =>
    window.innerWidth -
    menu.getBoundingClientRect().right -
    MENU_GEOMETRY.FLYOUT_GAP -
    FLYOUT.GUTTER;
  const sync = () => {
    const box = menu.getBoundingClientRect();
    const width = menu.dataset.split
      ? box.width
      : Math.min(MENU_GEOMETRY.WIDTH, room());
    flyout.style.width = width + 'px';
    flyout.style.maxHeight = menu.style.maxHeight;
    flyout.style.left = box.right + MENU_GEOMETRY.FLYOUT_GAP + 'px';
    flyout.style.top = menu.style.top;
    flyout.style.bottom = menu.style.bottom;
  };
  const place = () => {
    delete menu.dataset.split;
    reposition();
    if (room() < FLYOUT.MIN_WIDTH) {
      menu.dataset.split = 'true';
      reposition();
    }
    sync();
  };
  const closed = (event: Event) => {
    if (event instanceof ToggleEvent && event.newState === 'closed') dismiss();
  };
  const outside = (event: Event) => {
    const inside =
      event.target instanceof Node &&
      (menu.contains(event.target) || flyout.contains(event.target));
    if (!inside) place();
  };
  menu.dataset.sellers = 'true';
  flyout.showPopover();
  place();
  const observer = new ResizeObserver(sync);
  observer.observe(menu);
  menu.addEventListener('toggle', closed);
  window.addEventListener('resize', place);
  window.addEventListener('scroll', outside, true);
  return () => {
    observer.disconnect();
    menu.removeEventListener('toggle', closed);
    window.removeEventListener('resize', place);
    window.removeEventListener('scroll', outside, true);
    if (flyout.matches(':popover-open')) flyout.hidePopover();
    delete menu.dataset.sellers;
    delete menu.dataset.split;
    reposition();
  };
}
