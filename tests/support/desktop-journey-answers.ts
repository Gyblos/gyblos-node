import { ROUTES } from '@gyblos/config';
import { BUYER_API_KEYS } from '@gyblos/protocol/buyer-api-keys';

import { usdcAmount } from './desktop-journey-amount';
import { chargeLedger } from './desktop-journey-billing';
import { journeyChat } from './desktop-journey-chat';
import { JOURNEY_COMMANDS, JOURNEY_TIMES } from './desktop-journey-constants';
import {
  JOURNEY_FREE_MODEL,
  JOURNEY_MODELS,
  type JourneyNetwork,
} from './desktop-journey-network';
import type { JourneyReport } from './desktop-journey-report';
import { begin, type Journey } from './desktop-journey-setup';
import {
  interruptOpening,
  review,
  stopStreaming,
} from './desktop-journey-steps';
import { CONTRACT_TEXT } from './engine-contract';

const { FIRST, SECOND } = JOURNEY_MODELS;
const SLOW_WRITE_MS = 6_000;

export async function stoppedFreeJourney(
  network: JourneyNetwork,
  report: JourneyReport,
) {
  const { journey, step } = await begin(network, report);
  await step('stop a slow free answer', async () => {
    const chat = journeyChat(journey.screen, report, network);
    if (!(await chat.pick(JOURNEY_FREE_MODEL)))
      throw new Error(`${JOURNEY_FREE_MODEL} could not be chosen.`);
    await stopStreaming(journey, JOURNEY_FREE_MODEL, 'a free question');
    await review(journey, 'after-stopping');
  });
  await step('ask the free seller again', async () => {
    const chat = journeyChat(journey.screen, report, network);
    const { shown, generated } = await chat.ask(
      JOURNEY_FREE_MODEL,
      'another free question',
    );
    report.expect(
      'the free answer after a stopped one',
      shown.startsWith(CONTRACT_TEXT.join('')) && generated === 1,
      `${shown || 'nothing'} (${generated} generated)`,
      `${CONTRACT_TEXT.join('')} (1 generated)`,
    );
    await review(journey, 'after-asking-again');
  });
  await report.unwatch();
  return journey.app;
}

export async function killedOpeningJourney(
  network: JourneyNetwork,
  report: JourneyReport,
) {
  const { journey, step } = await begin(network, report);
  await step('kill the app during an opening and reopen it', async () => {
    await interruptOpening(journey, FIRST);
    await review(journey, 'after-the-crash');
  });
  await report.unwatch();
  return journey.app;
}

export async function openingWrittenJourney(
  network: JourneyNetwork,
  report: JourneyReport,
) {
  const { journey, step } = await begin(network, report);
  await step('ask while the opening is written', async () => {
    await network.slowJournal(journey.computer, SLOW_WRITE_MS);
    const { screen, ledger, computer } = journey;
    const chat = journeyChat(screen, report, network);
    if (!(await chat.pick(FIRST)))
      throw new Error(`${FIRST} could not be chosen.`);
    const writing = await screen.until(
      async () => network.journalWriting(computer),
      JOURNEY_TIMES.settleMs,
    );
    report.expect(
      'the opening is being written when the question is sent',
      writing,
      'nothing was being written',
      'the opening of the channel',
    );
    const question = 'a question while the opening is written';
    if (await chat.answered(FIRST, question))
      chargeLedger(ledger, FIRST, network.cost(FIRST));
    await network.slowJournal(computer, 0);
    await review(journey, 'opening-written');
  });
  await report.unwatch();
  return journey.app;
}

async function newKey({ app, screen, report }: Journey) {
  if ((await screen.dialog()) !== '') await screen.press('Escape');
  await screen.clickUntil('API keys', '.key-maker', () =>
    screen.click('API keys'),
  );
  await screen.clickUntil('The new API key', '.key-ready', () =>
    screen.click('Create API key', { selector: 'form button' }),
  );
  let copied = '';
  await screen.click('Copy API key');
  await screen.until(async () => {
    ({ copied } = await app.state());
    return copied.startsWith(BUYER_API_KEYS.TOKEN_PREFIX);
  }, JOURNEY_TIMES.findMs);
  await report.capture(screen, 'key-created');
  await screen.click('Done');
  if (!copied) throw new Error('The key was not copied.');
  return copied;
}

async function askWithKey(network: JourneyNetwork, key: string, model: string) {
  const response = await fetch(network.api + ROUTES.inference, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: `a question for ${model}` }],
      max_tokens: 32,
    }),
    signal: AbortSignal.timeout(JOURNEY_TIMES.answerMs),
  });
  return `${response.status} ${await response.text()}`;
}

export async function apiKeyJourney(
  network: JourneyNetwork,
  report: JourneyReport,
) {
  const models = [FIRST, SECOND];
  const { journey, step } = await begin(network, report, models);
  let key = '';
  await step('create an API key', async () => {
    key = await newKey(journey);
  });
  for (const model of models)
    await step(`ask ${model} with the key`, async () => {
      const sent = Date.now();
      const reply = await askWithKey(network, key, model);
      const shown = Date.now();
      const answered =
        reply.startsWith('200 ') && reply.includes(CONTRACT_TEXT.join(''));
      report.timing(
        `a question for ${model}`,
        sent,
        network.arrived(model, sent),
        answered ? shown : undefined,
      );
      report.expect(`the answer of ${model}`, answered, reply, 'an answer');
      if (answered) {
        network.charge(network.cost(model));
        chargeLedger(journey.ledger, model, network.cost(model));
      }
      const charged = await network.sellerCharged(model).catch(() => 0n);
      report.expect(
        'what the seller charged',
        charged === network.cost(model),
        usdcAmount(charged),
        usdcAmount(network.cost(model)),
      );
      await review(journey, model);
    });
  await step('read what the key spent', async () => {
    const { screen } = journey;
    const spent = usdcAmount(network.spent());
    await screen.clickUntil('API keys', '.key-page-table', () =>
      screen.click('API keys'),
    );
    const met = await screen.until(
      async () => (await keyRow(journey)).includes(spent),
      JOURNEY_TIMES.settleMs,
    );
    await report.capture(screen, 'key-spent');
    report.expect('what the key used', met, await keyRow(journey), spent);
  });
  await report.unwatch();
  return journey.app;
}

const keyRow = async ({ app }: Journey) =>
  String(
    await app.send({
      kind: JOURNEY_COMMANDS.EVALUATE,
      code: "document.querySelector('.key-page-table tbody tr, .key-page-table [role=row]:has(code)')?.innerText ?? 'no key'",
    }),
  );
