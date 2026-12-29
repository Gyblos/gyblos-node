import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

import { cliE2eUntil } from './cli-e2e-wait';
import { usdcAmount } from './desktop-journey-amount';
import { chargeLedger, closeLedger } from './desktop-journey-billing';
import { journeyChat } from './desktop-journey-chat';
import {
  JOURNEY_STRATEGIES,
  JOURNEY_TIMES,
  type JourneyFunding,
  type JourneyStrategy,
} from './desktop-journey-constants';
import { JOURNEY_MODELS, type JourneyNetwork } from './desktop-journey-network';
import type { JourneyReport } from './desktop-journey-report';
import { begin, openApp, restore, useAuto } from './desktop-journey-setup';
import { review } from './desktop-journey-steps';
import { switchTo } from './desktop-journey-switch';

const { FIRST, SECOND } = JOURNEY_MODELS;
const { AUTO, CHEAPEST } = JOURNEY_STRATEGIES;
const AFTER_EXPIRY_MS = 25 * 60 * 60 * 1_000;
const SECOND_DEPOSIT = 988_183n;
const MONEY = /USDC/;
const ASKED = /(?:need|Add) ([\d.]+)/;
const LEAST = usdcAmount(BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic));
const SELLER = /seller/i;

export async function refundedJourney(
  network: JourneyNetwork,
  report: JourneyReport,
) {
  const { journey, step } = await begin(network, report, [FIRST, SECOND]);
  await step('ask the first model', () => switchTo(journey, FIRST, AUTO));
  await step('reopen the app after its channel was refunded', async () => {
    const { address, computer, ledger } = journey;
    await report.unwatch();
    await journey.app.quit();
    await network.later(AFTER_EXPIRY_MS);
    await cliE2eUntil(
      async () => (await network.truth(address)).held === 0n || undefined,
      () => undefined,
      'the chain returned the deposit',
      JOURNEY_TIMES.answerMs,
    );
    closeLedger(ledger, FIRST);
    await openApp(journey, computer);
    report.watch(journey.screen, address);
    await switchTo(journey, SECOND, AUTO);
  });
  await report.unwatch();
  return journey.app;
}

export async function anotherComputerJourney(
  network: JourneyNetwork,
  report: JourneyReport,
) {
  const { journey, step } = await begin(network, report, [FIRST]);
  await step('ask on the first computer', () => switchTo(journey, FIRST, AUTO));
  await step('restore the wallet on a second computer', async () => {
    await restore(journey);
    journey.ledger.open.clear();
    network.uncollected(network.cost(FIRST));
    await network.topUp(journey.address, SECOND_DEPOSIT);
    await useAuto(journey, [SECOND]);
  });
  await step(
    'open a channel beside the one of the other computer',
    async () => {
      const { screen, address, ledger } = journey;
      const chat = journeyChat(screen, report, network);
      if (!(await chat.pick(SECOND, AUTO)))
        throw new Error(`${SECOND} could not be chosen.`);
      const { total, held } = await network.truth(address);
      let shown: JourneyFunding | undefined;
      const opening = screen.until(async () => {
        const next = await screen.funding();
        if (next.opening > 0n) shown = next;
        return shown !== undefined;
      }, JOURNEY_TIMES.answerMs);
      const answered = await chat.answered(SECOND, 'question on this computer');
      await opening;
      report.expect(
        'the money while a second channel opens',
        shown?.held === held &&
          shown.opening === SECOND_DEPOSIT &&
          (shown.total === null || shown.total === total),
        shown?.shown ?? 'no opening was shown',
        `${usdcAmount(total)} | ${usdcAmount(held)} + ${usdcAmount(SECOND_DEPOSIT)} opening`,
      );
      if (answered)
        chargeLedger(ledger, SECOND, network.cost(SECOND), SECOND_DEPOSIT);
      await review(journey, 'second-computer');
    },
  );
  await report.unwatch();
  return journey.app;
}

const refusedJourney =
  (reason: RegExp, never: RegExp | undefined, prepare?: 'gone') =>
  async (network: JourneyNetwork, report: JourneyReport) => {
    const { journey, step } = await begin(network, report, [FIRST]);
    const refused = async (strategy: JourneyStrategy) => {
      const { screen, address } = journey;
      const chat = journeyChat(screen, report, network);
      const before = network.generations(FIRST);
      const left = await chat.choose(FIRST, strategy);
      const read =
        left || (await chat.ask(FIRST, `a question with ${strategy}`)).shown;
      await report.capture(screen, `refused-${strategy}`);
      report.note(`${strategy}: ${read}`);
      report.expect(
        `why ${strategy} gave no answer`,
        reason.test(read) && !never?.test(read),
        read || 'nothing',
        `a text that matches ${reason.source}${never ? ` and not ${never.source}` : ''}`,
      );
      const [, asked = LEAST] = ASKED.exec(read) ?? [];
      report.expect(
        `what ${strategy} asks for`,
        Number(asked) <= Number(LEAST),
        read,
        `at most ${LEAST} USDC, the smallest deposit that opens a channel`,
      );
      report.expect(
        `${strategy} costs nothing`,
        network.generations(FIRST) === before &&
          (await network.truth(address)).held === 0n,
        `${network.generations(FIRST) - before} generated, ${(await network.truth(address)).held} held`,
        '0 generated, 0 held',
      );
      await review(journey, `refused-${strategy}`);
    };
    if (prepare === 'gone')
      await step('the seller goes away', () => network.stopSeller(FIRST));
    await step('ask with Auto', () => refused(AUTO));
    await step('ask a chosen seller', () => refused(CHEAPEST));
    await report.unwatch();
    return journey.app;
  };

export const emptyWalletJourney = refusedJourney(MONEY, undefined);
export const goneSellerJourney = refusedJourney(SELLER, MONEY, 'gone');
