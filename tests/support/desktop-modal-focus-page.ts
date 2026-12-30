import { Dropdown } from '@gyblos/desktop/dropdown-view';
import { Modal } from '@gyblos/desktop/modal-view';
import { MotionPresence } from '@gyblos/desktop/motion-view';

import { MODAL_FOCUS_PAGE as PAGE } from './desktop-modal-focus-case';

type ReactPorts = {
  createElement(
    type: unknown,
    props: object | null,
    ...children: unknown[]
  ): unknown;
  useState<T>(initial: T): [T, (next: T) => void];
  createRoot(root: HTMLElement): { render(element: unknown): void };
};
const WAIT_MS = 10;
const SETTLE_MS = 50;
const LIMIT_MS = 5_000;
const ROW = 'llama-3.3-70b';
const OPEN_INNER = 'Open the inner window';
const FIELD = 'Password';
const BACKDROP = { clientX: 1, clientY: 1 };

const frames: FrameRequestCallback[] = [];
const closed: string[] = [];
let show: (...titles: string[]) => void = () => {};

function page({ createElement, useState }: ReactPorts) {
  const [titles, setTitles] = useState<string[]>([]);
  show = (...next) => setTitles(next);
  const modal = (title: string, ...children: unknown[]) =>
    titles.includes(title) &&
    createElement(
      Modal,
      {
        key: title,
        title,
        close: () => {
          closed.push(title);
          setTitles(titles.filter((item) => item !== title));
        },
      },
      ...children,
    );
  return createElement(
    'main',
    null,
    createElement('textarea', { 'aria-label': PAGE.COMPOSER }),
    createElement(Dropdown, {
      label: PAGE.MENU,
      trigger: PAGE.MENU,
      children: (close: () => void) =>
        createElement(
          'button',
          {
            role: 'menuitem',
            'aria-label': ROW,
            onClick: () => {
              close();
              show(PAGE.FIRST);
            },
          },
          ROW,
        ),
    }),
    createElement(
      MotionPresence,
      null,
      modal(PAGE.FIRST, ROW) || modal(PAGE.SECOND, ROW),
    ),
    createElement(MotionPresence, null, modal(PAGE.APART, ROW)),
    modal(
      PAGE.OUTER,
      createElement('button', { 'aria-label': OPEN_INNER }, OPEN_INNER),
      modal(PAGE.INNER, createElement('input', { 'aria-label': FIELD })),
    ),
  );
}

function find(label: string) {
  const found = document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  if (!found) throw new Error(`${label} is missing`);
  return found;
}
function focused() {
  const active = document.activeElement;
  return (
    active?.getAttribute('aria-label') ??
    (active instanceof HTMLHeadingElement
      ? active.textContent
      : (active?.tagName ?? ''))
  );
}
const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
async function until(check: () => boolean, what: string) {
  const end = performance.now() + LIMIT_MS;
  while (!check()) {
    if (performance.now() > end) throw new Error(`never: ${what}`);
    await pause(WAIT_MS);
  }
}
const drawFrame = () => {
  for (const callback of frames.splice(0)) callback(performance.now());
};
const dialogs = () =>
  [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].map(
    (dialog) => dialog.querySelector('h2')?.textContent ?? '',
  );
const shown = (...titles: string[]) =>
  until(
    () => dialogs().join() === titles.join(),
    `only these windows: ${titles.join() || 'none'}`,
  );
async function openMenu() {
  const button = document.querySelector<HTMLElement>('.ui-menu-trigger');
  if (!button) throw new Error('The menu button is missing');
  button.click();
  await until(() => focused() === ROW, 'the menu takes the focus');
}
async function closedByEscape() {
  await openMenu();
  find(ROW).dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
  return focused();
}
async function openFirst() {
  await openMenu();
  find(ROW).click();
  await shown(PAGE.FIRST);
  drawFrame();
}
async function closeLast(act: () => void) {
  show();
  await shown();
  await pause(SETTLE_MS);
  const waiting = focused();
  act();
  drawFrame();
  return { waiting, after: focused() };
}
const write = () => find(PAGE.COMPOSER).focus();
async function afterOneWindow(act: () => void) {
  await openFirst();
  return closeLast(act);
}
async function afterTwoWindows(title: string, act: () => void) {
  await openFirst();
  show(title);
  await shown(title);
  drawFrame();
  const second = focused();
  return { second, after: (await closeLast(act)).after };
}

function dialog(title: string) {
  const found = [
    ...document.querySelectorAll<HTMLDialogElement>('dialog'),
  ].find((item) => item.querySelector('h2')?.textContent === title);
  if (!found) throw new Error(`${title} is missing`);
  return found;
}
function pointer(target: Element, type: string, at: object) {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      pointerId: 1,
      isPrimary: true,
      button: 0,
      ...at,
    }),
  );
}
const inside = (target: Element) => {
  const { left, top } = target.getBoundingClientRect();
  return { clientX: left + 1, clientY: top + 1 };
};
async function closes(titles: string[], act: () => void) {
  for (const [index] of titles.entries()) {
    show(...titles.slice(0, index + 1));
    await shown(...titles.slice(0, index + 1));
  }
  closed.length = 0;
  act();
  const result = [...closed];
  show();
  await shown();
  drawFrame();
  return result;
}
function escape(title: string) {
  const event = new Event('cancel', { cancelable: true });
  dialog(title).dispatchEvent(event);
  if (!event.defaultPrevented) closed.push('by the browser');
}
function pressBackdrop(title: string) {
  pointer(dialog(title), 'pointerdown', BACKDROP);
  pointer(dialog(title), 'pointerup', BACKDROP);
}
function dragOut() {
  pointer(find(FIELD), 'pointerdown', inside(find(FIELD)));
  pointer(dialog(PAGE.INNER), 'pointerup', BACKDROP);
}

async function measure() {
  await until(
    () => document.querySelector('.ui-menu-trigger') !== null,
    'the page is drawn',
  );
  const nested = [PAGE.OUTER, PAGE.INNER];
  return {
    closedByEscape: await closedByEscape(),
    leftAlone: await afterOneWindow(() => {}),
    writing: await afterOneWindow(write),
    inARow: await afterTwoWindows(PAGE.SECOND, () => {}),
    inARowWriting: await afterTwoWindows(PAGE.SECOND, write),
    overlapping: await afterTwoWindows(PAGE.APART, () => {}),
    innerEscape: await closes(nested, () => escape(PAGE.INNER)),
    innerBackdrop: await closes(nested, () => pressBackdrop(PAGE.INNER)),
    innerDragOut: await closes(nested, dragOut),
    outerEscape: await closes([PAGE.OUTER], () => escape(PAGE.OUTER)),
    outerBackdrop: await closes([PAGE.OUTER], () => pressBackdrop(PAGE.OUTER)),
  };
}

export async function startModalFocusPage(react: ReactPorts) {
  window.requestAnimationFrame = (callback) => frames.push(callback);
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  react.createRoot(root).render(react.createElement(() => page(react), null));
  const output = document.createElement('script');
  output.type = 'application/json';
  output.id = PAGE.RESULT_ID;
  output.textContent = JSON.stringify(
    await measure().catch((error: unknown) => ({ failed: String(error) })),
  );
  document.body.append(output);
  document.documentElement.dataset.probePassed = 'done';
}
