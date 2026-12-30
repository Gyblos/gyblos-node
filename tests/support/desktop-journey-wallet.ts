import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

import { cliE2eUntil } from './cli-e2e-wait';
import { usdcAmount } from './desktop-journey-amount';
import { chargeLedger, closeLedger } from './desktop-journey-billing';
import { journeyChat } from './desktop-journey-chat';
import {
  JOURNEY_STRATEGIES,
  JOURNEY_TIMES,
  type JourneyStrategy,
} from './desktop-journey-constants';
import { JOURNEY_MODELS, type JourneyNetwork } from './desktop-journey-network';
import type { JourneyReport } from './desktop-journey-report';
import { begin, openApp, restore } from './desktop-journey-setup';
import { askWhileOpening, review } from './desktop-journey-steps';
import { switchTo } from './desktop-journey-switch';

const { FIRST, SECOND } = JOURNEY_MODELS;
const { AUTO, CHEAPEST } = JOURNEY_STRATEGIES;
const AFTER_EXPIRY_MS = 25 * 60 * 60 * 1_000;
const SECOND_DEPOSIT = 988_183n;
const MONEY = /USDC/;
const ASKED = /\b(need|Add) ([\d.]+)/;
const LEAST = BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic);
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
  const { journey, step } = await begin(network, report);
  await step('ask on the first computer', () =>
    switchTo(journey, FIRST, CHEAPEST),
  );
  await step('restore the wallet on a second computer', async () => {
    await restore(journey);
    await network.topUp(journey.address, SECOND_DEPOSIT);
    await journey.screen.open('Chat');
    await report.money(journey.screen, journey.address, 'after restoring');
  });
  await step(
    'open a channel beside the one of the other computer',
    async () => {
      const { ledger } = journey;
      const answered = await askWhileOpening(
        journey,
        SECOND,
        CHEAPEST,
        'question on this computer',
        SECOND_DEPOSIT,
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
      const { available } = await network.truth(address);
      const missing = available < LEAST ? LEAST - available : 0n;
      const [, verb, asked] = ASKED.exec(read) ?? [];
      const wanted = usdcAmount(verb === 'Add' ? missing : LEAST);
      report.expect(
        `what ${strategy} asks for`,
        asked === undefined || asked === wanted,
        read,
        `${wanted} USDC, what the smallest deposit still needs`,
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
