import { join } from 'node:path';

import { CLI_E2E_SLOW } from './cli-e2e-slow';
import type { JourneyApp } from './desktop-journey-app';
import {
  chargeLedger,
  closeLedger,
  journeyBilling,
  journeyLedger,
  type JourneyLedger,
} from './desktop-journey-billing';
import { journeyChat } from './desktop-journey-chat';
import {
  JOURNEY_DEPOSIT as DEPOSIT,
  JOURNEY_COMMANDS,
  JOURNEY_TEXT,
  JOURNEY_TIMES,
} from './desktop-journey-constants';
import { JOURNEY_MODELS, type JourneyNetwork } from './desktop-journey-network';
import type { JourneyReport } from './desktop-journey-report';
import { journeyScreen, type JourneyScreen } from './desktop-journey-screen';
import { chunk, contractCompletion, HEADERS } from './fake-openai';

const PASSWORD = 'journey recovery password';
const FIRST_COMPUTER = 'first-computer';
const SECOND_COMPUTER = 'second-computer';
const REFUSAL_STATUS = 400;
const PARTIAL = 'Half an answer';
const { charge: CHARGE } = CLI_E2E_SLOW;
const TOP_UP = 20_000n;
const { FIRST, SECOND, WAITED, INTERRUPTED } = JOURNEY_MODELS;

export interface Journey {
  network: JourneyNetwork;
  report: JourneyReport;
  app: JourneyApp;
  screen: JourneyScreen;
  address: string;
  ledger: JourneyLedger;
}

const answer = (app: JourneyApp, title: string, path?: string) =>
  app.send({
    kind: JOURNEY_COMMANDS.ANSWER_DIALOG,
    answer: { title, button: 'Continue', ...(path && { path }) },
  });

async function open(journey: Journey, computer: string) {
  journey.app = await journey.network.open(computer);
  journey.screen = journeyScreen(journey.app);
}

async function signIn({ screen }: Journey) {
  await screen.click('Continue with GitHub');
  await screen.click('Link this profile');
}

const walletAddress = (app: JourneyApp) =>
  app.evaluate(
    "[...document.querySelectorAll('input')].map((node) => node.value).find((value) => /^[1-9A-HJ-NP-Za-km-z]{43,44}$/.test(value)) ?? ''",
  );

async function setUp(journey: Journey) {
  const { app, screen, report, network } = journey;
  await signIn(journey);
  await answer(app, 'Gyblos wallet');
  await screen.click('Set up wallet');
  await answer(app, 'Recovery file');
  await screen.password(0, PASSWORD);
  await screen.password(1, PASSWORD);
  await report.capture(screen, 'recovery-file');
  await screen.click('Save recovery file…');
  await screen.until(async () => {
    journey.address = String(await walletAddress(app));
    return journey.address !== '';
  }, JOURNEY_TIMES.findMs);
  await network.fund(journey.address);
  await screen.click('Open Gyblos');
  await report.money(screen, journey.address, 'after funding');
  await report.capture(screen, 'funded');
  report.watch(screen, journey.address);
}

async function review(journey: Journey, name: string) {
  const { network, screen, report, address, ledger } = journey;
  await report.money(screen, address, 'chat');
  await report.capture(screen, `${name}-chat`);
  await journeyBilling(screen, report).check(
    name,
    await network.truth(address),
    network.spent(),
    ledger,
  );
}

async function pickAndAsk(journey: Journey, model: string, question: string) {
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

async function stopHalfway(journey: Journey) {
  const { screen, report, network, ledger } = journey;
  const chat = journeyChat(screen, report, network);
  if (!(await chat.pick(SECOND)))
    throw new Error(`${SECOND} could not be chosen.`);
  const before = await network.sellerCharged(SECOND);
  network.answerWith(SECOND, (response) => {
    response.writeHead(200, {
      ...HEADERS,
      'content-type': 'text/event-stream',
    });
    response.write(chunk(PARTIAL));
  });
  const stopped = await chat.stop('a question stopped halfway', PARTIAL);
  await report.capture(screen, 'stopped-halfway');
  report.expect(
    'an answer the user stopped',
    stopped.includes(PARTIAL) &&
      JOURNEY_TEXT.stopped.test(stopped) &&
      !JOURNEY_TEXT.unsure.test(stopped),
    stopped,
    'the part that arrived, marked as stopped',
  );
  network.answerWith(SECOND, contractCompletion('ok'));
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

async function interruptOpening(journey: Journey) {
  const { screen, report, network, address, ledger } = journey;
  const sent = network.host.chain.sent().length;
  await journeyChat(screen, report, network).pick(INTERRUPTED);
  await screen.until(
    async () => network.host.chain.sent().length > sent,
    JOURNEY_TIMES.settleMs,
  );
  await report.unwatch();
  report.dialogs(await journey.app.state());
  await journey.app.kill();
  await open(journey, FIRST_COMPUTER);
  report.watch(journey.screen, address);
  chargeLedger(ledger, INTERRUPTED, 0n);
  await review(journey, 'reopened');
  await pickAndAsk(journey, INTERRUPTED, 'a question after the crash');
}

async function closeChannel(journey: Journey) {
  const { screen, report, network, address, ledger } = journey;
  const before = await network.truth(address);
  await journeyBilling(screen, report).close(FIRST);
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

async function restore(journey: Journey) {
  const { report } = journey;
  await report.unwatch();
  const state = await journey.app.state();
  report.dialogs(state);
  const saved = state.paths.documents!;
  journey.ledger.restored = true;
  await journey.app.quit();
  await open(journey, SECOND_COMPUTER);
  const { app, screen, address } = journey;
  await signIn(journey);
  await screen.click('I have a recovery file');
  await answer(app, 'Gyblos wallet');
  await answer(app, 'Recovery file');
  await answer(
    app,
    'Open recovery file',
    join(saved, 'gyblos-recovery-file.json'),
  );
  await screen.click('Choose recovery file…');
  await screen.password(0, PASSWORD);
  await report.capture(screen, 'restoring');
  await screen.click('Restore wallet');
  await screen.until(
    async () => String(await walletAddress(app)) === address,
    JOURNEY_TIMES.findMs,
  );
  await report.capture(screen, 'restored');
  await screen.click('Open Gyblos');
  report.watch(screen, address);
  await review(journey, 'restored');
}

export async function begin(network: JourneyNetwork, report: JourneyReport) {
  const app = await network.open(FIRST_COMPUTER);
  const journey: Journey = {
    network,
    report,
    app,
    screen: journeyScreen(app),
    address: '',
    ledger: journeyLedger(),
  };
  const step = (name: string, run: () => Promise<void>) =>
    report.step(name, run, () => journey.screen);
  await step('sign in, create the wallet, fund it', () => setUp(journey));
  return { journey, step };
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
    await interruptOpening(journey);
    await review(journey, 'after-the-crash');
  });
  await step('close a channel from the app', () => closeChannel(journey));
  await ask('choose the closed seller again', FIRST, 'question after closing');
  await step('restore the wallet from its file', () => restore(journey));
  await report.unwatch();
  return journey.app;
}
