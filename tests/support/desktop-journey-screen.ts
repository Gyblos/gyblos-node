import { setTimeout as delay } from 'node:timers/promises';

import { modelTitle } from '@gyblos/desktop/model-title';

import type { JourneyApp } from './desktop-journey-app';
import {
  JOURNEY_COMMANDS,
  JOURNEY_FIGURES,
  JOURNEY_TIMES,
  type JourneyFunding,
} from './desktop-journey-constants';

const CLICKABLE =
  'button,a,input,textarea,[role=button],[role=tab],[role=menuitemradio]';
const MODEL_BUTTON = "button[aria-label^='Choose composer model']";
const MODEL_MENU =
  ".preview-model-menu[aria-label^='Choose composer model']:popover-open";
const PAID = "section[aria-label='Paid models']";
const ANSWER = ".chat-root:not([hidden]) article[aria-label='Assistant']";
const COMPOSER = '.chat-root:not([hidden]) textarea';
const ATOMIC_DIGITS = 6;

const position = (selector: string, label: string, exact: boolean) => `(() => {
  const names = (node) => [node.getAttribute('aria-label'), node.innerText, node.placeholder]
    .map((name) => (name || '').trim());
  const found = [...document.querySelectorAll(${JSON.stringify(selector)})]
    .filter((node) => node.getClientRects().length && !node.disabled)
    .find((node) => names(node).some((name) => ${
      exact ? 'name === ' : 'name.includes('
    }${JSON.stringify(label)}${exact ? '' : ')'}));
  if (!found) return null;
  found.scrollIntoView({ block: 'nearest' });
  const box = found.getBoundingClientRect();
  return JSON.stringify([Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)]);
})()`;

function atomic(value: string | undefined) {
  const match = /^(\d+)(?:\.(\d+))?/.exec(value ?? '');
  if (!match) return null;
  const fraction = (match[2] ?? '').padEnd(ATOMIC_DIGITS, '0');
  return BigInt(match[1]! + fraction);
}

export function parseJourneyFunding(text: string): JourneyFunding {
  const line = (label: string) =>
    new RegExp(`${label}\\n([^\\n]+)`).exec(text)?.[1];
  const held = line(JOURNEY_FIGURES.held);
  const opening = /\+ ([\d.]+) opening/.exec(held ?? '')?.[1];
  const status = /\n([\d.]+ USDC)\nGyblos /.exec(text)?.[1];
  return {
    total: atomic(line(JOURNEY_FIGURES.total)),
    available: atomic(line(JOURNEY_FIGURES.available)),
    held: atomic(held),
    opening: opening === undefined ? 0n : (atomic(opening) ?? 0n),
    status: status ?? null,
    shown: [
      line(JOURNEY_FIGURES.total),
      line(JOURNEY_FIGURES.available),
      held,
      status,
    ]
      .map((value) => value ?? 'absent')
      .join(' | '),
  };
}

export function journeyScreen(app: JourneyApp) {
  const read = async (code: string) => String(await app.evaluate(code));
  const text = () => read('document.body.innerText');
  const dialog = () =>
    read("document.querySelector('dialog[open]')?.innerText ?? ''");
  const exists = async (selector: string) =>
    (await read(
      `document.querySelector(${JSON.stringify(selector)}) ? '1' : ''`,
    )) === '1';
  async function until(check: () => Promise<boolean>, ms: number) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await check()) return true;
      await delay(JOURNEY_TIMES.pollMs);
    }
    return false;
  }
  async function point(selector: string, label: string, exact: boolean) {
    const found: unknown = await app.evaluate(position(selector, label, exact));
    if (typeof found !== 'string') return false;
    const [x, y] = found.slice(1, -1).split(',').map(Number);
    await app.send({ kind: JOURNEY_COMMANDS.CLICK, x: x!, y: y! });
    await delay(JOURNEY_TIMES.clickMs);
    return true;
  }
  async function click(
    label: string,
    options: { selector?: string; exact?: boolean; ms?: number } = {},
  ) {
    const { selector = CLICKABLE, exact = true } = options;
    const clicked = await until(
      () => point(selector, label, exact),
      options.ms ?? JOURNEY_TIMES.findMs,
    );
    if (!clicked)
      throw new Error(`Could not click ${label || 'the selected control'}.`);
  }
  async function clickUntil(
    selector: string,
    shown: string,
    press: () => Promise<void>,
  ) {
    const met = () => exists(shown);
    const reached = await until(async () => {
      await press();
      return until(met, JOURNEY_TIMES.ignoredMs);
    }, JOURNEY_TIMES.findMs);
    if (!reached) throw new Error(`${selector} did not open.`);
  }
  const type = (value: string) =>
    app.send({ kind: JOURNEY_COMMANDS.TYPE, text: value });
  const press = (key: string) => app.send({ kind: JOURNEY_COMMANDS.KEY, key });
  async function menu() {
    if (await exists(MODEL_MENU)) return;
    await clickUntil('The model list', MODEL_MENU, () =>
      click('Choose composer model', {
        selector: MODEL_BUTTON,
        exact: false,
      }),
    );
  }
  async function paidLimits(perAnswer: string, input: string, output: string) {
    process.stdout.write('# Billing · Use paid models\n');
    const toggle = PAID + ' [role=switch]';
    await clickUntil(
      'Paid model limits',
      toggle + '[aria-checked=true]',
      async () => {
        await app.evaluate(
          `document.querySelector("${toggle}")?.scrollIntoView({ block: 'center', behavior: 'instant' })`,
        );
        await click('Use paid models', {
          selector: toggle + '[aria-checked=false]',
        });
      },
    );
    const fields = [
      ['paid-per-answer', perAnswer],
      ['paid-input', input],
      ['paid-output', output],
    ] as const;
    for (const [id, value] of fields) {
      process.stdout.write(`# Billing · ${id}\n`);
      const field = `document.getElementById('${id}')`;
      const typed = await until(async () => {
        const focused = await app.evaluate(`(() => {
          const field = ${field};
          if (!field?.getClientRects().length || field.disabled) return false;
          field.focus();
          field.select();
          return field === document.activeElement;
        })()`);
        if (focused !== true) return false;
        await type(value);
        return (await read(`${field}?.value`)) === value;
      }, JOURNEY_TIMES.findMs);
      if (!typed) throw new Error(`The buyer did not take the ${id} limit.`);
    }
    process.stdout.write('# Billing · Save\n');
    await click('Save', { selector: PAID + ' button' });
    process.stdout.write('# Billing · Check saved limits\n');
    return until(async () => {
      const on = await read(
        `document.querySelector("${PAID} .pk-tag")?.textContent`,
      );
      if (
        on !== 'On' ||
        !(await exists(PAID + ' [role=switch][aria-checked=true]:enabled'))
      )
        return false;
      for (const [id, value] of fields)
        if ((await read(`document.getElementById('${id}')?.value`)) !== value)
          return false;
      return true;
    }, JOURNEY_TIMES.sentMs);
  }
  return {
    text,
    dialog,
    until,
    exists,
    click,
    clickUntil,
    type,
    press,
    commandKey: (key: string) =>
      app.send({ kind: JOURNEY_COMMANDS.KEY, key, command: true }),
    holdEnter: () =>
      app.send({ kind: JOURNEY_COMMANDS.HOLD_ENTER, ms: JOURNEY_TIMES.heldMs }),
    can: async (selector: string, label: string) =>
      typeof (await app.evaluate(position(selector, label, false))) ===
      'string',
    funding: async () => parseJourneyFunding(await text()),
    has: async (label: string) => (await text()).includes(label),
    focused: () =>
      read(
        "document.activeElement?.getAttribute('aria-label') || document.activeElement?.tagName",
      ),
    focusModelButton: () =>
      app.evaluate(`document.querySelector("${MODEL_BUTTON}")?.focus()`),
    draft: () => read(`document.querySelector('${COMPOSER}')?.value ?? ''`),
    note: () =>
      read("document.querySelector('.composer-note')?.innerText ?? ''"),
    model: () =>
      read(`document.querySelector("${MODEL_BUTTON}")?.innerText ?? ''`),
    async rowAction(model: string) {
      let label = '';
      await until(async () => {
        label = await read(
          `[...document.querySelectorAll('tr')].find((row) => row.innerText.includes(${JSON.stringify(model)}))?.querySelector("button[aria-label^='Close channel with']")?.getAttribute('aria-label') ?? ''`,
        );
        return label !== '';
      }, JOURNEY_TIMES.findMs);
      return label;
    },
    rows: () =>
      read(
        "[...document.querySelectorAll('[data-model-row]')].map((row) => row.dataset.modelRow).join(', ')",
      ),
    async open(view: 'Chat' | 'Billing') {
      if ((await dialog()) !== '') await press('Escape');
      await clickUntil(view, view === 'Chat' ? COMPOSER : '[role=tab]', () =>
        click(view),
      );
    },
    channels: () =>
      clickUntil(
        'Channels',
        "[role=tab][aria-selected=true][id*='channels' i]",
        () => click('Channels'),
      ),
    menu,
    paidLimits,
    answer: () => read(`document.querySelector("${ANSWER}")?.innerText ?? ''`),
    async answerCost() {
      const amount = await read(
        `document.querySelector("${ANSWER} [title='Response cost']")?.innerText ?? ''`,
      );
      return /^\d+(?:\.\d{1,6})? USDC$/.test(amount) ? atomic(amount) : null;
    },
    chooseRow: async (model: string) => {
      await menu();
      const selector = `${MODEL_MENU} [data-model-row=${JSON.stringify(model)}]`;
      const sellers = await exists(selector + '[aria-haspopup=menu]');
      process.stdout.write('# Chat · Select model row\n');
      await click(modelTitle(model), { selector, exact: false });
      if (sellers) {
        process.stdout.write('# Chat · Cheapest seller\n');
        await click('Cheapest', {
          selector: '.preview-seller-flyout:popover-open [data-strategy]',
          exact: false,
        });
      }
    },
    focusComposer: () =>
      point(COMPOSER, 'Your message', true).then(() =>
        app.evaluate(`document.querySelector('${COMPOSER}')?.select()`),
      ),
    async password(index: number, value: string) {
      const field = `document.querySelectorAll('input[type=password]')[${index}]`;
      const typed = await until(async () => {
        await app.evaluate(`${field}?.focus(); ${field}?.select()`);
        if ((await read(`${field} === document.activeElement`)) !== 'true')
          return false;
        await type(value);
        return (
          (await read(`${field}?.value.length ?? 0`)) === String(value.length)
        );
      }, JOURNEY_TIMES.findMs);
      if (!typed)
        throw new Error(`Password field ${index} did not take the text.`);
    },
    capture: (path: string) =>
      app.send({ kind: JOURNEY_COMMANDS.CAPTURE, path }),
  };
}
export type JourneyScreen = ReturnType<typeof journeyScreen>;
