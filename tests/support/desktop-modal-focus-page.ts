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
const LIMIT_MS = 5_000;
const ROW = 'llama-3.3-70b';

const frames: FrameRequestCallback[] = [];
let closeModal = () => {};

function page({ createElement, useState }: ReactPorts) {
  const [chosen, setChosen] = useState(false);
  closeModal = () => setChosen(false);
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
              setChosen(true);
            },
          },
          ROW,
        ),
    }),
    createElement(
      MotionPresence,
      null,
      chosen &&
        createElement(Modal, { title: 'Paid model', close: closeModal }, ROW),
    ),
  );
}

function find(label: string) {
  const found = document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  if (!found) throw new Error(`${label} is missing`);
  return found;
}
const focused = () =>
  document.activeElement?.getAttribute('aria-label') ??
  document.activeElement?.tagName ??
  '';
async function until(check: () => boolean, what: string) {
  const end = performance.now() + LIMIT_MS;
  while (!check()) {
    if (performance.now() > end) throw new Error(`never: ${what}`);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, WAIT_MS);
    });
  }
}
const drawFrame = () => {
  for (const callback of frames.splice(0)) callback(performance.now());
};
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
async function afterTheModal(act: () => void) {
  await openMenu();
  find(ROW).click();
  const open = () => document.querySelector('dialog[open]') !== null;
  await until(open, 'the window opens');
  drawFrame();
  closeModal();
  await until(() => !open(), 'the window goes away');
  await until(() => frames.length > 0, 'the window asks for a frame');
  const waiting = focused();
  act();
  drawFrame();
  return { waiting, after: focused() };
}

export async function startModalFocusPage(react: ReactPorts) {
  window.requestAnimationFrame = (callback) => frames.push(callback);
  const root = document.createElement('div');
  document.body.append(root);
  react.createRoot(root).render(react.createElement(() => page(react), null));
  await until(
    () => document.querySelector('.ui-menu-trigger') !== null,
    'the page is drawn',
  );
  const escape = await closedByEscape();
  const alone = await afterTheModal(() => {});
  const writing = await afterTheModal(() => find(PAGE.COMPOSER).focus());
  const output = document.createElement('script');
  output.type = 'application/json';
  output.id = PAGE.RESULT_ID;
  output.textContent = JSON.stringify({
    [PAGE.CLOSED_BY_ESCAPE]: escape,
    [PAGE.WHILE_WAITING]: alone.waiting,
    [PAGE.LEFT_ALONE]: alone.after,
    [PAGE.WRITING]: writing.after,
  });
  document.body.append(output);
  document.documentElement.dataset.probePassed = 'done';
}
