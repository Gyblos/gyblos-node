export const MENU_POPOVER_SURFACE = [
  'z-110 max-w-[calc(100vw-32px)] overflow-y-auto',
  'rounded-md border border-border-button-default bg-background-primary-default p-2.5 shadow-dropdown',
  'transition duration-150 ease-out',
  'data-[entering]:opacity-0 data-[entering]:scale-95 data-[entering]:blur-[2px]',
  'data-[exiting]:opacity-0 data-[exiting]:scale-95 data-[exiting]:blur-[2px]',
  'data-[placement=bottom]:origin-top-left rtl:data-[placement=bottom]:origin-top-right data-[placement=top]:origin-bottom-left rtl:data-[placement=top]:origin-bottom-right',
  'data-[placement=left]:origin-right data-[placement=right]:origin-left',
].join(' ');

export const MENU_POPOVER_ORIGIN_END = [
  'data-[placement=bottom]:data-[entering]:origin-top-right rtl:data-[placement=bottom]:data-[entering]:origin-top-left',
  'data-[placement=bottom]:data-[exiting]:origin-top-right rtl:data-[placement=bottom]:data-[exiting]:origin-top-left',
  'data-[placement=top]:data-[entering]:origin-bottom-right rtl:data-[placement=top]:data-[entering]:origin-bottom-left',
  'data-[placement=top]:data-[exiting]:origin-bottom-right rtl:data-[placement=top]:data-[exiting]:origin-bottom-left',
].join(' ');

export const MENU_POPOVER_WIDTH = 'w-[266px]';

export const MENU_POPOVER_COMPACT = 'rounded-md p-1';

export const MENU_ITEM_COMPACT = 'px-2 py-1.5 min-h-8 pointer-fine:min-h-0';

export const MENU_DIVIDER_COMPACT = '-mx-1 my-0';

export const MENU_ITEMS_CONTAINER = 'flex w-full flex-col gap-1 outline-none';

export const MENU_ITEM = [
  'flex w-full cursor-pointer items-center gap-2 rounded-sm p-2 text-start',
  'text-text-primary outline-none transition-colors',
].join(' ');

export const MENU_ITEM_ACTIVE = 'bg-dropdown-item-hover-background';

export const MENU_ITEM_INTERACTIVE =
  'hover:bg-dropdown-item-hover-background focus-visible:bg-dropdown-item-hover-background';
