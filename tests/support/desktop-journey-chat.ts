import { setTimeout as delay } from 'node:timers/promises';

import { JOURNEY_FIGURES, JOURNEY_TIMES } from './desktop-journey-constants';
import type { JourneyNetwork } from './desktop-journey-network';
import type { JourneyReport } from './desktop-journey-report';
import type { JourneyScreen } from './desktop-journey-screen';

const ANSWER = 'Hello world.';
const READY = 'Enter to send';
const STALE = /^(Refresh the model list|The selected seller or terms changed)/;
const STOPPED = /stopped|interrupted/i;
const UNSURE = /unknown|don't know/i;
const TRIES = 3;
const FURNITURE =
  /^(Activity|Waiting for response|Edit question|Edit in new chat|Review in Billing|Today|[\d.]+ s|\d{1,2}:\d{2} [AP]M)$/;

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
    await screen.until(async () => {
      const shown = replyTo(await screen.text(), question);
      return STOPPED.test(shown) && !UNSURE.test(shown);
    }, JOURNEY_TIMES.settleMs);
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
      const met = result.shown.startsWith(ANSWER) && result.generated === 1;
      if (met) network.charge(network.cost(model));
      return report.expect(
        `the answer to "${question}"`,
        met,
        `${result.shown || 'nothing'} (${result.generated} generated)`,
        `${ANSWER} (1 generated)`,
      );
    },
  };
}
export type JourneyChat = ReturnType<typeof journeyChat>;
