import type { ChannelSettings } from '@gyblos/desktop/channel-settings';
import { WhenExhaustedSettings } from '@gyblos/desktop/when-exhausted-settings';
import {
  emptyX402,
  parseX402Result,
  X402_ACTION,
  type X402Result,
} from '@gyblos/desktop/x402-model';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';

import { CONTINUE_LIMIT_PAGE } from './desktop-continue-limit-case';
import { CONTINUE, singleChannel } from './desktop-when-exhausted';

type ReactPorts = {
  createElement(type: unknown, props: object | null): unknown;
  useState<T>(initial: T): [T, (next: T) => void];
  createRoot(root: HTMLElement): { render(element: unknown): void };
};
const SETTLE_MS = 50;
const settle = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, SETTLE_MS);
  });

const saves: string[] = [];
let failing = false;
function page({ createElement, useState }: ReactPorts) {
  const [channels, setChannels] = useState<ChannelSettings>(CONTINUE);
  const state = (next: ChannelSettings): X402Result => ({
    summary: emptyX402(),
    policy: singleChannel(),
    channels: next,
  });
  return createElement(WhenExhaustedSettings, {
    buyer: {
      state: state(channels),
      busy: false,
      settled: true,
      run: (input: unknown) => {
        if (
          !input ||
          typeof input !== 'object' ||
          !('action' in input) ||
          input.action !== X402_ACTION.CONFIGURE_WHEN_EXHAUSTED ||
          !('setting' in input) ||
          !input.setting ||
          typeof input.setting !== 'object'
        )
          return Promise.reject(new Error('unexpected action'));
        if (!('budgetAtomic' in input.setting)) {
          const next: ChannelSettings = {
            whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK,
            continueBudgetAtomic: null,
            savedContinueBudgetAtomic:
              channels.continueBudgetAtomic ?? undefined,
            maxChannels: channels.maxChannels,
          };
          setChannels(next);
          return Promise.resolve(parseX402Result(state(next)));
        }
        const continueBudgetAtomic = String(input.setting.budgetAtomic);
        saves.push(continueBudgetAtomic);
        if (failing)
          return Promise.resolve({
            ...state(channels),
            error: CONTINUE_LIMIT_PAGE.FAILURE,
          });
        const next: ChannelSettings = {
          whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
          continueBudgetAtomic,
          maxChannels: channels.maxChannels,
        };
        setChannels(next);
        return Promise.resolve(parseX402Result(state(next)));
      },
      stop: () => Promise.resolve(),
      flush: () => {},
      refresh: () => Promise.resolve(true),
    },
  });
}

function field() {
  const input = document.querySelector<HTMLInputElement>('#continue-limit');
  if (!input) throw new Error('The continue limit field is missing');
  return input;
}
function type(value: string) {
  const input = field();
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
async function choose(title: string) {
  const card = [...document.querySelectorAll('label')].find((label) =>
    label.textContent.includes(title),
  );
  if (!card) throw new Error('The choice is missing');
  card.click();
  await settle();
}
async function askAndContinue() {
  saves.length = 0;
  await choose('Ask me');
  const hidden = document.querySelector('#continue-limit') === null;
  await choose('Continue with the same seller');
  return { hidden, saves: [...saves], value: field().value };
}
const leave = () =>
  field().dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
const enter = () =>
  field().dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
  );
async function step(value: string | undefined, commit: () => void) {
  saves.length = 0;
  if (value !== undefined) type(value);
  await settle();
  const typing = [...saves];
  commit();
  await settle();
  return {
    typing,
    saves: [...saves],
    value: field().value,
    placeholder: field().placeholder,
    error: document.querySelector('#continue-limit-error')?.textContent ?? '',
  };
}

export async function startContinueLimitPage(react: ReactPorts) {
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  react.createRoot(root).render(react.createElement(() => page(react), null));
  await settle();
  const result = {
    clearedAndLeft: await step('', leave),
    leftAgain: await step(undefined, leave),
    limitedAgain: await step('12', enter),
    clearedAndEntered: await step('', enter),
    tooLow: await step('0.5', leave),
    restored: await step('5', leave),
    askedAndBack: await askAndContinue(),
    refused: await (() => {
      failing = true;
      return step('', leave);
    })(),
  };
  const output = document.createElement('script');
  output.type = 'application/json';
  output.id = CONTINUE_LIMIT_PAGE.RESULT_ID;
  output.textContent = JSON.stringify(result);
  document.body.append(output);
  document.documentElement.dataset.probePassed = 'done';
}
