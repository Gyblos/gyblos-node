import { MONEY_CASE, moneyChannel, PAYER, wallet } from './desktop-money-case';
import { seen, SETTLE_MS, SHORT_TIMER_MS, sleep } from './desktop-money-host';

const DEPOSIT = '1000000';
const held = [
  { channelId: PAYER, depositAtomic: DEPOSIT, heldAtomic: DEPOSIT },
];
const STEP_MS = 4 * SHORT_TIMER_MS;
const MINUTE_MS = 5 * SHORT_TIMER_MS;

export function scansStart(name: string) {
  const opens =
    name === MONEY_CASE.SCANS_OPENING ||
    name === MONEY_CASE.SCANS_OPENING_MINUTE;
  if (
    !opens &&
    !(
      name === MONEY_CASE.SCANS_QUESTION ||
      name === MONEY_CASE.SCANS_IDLE_MINUTE
    )
  )
    return;
  wallet.readMs = wallet.listMs;
  wallet.onChain = opens ? [] : held;
  wallet.channels = opens ? [] : [moneyChannel(false, '0')];
}

function counted() {
  Object.assign(seen, { lists: 0, scans: 0, reads: 0 });
}

export function scanCases(
  busy: (busy: boolean) => void,
): Record<string, () => Promise<void>> {
  async function question(steps: (() => void)[]) {
    counted();
    busy(true);
    for (const step of steps) {
      await sleep(STEP_MS);
      step();
    }
    await sleep(STEP_MS);
    seen.watched = seen.scans;
    busy(false);
    await sleep(SETTLE_MS);
    seen.quiet = seen.scans;
    seen.listed = seen.lists;
  }
  async function minute() {
    counted();
    await sleep(MINUTE_MS);
    seen.quiet = seen.scans;
    seen.listed = seen.lists;
  }
  return {
    [MONEY_CASE.SCANS_QUESTION]: () =>
      question([
        () => {
          wallet.channels = [moneyChannel(false, '20000')];
        },
      ]),
    [MONEY_CASE.SCANS_OPENING]: () =>
      question([
        () => {
          wallet.channels = [moneyChannel(true)];
        },
        () => {
          wallet.atomic = '1000000';
          wallet.onChain = held;
        },
        () => {
          wallet.channels = [moneyChannel(false, '20000')];
        },
      ]),
    [MONEY_CASE.SCANS_OPENING_MINUTE]: async () => {
      wallet.channels = [moneyChannel(true)];
      busy(true);
      await sleep(STEP_MS);
      busy(false);
      await sleep(SETTLE_MS);
      await minute();
    },
    [MONEY_CASE.SCANS_IDLE_MINUTE]: minute,
  };
}
