import type { ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

import { cliE2eQuestions } from './cli-e2e-ask';
import { cliE2eUntil } from './cli-e2e-wait';
import { chargeLedger, closeLedger } from './desktop-journey-billing';
import { journeyChat } from './desktop-journey-chat';
import {
  JOURNEY_DEPOSIT,
  JOURNEY_STRATEGIES,
  JOURNEY_TEXT,
  JOURNEY_TIMES,
  type JourneyStrategy,
} from './desktop-journey-constants';
import { JOURNEY_MODELS, type JourneyNetwork } from './desktop-journey-network';
import type { JourneyReport } from './desktop-journey-report';
import { begin, type Journey } from './desktop-journey-setup';
import { askWhileOpening, review } from './desktop-journey-steps';
import { contractCompletion } from './fake-openai';

const { FIRST, SECOND, WAITED } = JOURNEY_MODELS;
const { AUTO } = JOURNEY_STRATEGIES;
const REFUSED_READS = 3;
const SHORT_ANSWER_MS = 15_000;
const LONG_ANSWER_MS = 60_000;

export async function switchTo(
  journey: Journey,
  model: string,
  strategy: JourneyStrategy,
  question?: string,
) {
  const { screen, report, network, address } = journey;
  const { total } = await network.truth(address);
  const chat = journeyChat(screen, report, network);
  if (!(await chat.pick(model, strategy)))
    throw new Error(`${model} could not be chosen.`);
  await report.capture(screen, `${model}-chosen`);
  await moveTo(journey, model, total, question);
}

async function moveTo(
  journey: Journey,
  model: string,
  total: bigint,
  question = `question for ${model}`,
) {
  const { screen, report, network, ledger } = journey;
  const chat = journeyChat(screen, report, network);
  const sent = Date.now();
  if (await chat.answered(model, question)) {
    const received = network.receivers(sent);
    report.expect(
      'only the selected model received the question',
      received.length === 1 && received[0] === model,
      received.join(', ') || 'none',
      model,
    );
    for (const open of [...ledger.open.keys()]) closeLedger(ledger, open);
    const deposit = total < JOURNEY_DEPOSIT ? total : JOURNEY_DEPOSIT;
    chargeLedger(ledger, model, network.cost(model), deposit);
  }
  await review(journey, model);
}

export const switchJourney =
  (strategy: JourneyStrategy, models: readonly string[]) =>
  async (network: JourneyNetwork, report: JourneyReport) => {
    const { journey, step } = await begin(
      network,
      report,
      strategy === AUTO ? models : [],
    );
    for (const [index, model] of models.entries())
      await step(`ask model ${index + 1}, ${strategy}`, () =>
        switchTo(journey, model, strategy),
      );
    const first = models[0]!;
    await step(`return to the first model, ${strategy}`, () =>
      switchTo(journey, first, strategy, `another question for ${first}`),
    );
    await report.unwatch();
    return journey.app;
  };

export async function autoTwiceJourney(
  network: JourneyNetwork,
  report: JourneyReport,
) {
  const { journey, step } = await begin(network, report, [FIRST]);
  await step('ask with Auto', async () => {
    const question = 'first question';
    if (await askWhileOpening(journey, FIRST, AUTO, question, JOURNEY_DEPOSIT))
      chargeLedger(journey.ledger, FIRST, network.cost(FIRST));
    await review(journey, 'first-question');
  });
  await step('ask with Auto again', async () => {
    const chat = journeyChat(journey.screen, report, network);
    if (await chat.answered(FIRST, 'second question'))
      chargeLedger(journey.ledger, FIRST, network.cost(FIRST));
    await review(journey, 'second-question');
  });
  await report.unwatch();
  return journey.app;
}

export async function refusedReadsJourney(
  network: JourneyNetwork,
  report: JourneyReport,
) {
  const { journey, step } = await begin(network, report, [FIRST, SECOND]);
  await step('ask the first model', () => switchTo(journey, FIRST, AUTO));
  network.rpc.refuseEvery(REFUSED_READS);
  await step('ask another model while the RPC refuses some reads', () =>
    switchTo(journey, SECOND, AUTO),
  );
  await report.unwatch();
  report.expect(
    'the RPC refused reads during the journey',
    network.rpc.refused() > 0,
    String(network.rpc.refused()),
    'more than 0',
  );
  report.note(`the RPC refused ${network.rpc.refused()} reads`);
  return journey.app;
}

async function enterDuringTheCheck(journey: Journey) {
  const { screen, report, network, address, computer } = journey;
  const { total } = await network.truth(address);
  const charged = await network.sellerCharged(FIRST);
  const question = `question for ${SECOND}`;
  await screen.open('Chat');
  await screen.focusComposer();
  await screen.type(question);
  const began = Date.now();
  await network.holdCheck(computer);
  let note = '';
  let after = '';
  try {
    await screen.menu();
    await screen.chooseRow(SECOND, AUTO);
    await screen.caretInComposer();
    await screen.until(async () => {
      note = await screen.note();
      return JOURNEY_TEXT.checking.test(note);
    }, JOURNEY_TIMES.ignoredMs);
    await screen.press('Enter');
    await delay(JOURNEY_TIMES.typedMs);
    after = await screen.note();
  } finally {
    await network.releaseCheck(computer);
  }
  await delay(JOURNEY_TIMES.ignoredMs);
  await report.capture(screen, 'enter-during-the-check');
  report.expect(
    'the note when Enter is pressed during the check',
    [note, after].every((text) => JOURNEY_TEXT.checking.test(text)),
    `${note}, then ${after}`,
    'it says what is being checked',
  );
  report.expect(
    'the question after Enter during the check',
    (await screen.draft()) === question,
    (await screen.draft()) || 'the box is empty',
    question,
  );
  report.expect(
    'who got the question of the check',
    network.receivers(began).length === 0 &&
      (await network.sellerCharged(FIRST)) === charged,
    `${network.receivers(began).join() || 'nobody'}, ${await network.sellerCharged(FIRST)} charged by the earlier model`,
    `nobody, ${charged} charged by the earlier model`,
  );
  await moveTo(journey, SECOND, total);
}

export async function heldQuestionJourney(
  network: JourneyNetwork,
  report: JourneyReport,
) {
  const { journey, step } = await begin(network, report, [FIRST, SECOND]);
  await step('ask the first model', () => switchTo(journey, FIRST, AUTO));
  await step('press Enter while the app checks the next model', () =>
    enterDuringTheCheck(journey),
  );
  await report.unwatch();
  return journey.app;
}

async function longAnswer(network: JourneyNetwork) {
  const other = await network.otherBuyer(FIRST);
  const { ask } = cliE2eQuestions(other, JOURNEY_TIMES.caseMs);
  const opened = await ask('a question from another buyer');
  if (opened.execution !== 'paid')
    throw new Error('The other buyer got no paid answer.');
  let held: ServerResponse | undefined;
  return {
    async start() {
      network.answerWith(FIRST, (response) => {
        held = response;
      });
      const answering = ask('a long question from another buyer');
      await cliE2eUntil(
        async () => held,
        () => undefined,
        'the long answer has started',
      );
      return async () => {
        const answered = contractCompletion('ok');
        network.answerWith(FIRST, answered);
        answered(held!);
        await answering;
      };
    },
  };
}

async function waitsForTheBusySeller(
  journey: Journey,
  finish: () => Promise<void>,
) {
  const finished = delay(SHORT_ANSWER_MS).then(finish);
  try {
    await switchTo(journey, SECOND, AUTO);
  } finally {
    await finished;
  }
}

async function refusedByTheBusySeller(
  journey: Journey,
  finish: () => Promise<void>,
) {
  const { screen, report, network } = journey;
  const least = delay(LONG_ANSWER_MS);
  try {
    const chat = journeyChat(screen, report, network);
    if (!(await chat.pick(SECOND, AUTO)))
      throw new Error(`${SECOND} could not be chosen.`);
    const refused = await chat.ask(SECOND, `question for ${SECOND}`);
    await report.capture(screen, 'busy');
    report.expect(
      'a question whose money waits for a busy seller',
      JOURNEY_TEXT.busy.test(refused.shown) && refused.generated === 0,
      `${refused.shown || 'nothing'} (${refused.generated} generated)`,
      'the seller or this buyer is busy, and nothing was sent',
    );
    await review(journey, 'busy');
  } finally {
    await least;
    await finish();
  }
}

const busySellerJourney =
  (
    name: string,
    ask: (journey: Journey, finish: () => Promise<void>) => Promise<void>,
  ) =>
  async (network: JourneyNetwork, report: JourneyReport) => {
    const { journey, step } = await begin(network, report, [FIRST, SECOND]);
    const long = await longAnswer(network);
    await step('ask the first model', () => switchTo(journey, FIRST, AUTO));
    await step(name, async () => ask(journey, await long.start()));
    await report.unwatch();
    return journey.app;
  };

export const shortlyBusyJourney = busySellerJourney(
  'ask another model while the first seller ends another answer',
  waitsForTheBusySeller,
);
export const longBusyJourney = busySellerJourney(
  'ask another model while the first seller stays busy',
  refusedByTheBusySeller,
);

export const JOURNEY_SWITCH_MODELS = [FIRST, SECOND, WAITED];
