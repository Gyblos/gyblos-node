import { setTimeout as delay } from 'node:timers/promises';

import { modelTitle } from '@gyblos/desktop/model-title';

import { usdcAmount } from './desktop-journey-amount';
import {
  JOURNEY_FIGURES,
  JOURNEY_TEXT,
  JOURNEY_TIMES,
} from './desktop-journey-constants';
import type { JourneyNetwork } from './desktop-journey-network';
import type { JourneyReport } from './desktop-journey-report';
import type { JourneyScreen } from './desktop-journey-screen';

const { answer: ANSWER, ready: READY } = JOURNEY_TEXT;
const STALE = /^(Refresh the model list|The selected seller or terms changed)/;
const TRIES = 3;
const FURNITURE =
  /^(Activity|Waiting for response|The seller is busy with other requests\.|Edit question|Edit in new chat|Today|[\d.]+ s|\d{1,2}:\d{2} [AP]M)$/;

function replyTo(text: string, question: string) {
  const conversation = text.split(`\n${JOURNEY_FIGURES.total}\n`)[0]!;
  const at = conversation.lastIndexOf(`\n${question}\n`);
  if (at < 0) return '';
  return conversation
    .slice(at + question.length + 2)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !FURNITURE.test(line))
    .join(' ');
}

export function journeyChat(
  screen: JourneyScreen,
  report: JourneyReport,
  network: JourneyNetwork,
) {
  async function send(question: string) {
    await screen.focusComposer();
    await screen.type(question);
    await delay(JOURNEY_TIMES.typedMs);
    for (let press = 1; press <= TRIES; press++) {
      await screen.press('Enter');
      let readySince = Date.now();
      await screen.until(async () => {
        if ((await screen.draft()) !== question) return true;
        if (!(await screen.note()).startsWith(READY)) readySince = Date.now();
        return Date.now() - readySince > JOURNEY_TIMES.ignoredMs;
      }, JOURNEY_TIMES.sentMs);
      if ((await screen.draft()) !== question) return;
      report.add(
        'Enter did nothing: the question stayed in the box',
        `${await screen.note()} · ${(await screen.funding()).shown}`,
        'the question is sent, or the window says why not',
      );
    }
    throw new Error(`"${question}" was never sent.`);
  }
  async function reply(question: string) {
    let shown = '';
    await screen.until(async () => {
      const next = replyTo(await screen.text(), question);
      const settled = next !== '' && next === shown;
      shown = next;
      return settled;
    }, JOURNEY_TIMES.answerMs);
    return shown;
  }
  async function stop(question: string, partial: string) {
    await send(question);
    const started = await screen.until(
      async () => replyTo(await screen.text(), question).includes(partial),
      JOURNEY_TIMES.answerMs,
    );
    if (!started) throw new Error(`"${question}" never began its answer.`);
    await report.capture(screen, 'half-an-answer');
    await screen.click('Stop response');
    const began = Date.now();
    let first = '';
    await screen.until(async () => {
      const shown = replyTo(await screen.text(), question);
      if (JOURNEY_TEXT.unsure.test(shown)) first ||= shown;
      return (
        JOURNEY_TEXT.stopped.test(shown) && !JOURNEY_TEXT.unsure.test(shown)
      );
    }, JOURNEY_TIMES.settleMs);
    const took = Date.now() - began;
    report.note(`the stopped answer settled in ${took} ms`);
    report.expect(
      'a stopped answer that does not know its charge',
      first === '' || took < JOURNEY_TIMES.unsureMs,
      `${first} (${Math.round(took / 1_000)} s)`,
      `it knows within ${JOURNEY_TIMES.unsureMs / 1_000} s`,
    );
    return reply(question);
  }
  async function ask(model: string, question: string) {
    const before = network.generations(model);
    await send(question);
    const shown = await reply(question);
    const generated = network.generations(model) - before;
    return { shown, generated };
  }
  return {
    ask,
    send,
    stop,
    async pick(model: string) {
      await screen.open('Chat');
      await screen.menu();
      const listed = async () => (await screen.rows()).includes(model);
      if (!(await screen.until(listed, JOURNEY_TIMES.ignoredMs))) {
        report.add(
          `${model} is missing from the model list`,
          (await screen.rows()) || 'an empty list',
          'every seller that is running',
        );
        await screen.until(listed, JOURNEY_TIMES.answerMs);
      }
      await screen.chooseRow(model);
      const closed = await screen.until(
        async () => (await screen.dialog()) === '',
        JOURNEY_TIMES.sentMs,
      );
      if (closed) return true;
      report.add(
        `choosing ${model} ends in a window that does not go away`,
        (await screen.dialog()).replace(/\n+/g, ' · '),
        'the model is chosen',
      );
      return false;
    },
    async answered(model: string, question: string) {
      let result = await ask(model, question);
      if (STALE.test(result.shown)) {
        report.add('a listed seller was refused', result.shown, ANSWER);
        await screen.until(
          async () => (await screen.model()).includes('$'),
          JOURNEY_TIMES.settleMs,
        );
        result = await ask(model, question);
      }
      const cost = usdcAmount(network.cost(model));
      if (result.shown === ANSWER)
        await screen.until(async () => {
          result.shown = replyTo(await screen.text(), question);
          return result.shown.endsWith(' USDC');
        }, JOURNEY_TIMES.settleMs);
      const shown = result.shown.replace(/ \d+ tokens /, ' ');
      const arrived = result.shown.startsWith(ANSWER) && result.generated === 1;
      if (arrived) network.charge(network.cost(model));
      report.expect(
        `the answer to "${question}"`,
        arrived && shown === `${ANSWER} ${modelTitle(model)} ${cost} USDC`,
        `${result.shown || 'nothing'} (${result.generated} generated)`,
        `${ANSWER} ${modelTitle(model)} ${cost} USDC (1 generated)`,
      );
      return arrived;
    },
  };
}
export type JourneyChat = ReturnType<typeof journeyChat>;
