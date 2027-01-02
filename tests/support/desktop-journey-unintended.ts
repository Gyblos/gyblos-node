import { setTimeout as delay } from 'node:timers/promises';

import { journeyChat } from './desktop-journey-chat';
import {
  JOURNEY_DEPOSIT,
  JOURNEY_TEXT,
  JOURNEY_TIMES,
} from './desktop-journey-constants';
import { JOURNEY_MODELS, type JourneyNetwork } from './desktop-journey-network';
import type { JourneyReport } from './desktop-journey-report';
import { begin, type Journey } from './desktop-journey-setup';

const DRAFT = 'a draft I have not sent';
const { FIRST, SECOND, WAITED } = JOURNEY_MODELS;
const SEARCH = 'Search quick actions';
const CHEAPEST = '[data-strategy]';
const GONE_MS = 120_000;

async function heldEnter({ screen, report, network, address }: Journey) {
  const chat = journeyChat(screen, report, network);
  if (!(await chat.pick(WAITED)))
    throw new Error(`${WAITED} could not be chosen.`);
  await screen.until(
    async () => (await screen.note()).startsWith(JOURNEY_TEXT.ready),
    JOURNEY_TIMES.settleMs,
  );
  await screen.focusComposer();
  await screen.type(DRAFT);
  await screen.commandKey('K');
  await delay(JOURNEY_TIMES.typedMs);
  const focused = await screen.focused();
  report.expect(
    'where the cursor is when quick actions opens',
    focused === SEARCH,
    focused,
    SEARCH,
  );
  await screen.click(SEARCH);
  await screen.type('Chat');
  await delay(JOURNEY_TIMES.typedMs);
  await report.capture(screen, 'quick-actions');
  await screen.holdEnter();
  await delay(JOURNEY_TIMES.ignoredMs);
  await report.capture(screen, 'after-holding-enter');
  const draft = await screen.draft();
  report.expect(
    'the draft after holding Enter in quick actions',
    draft === DRAFT && network.generations(WAITED) === 0,
    `"${draft}" (${network.generations(WAITED)} generated)`,
    `"${DRAFT}" (0 generated)`,
  );
  if ((await screen.dialog()) !== '') await screen.press('Escape');
  if (await chat.answered(WAITED, 'one press of Enter'))
    await report.money(
      screen,
      address,
      'after the deliberate send',
      JOURNEY_DEPOSIT - network.cost(WAITED),
    );
}

async function heldOnTheModelButton({ screen, report }: Journey) {
  await screen.focusModelButton();
  await screen.holdEnter();
  await delay(JOURNEY_TIMES.typedMs);
  await report.capture(screen, 'holding-enter-on-the-model');
  report.expect(
    'the model menu after holding Enter on its button',
    await screen.can('[data-model-row] .model-mark', ''),
    'it closed: a model was picked',
    'it opened and waits for a choice',
  );
  await screen.press('Escape');
}

async function untouched(journey: Journey, what: string, before: bigint) {
  const { screen, report, network, address } = journey;
  await delay(JOURNEY_TIMES.settleMs);
  const { available } = await network.truth(address);
  report.expect(
    `the wallet after ${what}`,
    available === before,
    `${available} (${await screen.model()})`,
    `${before}`,
  );
}

async function sellersWindow(journey: Journey) {
  const { screen, report, network, address } = journey;
  const { available } = await network.truth(address);
  await screen.click('Models');
  await screen.clickUntil(FIRST, 'dialog[open]', () =>
    screen.click('', {
      selector: `button[title=${JSON.stringify(FIRST)}]`,
      exact: false,
    }),
  );
  await screen.click('Cheapest', { selector: 'dialog[open] button' });
  await report.capture(screen, 'sellers-with-a-free-offer');
  await network.stopFree(FIRST);
  const alone = await screen.until(
    async () => /^1 offer[^]*\$/m.test(await screen.dialog()),
    GONE_MS,
  );
  await report.capture(screen, 'sellers-without-it');
  if (!alone) throw new Error('The free offer never left the window.');
  const use = ['dialog[open] button', 'Use this model'] as const;
  const usable = await screen.can(...use);
  report.expect(
    'the choice when the free offer went away',
    !usable,
    'a paid offer is ready to use',
    'no offer is chosen',
  );
  if (usable) await screen.click(use[1], { selector: use[0] });
  await untouched(journey, 'the free offer went away in the window', available);
  await report.capture(screen, 'sellers-afterwards');
}

async function modelMenu(journey: Journey) {
  const { screen, report, network, address } = journey;
  await screen.open('Chat');
  const { available } = await network.truth(address);
  const row = {
    selector: `[data-model-row=${JSON.stringify(SECOND)}] .model-mark`,
    exact: false,
  };
  await screen.clickUntil(SECOND, CHEAPEST, async () => {
    await screen.menu();
    await screen
      .click('', { ...row, ms: JOURNEY_TIMES.ignoredMs })
      .catch(() => undefined);
  });
  await report.capture(screen, 'menu-with-a-free-offer');
  await network.stopFree(SECOND);
  const alone = await screen.until(
    async () =>
      (await screen.exists(CHEAPEST)) &&
      !(await screen.can(CHEAPEST, 'Free offer')),
    GONE_MS,
  );
  await report.capture(screen, 'menu-without-it');
  if (!alone)
    throw new Error('The menu closed, or the free offer never left it.');
  const usable = await screen.can(CHEAPEST, 'Cheapest');
  report.expect(
    'Cheapest in the menu when the free offer went away',
    !usable,
    'it picks a paid offer',
    'it is unavailable',
  );
  await screen
    .click('', { ...row, ms: JOURNEY_TIMES.ignoredMs })
    .catch(() => undefined);
  await untouched(journey, 'the free offer went away in the menu', available);
  await report.capture(screen, 'menu-afterwards');
}

export async function unintendedSpendJourney(
  network: JourneyNetwork,
  report: JourneyReport,
) {
  const { journey, step } = await begin(network, report);
  await step('hold Enter in quick actions with a draft written', () =>
    heldEnter(journey),
  );
  await step('hold Enter on the model button', () =>
    heldOnTheModelButton(journey),
  );
  await step('the last free offer goes away in the sellers window', () =>
    sellersWindow(journey),
  );
  await step('the last free offer goes away in the model menu', () =>
    modelMenu(journey),
  );
  await report.unwatch();
  return journey.app;
}
