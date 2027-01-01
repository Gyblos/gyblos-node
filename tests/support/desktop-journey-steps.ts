import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { CLI_E2E_SLOW } from './cli-e2e-slow';
import { usdcAmount } from './desktop-journey-amount';
import {
  chargeLedger,
  closeLedger,
  journeyBilling,
} from './desktop-journey-billing';
import { journeyChat } from './desktop-journey-chat';
import {
  JOURNEY_DEPOSIT as DEPOSIT,
  JOURNEY_TEXT,
  JOURNEY_TIMES,
  type JourneyFunding,
  type JourneyStrategy,
} from './desktop-journey-constants';
import { JOURNEY_MODELS, type JourneyNetwork } from './desktop-journey-network';
import type { JourneyReport } from './desktop-journey-report';
import {
  begin,
  FIRST_COMPUTER,
  openApp,
  restore,
  type Journey,
} from './desktop-journey-setup';
import { chunk, contractCompletion, HEADERS } from './fake-openai';

const REFUSAL_STATUS = 400;
const PARTIAL = 'Half an answer';
const { charge: CHARGE } = CLI_E2E_SLOW;
const TOP_UP = 20_000n;
const { FIRST, SECOND, WAITED, INTERRUPTED } = JOURNEY_MODELS;

export async function review(journey: Journey, name: string) {
  const { network, screen, report, address, ledger } = journey;
  await screen.open('Chat');
  await report.money(screen, address, 'chat');
  await report.capture(screen, `${name}-chat`);
  await journeyBilling(screen, report, network).check(
    name,
    await network.truth(address),
    network.spent(),
    ledger,
  );
}

export async function askWhileOpening(
  { screen, report, network, address }: Journey,
  model: string,
  strategy: JourneyStrategy,
  question: string,
  deposit: bigint,
) {
  const { total, held } = await network.truth(address);
  let shown: JourneyFunding | undefined;
  let asked = false;
  const opening = screen.until(async () => {
    const next = await screen.funding();
    if (next.opening > 0n) shown = next;
    return asked || shown !== undefined;
  }, JOURNEY_TIMES.answerMs);
  const chat = journeyChat(screen, report, network);
  if (!(await chat.pick(model, strategy)))
    throw new Error(`${model} could not be chosen.`);
  const answered = await chat.answered(model, question);
  asked = true;
  await opening;
  report.expect(
    'the money while a channel opens',
    shown?.held === held &&
      shown.opening === deposit &&
      (shown.total === null || shown.total === total),
    shown?.shown ?? 'no opening was shown',
    `${usdcAmount(total)}, with ${usdcAmount(held)} + ${usdcAmount(deposit)} opening`,
  );
  return answered;
}

export async function pickAndAsk(
  journey: Journey,
  model: string,
  question: string,
) {
  const { screen, report, network, ledger, address } = journey;
  const { available } = await network.truth(address);
  const chat = journeyChat(screen, report, network);
  if (!(await chat.pick(model))) {
    await report.capture(screen, `${model}-stuck`);
    await screen.click('Back', { selector: 'dialog[open] button' });
    return;
  }
  const answered = await chat.answered(model, question);
  const opened = (await network.truth(address)).available < available;
  if (answered || opened) chargeLedger(ledger, model, answered ? CHARGE : 0n);
}

async function refusedByTheEngine(journey: Journey) {
  const { screen, report, network, ledger } = journey;
  const chat = journeyChat(screen, report, network);
  network.answerWith(FIRST, (response) => {
    response.writeHead(REFUSAL_STATUS, { 'content-type': 'application/json' });
    response.end('{"error":{"message":"synthetic refusal"}}');
  });
  const refused = await chat.ask(FIRST, 'a question the seller refuses');
  await report.capture(screen, 'refused');
  report.expect(
    'a refused question that was not charged',
    JOURNEY_TEXT.refused.test(refused.shown) &&
      !JOURNEY_TEXT.unsure.test(refused.shown),
    refused.shown,
    'the seller refused it and nothing was charged',
  );
  network.answerWith(FIRST, contractCompletion('ok'));
  if (await chat.answered(FIRST, 'a question after the refusal'))
    chargeLedger(ledger, FIRST, CHARGE);
}

export async function stopStreaming(
  { screen, report, network }: Journey,
  model: string,
  question: string,
) {
  network.answerWith(model, (response) => {
    response.writeHead(200, {
      ...HEADERS,
      'content-type': 'text/event-stream',
    });
    response.write(chunk(PARTIAL));
  });
  const stopped = await journeyChat(screen, report, network).stop(
    model,
    question,
    PARTIAL,
  );
  await report.capture(screen, 'stopped-halfway');
  report.expect(
    'an answer the user stopped',
    stopped.includes(PARTIAL) &&
      JOURNEY_TEXT.stopped.test(stopped) &&
      !JOURNEY_TEXT.unsure.test(stopped),
    stopped,
    'the part that arrived, marked as stopped',
  );
  network.answerWith(model, contractCompletion('ok'));
}

async function stopHalfway(journey: Journey) {
  const { screen, report, network, ledger } = journey;
  const chat = journeyChat(screen, report, network);
  if (!(await chat.pick(SECOND)))
    throw new Error(`${SECOND} could not be chosen.`);
  const before = await network.sellerCharged(SECOND);
  await stopStreaming(journey, SECOND, 'a question stopped halfway');
  const answered = await chat.answered(SECOND, 'a question after stopping');
  const cost =
    (await network.sellerCharged(SECOND)) - before - (answered ? CHARGE : 0n);
  network.charge(cost);
  chargeLedger(ledger, SECOND, cost + (answered ? CHARGE : 0n));
  report.expect(
    'what a stopped answer costs',
    cost > 0n && cost <= 2n * CHARGE,
    String(cost),
    `more than 0 and at most ${2n * CHARGE}`,
  );
  report.note(`stopping halfway cost ${cost}`);
}

async function waitWithoutAsking(journey: Journey) {
  const { screen, report, network, address, ledger } = journey;
  const before = await network.truth(address);
  await journeyChat(screen, report, network).pick(WAITED);
  await screen.until(
    async () => (await network.truth(address)).available < before.available,
    JOURNEY_TIMES.settleMs,
  );
  chargeLedger(ledger, WAITED, 0n);
  await review(journey, 'picked-and-waited');
}

export async function interruptOpening(journey: Journey, model: string) {
  const { screen, report, network, address, ledger } = journey;
  const sent = network.host.chain.sent().length;
  await journeyChat(screen, report, network).pick(model);
  await screen.until(
    async () => network.host.chain.sent().length > sent,
    JOURNEY_TIMES.settleMs,
  );
  await report.unwatch();
  report.dialogs(await journey.app.state());
  await journey.app.kill();
  await openApp(journey, FIRST_COMPUTER);
  report.watch(journey.screen, address);
  chargeLedger(ledger, model, 0n);
  await review(journey, 'reopened');
  await pickAndAsk(journey, model, 'a question after the crash');
}

async function closeChannel(journey: Journey) {
  const { screen, report, network, address, ledger } = journey;
  const before = await network.truth(address);
  await journeyBilling(screen, report, network).close(FIRST);
  await screen.until(
    async () => (await network.truth(address)).available > before.available,
    JOURNEY_TIMES.settleMs,
  );
  await screen.until(
    async () => !(await screen.has('Closing…')),
    JOURNEY_TIMES.settleMs,
  );
  await report.capture(screen, 'closed');
  const text = await screen.text();
  report.expect(
    'closing a channel the seller settled',
    !/No answer|didn't answer/.test(text),
    /(No answer[^\n]*|The seller didn't answer[^\n]*)/.exec(text)?.[1] ?? '',
    'closed, and the rest is back in the wallet',
  );
  closeLedger(ledger, FIRST);
  await screen.open('Chat');
  await review(journey, 'after-closing');
}

async function moveDeposit(journey: Journey) {
  const { screen, report, network, ledger, address } = journey;
  const chat = journeyChat(screen, report, network);
  if (!(await chat.pick(SECOND))) {
    await report.capture(screen, 'second-refused');
    await screen.press('Escape');
    return false;
  }
  await report.capture(screen, 'second-chosen');
  const { available } = await network.truth(address);
  const free = available + DEPOSIT - ledger.open.get(FIRST)!.charged;
  if (await chat.answered(SECOND, 'question for the second seller')) {
    closeLedger(ledger, FIRST);
    const deposit = free < DEPOSIT ? free : DEPOSIT;
    chargeLedger(ledger, SECOND, network.cost(SECOND), deposit);
  }
  await review(journey, 'second-seller');
  return true;
}

export async function oneDepositJourney(
  network: JourneyNetwork,
  report: JourneyReport,
) {
  const { journey, step } = await begin(network, report);
  await step('ask the first seller with the whole wallet', async () => {
    await pickAndAsk(journey, FIRST, 'first question');
    await review(journey, 'first-question');
  });
  let moved = false;
  await step('ask a second seller with nothing left to spend', async () => {
    moved = await moveDeposit(journey);
  });
  if (!moved)
    await step('ask it with less left than the question needs', async () => {
      await network.topUp(journey.address, TOP_UP);
      await report.money(journey.screen, journey.address, 'after a top-up');
      await moveDeposit(journey);
    });
  await report.unwatch();
  return journey.app;
}

export async function stoppedAnswerJourney(
  network: JourneyNetwork,
  report: JourneyReport,
) {
  const { journey, step } = await begin(network, report);
  await step('ask a seller once', async () => {
    await pickAndAsk(journey, SECOND, 'first question');
    await review(journey, 'first-question');
  });
  await step('stop an answer halfway and ask the same seller', async () => {
    await stopHalfway(journey);
    await review(journey, 'after-stopping');
  });
  await report.unwatch();
  return journey.app;
}

export async function buyerBusyCount(
  network: Pick<JourneyNetwork, 'failureCounts'>,
) {
  const failures = await network.failureCounts(FIRST);
  if (failures[`${P2P_ROLES.BUYER} unreadable`])
    throw new Error('Buyer diagnostics unavailable during channel reselection');
  return Object.entries(failures).reduce((total, [key, count]) => {
    const [role, , , , code] = key.split(' ');
    return role === P2P_ROLES.BUYER && code === SESSION_CODES.BUSY
      ? total + count
      : total;
  }, 0);
}

export async function founderJourney(
  network: JourneyNetwork,
  report: JourneyReport,
) {
  const { journey, step } = await begin(network, report);
  const ask = (name: string, model: string, question: string) =>
    step(name, async () => {
      await pickAndAsk(journey, model, question);
      await review(journey, question.replaceAll(' ', '-'));
    });
  await ask('choose a paid model and ask at once', FIRST, 'first question');
  await step('ask again', async () => {
    const chat = journeyChat(journey.screen, report, network);
    if (await chat.answered(FIRST, 'second question'))
      chargeLedger(journey.ledger, FIRST, CHARGE);
    await review(journey, 'second-question');
  });
  await ask('change model and ask', SECOND, 'question for another model');
  await ask('return to the first model', FIRST, 'back to the first model');
  await step('a seller that answers 400', async () => {
    await refusedByTheEngine(journey);
    await review(journey, 'after-the-refusal');
  });
  await step('choose a model and wait without asking', () =>
    waitWithoutAsking(journey),
  );
  await step('close the app during an opening and reopen it', async () => {
    await interruptOpening(journey, INTERRUPTED);
    await review(journey, 'after-the-crash');
  });
  await step('close a channel from the app', () => closeChannel(journey));
  const busy = await buyerBusyCount(network);
  await ask('choose the closed seller again', FIRST, 'question after closing');
  report.expect(
    'choosing the seller again does not race the owner close',
    (await buyerBusyCount(network)) <= busy,
    'the buyer reported a busy channel during the new selection',
    'the seller can be selected without a competing channel operation',
  );
  await step('restore the wallet from its file', async () => {
    await restore(journey);
    await review(journey, 'restored');
  });
  await report.unwatch();
  return journey.app;
}
