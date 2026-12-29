import type { ServerResponse } from 'node:http';

import { cliE2eQuestions } from './cli-e2e-ask';
import { cliE2eUntil } from './cli-e2e-wait';
import { chargeLedger, closeLedger } from './desktop-journey-billing';
import { journeyChat } from './desktop-journey-chat';
import {
  JOURNEY_DEPOSIT,
  JOURNEY_STRATEGIES,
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

export async function switchTo(
  journey: Journey,
  model: string,
  strategy: JourneyStrategy,
) {
  const { screen, report, network, ledger, address } = journey;
  const { total } = await network.truth(address);
  const chat = journeyChat(screen, report, network);
  if (!(await chat.pick(model, strategy)))
    throw new Error(`${model} could not be chosen.`);
  await report.capture(screen, `${model}-chosen`);
  if (await chat.answered(model, `question for ${model}`)) {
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

export async function busySellerJourney(
  network: JourneyNetwork,
  report: JourneyReport,
) {
  const { journey, step } = await begin(network, report, [FIRST, SECOND]);
  const long = await longAnswer(network);
  await step('ask the first model', () => switchTo(journey, FIRST, AUTO));
  await step('ask another model while the first seller is busy', async () => {
    const finish = await long.start();
    try {
      await switchTo(journey, SECOND, AUTO);
    } finally {
      await finish();
    }
  });
  await report.unwatch();
  return journey.app;
}

export const JOURNEY_SWITCH_MODELS = [FIRST, SECOND, WAITED];
