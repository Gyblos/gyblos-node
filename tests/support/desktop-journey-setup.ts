import { join } from 'node:path';

import type { HomeEnvironment } from '@gyblos/config/home';

import type { JourneyApp } from './desktop-journey-app';
import { journeyAutoModels, journeyOwnModel } from './desktop-journey-auto';
import {
  journeyBilling,
  journeyLedger,
  type JourneyLedger,
} from './desktop-journey-billing';
import { JOURNEY_COMMANDS, JOURNEY_TIMES } from './desktop-journey-constants';
import type { JourneyNetwork } from './desktop-journey-network';
import type { JourneyReport } from './desktop-journey-report';
import { journeyScreen, type JourneyScreen } from './desktop-journey-screen';

const PASSWORD = 'journey recovery password';
export const FIRST_COMPUTER = 'first-computer';
const SECOND_COMPUTER = 'second-computer';

export interface Journey {
  network: JourneyNetwork;
  report: JourneyReport;
  app: JourneyApp;
  computer: string;
  screen: JourneyScreen;
  address: string;
  ledger: JourneyLedger;
}

const answer = (app: JourneyApp, title: string, path?: string) =>
  app.send({
    kind: JOURNEY_COMMANDS.ANSWER_DIALOG,
    answer: { title, button: 'Continue', ...(path && { path }) },
  });

export async function openApp(journey: Journey, computer: string) {
  journey.computer = computer;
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
  await screen.open('Chat');
  await report.money(screen, journey.address, 'after funding');
  await report.capture(screen, 'funded');
  report.watch(screen, journey.address);
}

export async function restore(journey: Journey) {
  const { report } = journey;
  await report.unwatch();
  const state = await journey.app.state();
  report.dialogs(state);
  const saved = state.paths.documents!;
  const { ledger, network } = journey;
  ledger.restored = true;
  for (const { charged } of ledger.open.values()) network.uncollected(charged);
  ledger.open.clear();
  await journey.app.quit();
  await openApp(journey, SECOND_COMPUTER);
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
}

async function reconfigure(
  journey: Journey,
  change: (environment: HomeEnvironment) => Promise<void>,
) {
  const { network, report, computer } = journey;
  await report.unwatch();
  await journey.app.quit();
  await change(network.home(computer));
  await openApp(journey, computer);
}

export async function useOwnModel(journey: Journey, model: string) {
  await reconfigure(journey, (home) => journeyOwnModel(home, model));
  await journey.screen.open('Chat');
  journey.report.watch(journey.screen, journey.address);
}

export async function useAuto(journey: Journey, models: readonly string[]) {
  const { report } = journey;
  await reconfigure(journey, (home) => journeyAutoModels(home, models));
  await journeyBilling(journey.screen, report, journey.network).payWithAuto();
  await journey.screen.open('Chat');
  await report.money(journey.screen, journey.address, 'after turning Auto on');
  report.watch(journey.screen, journey.address);
}

export async function begin(
  network: JourneyNetwork,
  report: JourneyReport,
  autoModels: readonly string[] = [],
) {
  const app = await network.open(FIRST_COMPUTER);
  const journey: Journey = {
    network,
    report,
    app,
    computer: FIRST_COMPUTER,
    screen: journeyScreen(app),
    address: '',
    ledger: journeyLedger(),
  };
  const step = (name: string, run: () => Promise<void>) =>
    report.step(
      name,
      async () => {
        await run();
        await report.bar(journey.screen, journey.address);
      },
      () => journey.screen,
    );
  await step('sign in, create the wallet, fund it', () => setUp(journey));
  if (autoModels.length)
    await step('turn paid Auto on', () => useAuto(journey, autoModels));
  return { journey, step };
}
