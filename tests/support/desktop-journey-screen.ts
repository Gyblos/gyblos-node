import { setTimeout as delay } from 'node:timers/promises';

import { modelTitle } from '@gyblos/desktop/model-title';

import type { JourneyApp } from './desktop-journey-app';
import {
  JOURNEY_COMMANDS,
  JOURNEY_FIGURES,
  JOURNEY_STRATEGIES,
  JOURNEY_TIMES,
  type JourneyFunding,
  type JourneyStrategy,
} from './desktop-journey-constants';

const CLICKABLE =
  'button,a,input,textarea,[role=button],[role=tab],[role=menuitemradio]';
const MODEL_BUTTON = "button[aria-label^='Choose composer model']";
const MODEL_MENU =
  ".preview-model-menu[aria-label^='Choose composer model']:popover-open";
const PAID = "section[aria-label='Paid models']";
const ANSWER = ".chat-root:not([hidden]) article[aria-label='Assistant']";
const MODEL_LABEL = 'Choose composer model: ';
const COMPOSER = '.chat-root:not([hidden]) textarea';
const ATOMIC_DIGITS = 6;
const BAR = '.chat-root:not([hidden]) .pk-composer-tab';

const position = (
  selector: string,
  label: string,
  exact: boolean,
  expected?: string,
) => `(() => {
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
  const y = Math.round(box.y + box.height / 2);
  let x = Math.round(box.x + box.width / 2);
  if (!found.contains(document.elementFromPoint(x, y))) {
    if (!found.hasAttribute('data-model-row')) return null;
    x = Math.round(box.x + box.width / 4);
    if (!found.contains(document.elementFromPoint(x, y))) return null;
  }
  const at = JSON.stringify([x, y]);
  if (at === ${JSON.stringify(expected ?? null)}) {
    window.journeyClickReceived = false;
    document.addEventListener('click', (event) => {
      window.journeyClickReceived = event.isTrusted && event.composedPath().includes(found);
    }, { capture: true, once: true });
  }
  return at;
})()`;

const WATCH_CLICKS = `(() => {
  if (!window.journeyClicks)
    document.addEventListener('click', ({ target }) => {
      const item = target.closest('[data-model-row],[data-strategy],button');
      const menu = item?.closest('[role=menu]')?.getAttribute('aria-label');
      const name = item?.dataset.modelRow ?? item?.innerText ?? target.tagName;
      window.journeyClicks.push([menu, name.split('\\n')[0]].filter(Boolean).join(': '));
    }, true);
  window.journeyClicks = [];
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
  const opening = /(?:^|\+ )([\d.]+) opening/.exec(held ?? '')?.[1];
  const alone = /^[\d.]+ opening/.test(held ?? '');
  const status = /\n([\d.]+ USDC)\nGyblos /.exec(text)?.[1];
  return {
    total: atomic(line(JOURNEY_FIGURES.total)),
    available: atomic(line(JOURNEY_FIGURES.available)),
    held: alone ? 0n : atomic(held),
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

export function isBlankBar(bar: string) {
  const { total, available, held } = parseJourneyFunding(bar);
  return bar !== '' && [total, available, held].includes(null);
}

const CHANNEL_ACTIONS = `[...document.querySelectorAll('tr')].map((row) => [
  row.querySelector('.channel-model-cell')?.getAttribute('title'),
  row.querySelector("button[aria-label^='Close channel with']:enabled")?.getAttribute('aria-label'),
])`;

function closeAction(rows: unknown, model: string) {
  if (!Array.isArray(rows)) return '';
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const [names, label] = row;
    if (
      typeof names === 'string' &&
      names.split(', ').includes(model) &&
      typeof label === 'string' &&
      label.startsWith('Close channel with ')
    )
      return label;
  }
  return '';
}

export function journeyScreen(app: Pick<JourneyApp, 'evaluate' | 'send'>) {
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
  async function point(
    selector: string,
    label: string,
    exact: boolean,
    verify = false,
  ) {
    const found: unknown = await app.evaluate(position(selector, label, exact));
    if (typeof found !== 'string') return false;
    const [x, y] = found.slice(1, -1).split(',').map(Number);
    if (verify) {
      await app.send({ kind: JOURNEY_COMMANDS.MOVE, x: x!, y: y! });
      const current = await app.evaluate(
        position(selector, label, exact, found),
      );
      if (current !== found) return false;
    }
    await app.send({ kind: JOURNEY_COMMANDS.CLICK, x: x!, y: y! });
    await delay(JOURNEY_TIMES.clickMs);
    if (verify && (await app.evaluate('window.journeyClickReceived')) !== true)
      throw new Error(`"${label}" did not receive the click.`);
    return true;
  }
  async function click(
    label: string,
    options: {
      selector?: string;
      exact?: boolean;
      ms?: number;
      verify?: boolean;
    } = {},
  ) {
    const { selector = CLICKABLE, exact = true, verify = false } = options;
    const clicked = await until(
      () => point(selector, label, exact, verify),
      options.ms ?? JOURNEY_TIMES.findMs,
    );
    if (!clicked)
      throw new Error(
        `No "${label}" on screen:\n${(await text()).slice(-600)}`,
      );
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
  const can = async (selector: string, label: string) =>
    typeof (await app.evaluate(position(selector, label, false))) === 'string';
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
  async function paidEnabled() {
    const on = await read(
      `document.querySelector("${PAID} .pk-tag")?.textContent`,
    );
    return (
      on === 'On' && exists(PAID + ' [role=switch][aria-checked=true]:enabled')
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
      if (!(await paidEnabled())) return false;
      for (const [id, value] of fields)
        if ((await read(`document.getElementById('${id}')?.value`)) !== value)
          return false;
      return true;
    }, JOURNEY_TIMES.sentMs);
  }
  return {
    text,
    conversation: () =>
      read(
        "document.querySelector('.chat-root:not([hidden])')?.innerText ?? ''",
      ),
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
    can,
    funding: async () => parseJourneyFunding(await text()),
    blankBar: async () =>
      isBlankBar(
        await read(`document.querySelector('${BAR}')?.innerText ?? ''`),
      ),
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
    composerModel: async () =>
      (
        await read(
          `document.querySelector("${MODEL_BUTTON}")?.getAttribute('aria-label') ?? ''`,
        )
      ).replace(MODEL_LABEL, ''),
    watchClicks: () => app.evaluate(WATCH_CLICKS),
    clicks: () => read("(window.journeyClicks ?? []).join(', ')"),
    async rowAction(model: string) {
      let label = '';
      await until(async () => {
        label = closeAction(await app.evaluate(CHANNEL_ACTIONS), model);
        return label !== '';
      }, JOURNEY_TIMES.findMs);
      if (!label) throw new Error('The requested channel has no close action.');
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
    paidEnabled,
    answer: () => read(`document.querySelector("${ANSWER}")?.innerText ?? ''`),
    async answerCost() {
      const amount = await read(
        `document.querySelector("${ANSWER} [title='Response cost']")?.innerText ?? ''`,
      );
      return /^\d+(?:\.\d{1,6})? USDC$/.test(amount) ? atomic(amount) : null;
    },
    chooseRow: async (model: string, strategy: JourneyStrategy) => {
      const row = `${MODEL_MENU} [data-model-row=${JSON.stringify(model)}]`;
      const chosen = await until(async () => {
        await menu();
        const sellers = await exists(row + '[aria-haspopup=menu]');
        if (!sellers && strategy === JOURNEY_STRATEGIES.AUTO) return false;
        if (!(await point(row, modelTitle(model), false))) return false;
        if (sellers) {
          const press = () =>
            point(
              '.preview-seller-flyout:popover-open [data-strategy]',
              strategy,
              false,
            );
          if (!(await until(press, JOURNEY_TIMES.ignoredMs))) return false;
        }
        return until(
          async () => !(await exists(MODEL_MENU)),
          JOURNEY_TIMES.ignoredMs,
        );
      }, JOURNEY_TIMES.findMs);
      if (!chosen)
        throw new Error(`${strategy} for ${model} could not be chosen.`);
    },
    caretInComposer: () => point(COMPOSER, 'Your message', true),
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
        throw new Error(
          `Password field ${index} did not take the text:\n${(await text()).slice(-600)}`,
        );
    },
    capture: (path: string) =>
      app.send({ kind: JOURNEY_COMMANDS.CAPTURE, path }),
  };
}
export type JourneyScreen = ReturnType<typeof journeyScreen>;
