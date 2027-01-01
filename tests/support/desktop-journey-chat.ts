import { setTimeout as delay } from 'node:timers/promises';

import { modelTitle } from '@gyblos/desktop/model-title';

import { usdcAmount } from './desktop-journey-amount';
import {
  JOURNEY_FIGURES,
  JOURNEY_STRATEGIES,
  JOURNEY_TEXT,
  JOURNEY_TIMES,
  type JourneyStrategy,
} from './desktop-journey-constants';
import type { JourneyNetwork } from './desktop-journey-network';
import { unservedEvidence, type JourneyReport } from './desktop-journey-report';
import type { JourneyScreen } from './desktop-journey-screen';
import { CONTRACT_TEXT } from './engine-contract';

const { answer: ANSWER, ready: READY } = JOURNEY_TEXT;
const STALE = /^(Refresh the model list|The selected seller or terms changed)/;
const [START] = CONTRACT_TEXT;
const TRIES = 3;
const FURNITURE =
  /^(Activity|Waiting for response|The seller is busy with other requests\.|Edit question|Edit in new chat|Today|[\d.]+ s|\d{1,2}:\d{2} [AP]M)$/;

function replyTo(text: string, question: string) {
  const conversation = `\n${text}`.split(`\n${JOURNEY_FIGURES.total}\n`)[0]!;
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
    const typed = Date.now();
    const ready = await screen.until(
      async () => (await screen.note()).startsWith(READY),
      JOURNEY_TIMES.settleMs,
    );
    report.note(
      `the composer ${ready ? 'was ready' : `still said "${await screen.note()}"`} ${Date.now() - typed} ms after "${question}" was typed`,
    );
    for (let press = 1; press <= TRIES; press++) {
      const before = `"${await screen.note()}", focus on ${await screen.focused()}`;
      const pressed = Date.now();
      await screen.press('Enter');
      let readySince = Date.now();
      await screen.until(async () => {
        if ((await screen.draft()) !== question) return true;
        if (!(await screen.note()).startsWith(READY)) readySince = Date.now();
        return Date.now() - readySince > JOURNEY_TIMES.ignoredMs;
      }, JOURNEY_TIMES.sentMs);
      if ((await screen.draft()) !== question) return pressed;
      report.add(
        'Enter did nothing: the question stayed in the box',
        `${await screen.note()} · ${(await screen.funding()).shown} · when Enter was pressed: ${before}`,
        'the question is sent, or the window says why not',
      );
    }
    throw new Error(`"${question}" was never sent.`);
  }
  async function reply(question: string, onText?: (shown: string) => void) {
    let shown = '';
    await screen.until(async () => {
      const next = replyTo(await screen.conversation(), question);
      onText?.(next);
      const settled = next !== '' && next === shown;
      shown = next;
      return settled;
    }, JOURNEY_TIMES.answerMs);
    return shown;
  }
  async function stop(model: string, question: string, partial: string) {
    const sent = await send(question);
    const started = await screen.until(
      async () =>
        replyTo(await screen.conversation(), question).includes(partial),
      JOURNEY_TIMES.answerMs,
    );
    report.timing(question, sent, network.arrived(model, sent), Date.now());
    if (!started) throw new Error(`"${question}" never began its answer.`);
    await report.capture(screen, 'half-an-answer');
    await screen.click('Stop response', { verify: true });
    const began = Date.now();
    let first = '';
    await screen.until(async () => {
      const shown = replyTo(await screen.conversation(), question);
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
  async function named(model: string, strategy: JourneyStrategy) {
    const began = Date.now();
    const composer = async () => (await screen.composerModel()) === model;
    const taken = await screen.until(composer, JOURNEY_TIMES.settleMs);
    const shown = `${await screen.composerModel()} after ${Date.now() - began} ms, clicks: ${await screen.clicks()}`;
    report.note(`chose ${model}, ${strategy}: the composer names ${shown}`);
    report.expect(`the composer after choosing ${model}`, taken, shown, model);
    if (!taken) throw new Error(`The composer never named ${model}.`);
  }
  async function ask(model: string, question: string) {
    const before = network.generations(model);
    const composer = await screen.composerModel();
    const sent = await send(question);
    let first: number | undefined;
    const shown = await reply(question, (next) => {
      if (next.startsWith(START)) first ??= Date.now();
    });
    report.timing(question, sent, network.arrived(model, sent), first);
    const generated = network.generations(model) - before;
    report.route(question, {
      asked: model,
      composer,
      after: await screen.composerModel(),
      received: network.receivers(sent),
      shown,
    });
    return { shown, generated, composer, sent };
  }
  async function choose(
    model: string,
    strategy: JourneyStrategy = JOURNEY_STRATEGIES.CHEAPEST,
  ) {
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
    await screen.chooseRow(model, strategy);
    const closed = await screen.until(
      async () => (await screen.dialog()) === '',
      JOURNEY_TIMES.sentMs,
    );
    return closed ? '' : (await screen.dialog()).replace(/\n+/g, ' · ');
  }
  return {
    ask,
    choose,
    send,
    stop,
    async pick(
      model: string,
      strategy: JourneyStrategy = JOURNEY_STRATEGIES.CHEAPEST,
    ) {
      await screen.watchClicks();
      const left = await choose(model, strategy);
      if (left === '') {
        await named(model, strategy);
        return true;
      }
      report.add(
        `choosing ${model} ends in a window that does not go away`,
        left,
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
          result.shown = replyTo(await screen.conversation(), question);
          return result.shown.endsWith(' USDC');
        }, JOURNEY_TIMES.settleMs);
      const shown = result.shown.replace(/ \d+ tokens /, ' ');
      const arrived = result.shown.startsWith(ANSWER) && result.generated === 1;
      if (arrived) network.charge(network.cost(model));
      const evidence =
        result.generated === 0
          ? await unservedEvidence(network, model, result.sent)
          : '';
      report.expect(
        `the answer to "${question}"`,
        arrived && shown === `${ANSWER} ${modelTitle(model)} ${cost} USDC`,
        `${result.shown || 'nothing'} (${result.generated} generated)${evidence ? ' ' + evidence : ''}`,
        `${ANSWER} ${modelTitle(model)} ${cost} USDC (1 generated)`,
      );
      report.expect(
        `the model of the composer when "${question}" is sent`,
        result.composer === model,
        result.composer,
        model,
      );
      return arrived;
    },
  };
}
export type JourneyChat = ReturnType<typeof journeyChat>;
