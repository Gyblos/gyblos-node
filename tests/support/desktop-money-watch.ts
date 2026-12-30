import {
  QUESTION_PHASE,
  setQuestionPhase,
} from '@gyblos/desktop/question-phase';
import { useBalanceWatch } from '@gyblos/desktop/use-balance-watch';
import { useChannels } from '@gyblos/desktop/use-channels';

import {
  MONEY_CASE,
  MONEY_PAGE,
  moneyChannel,
  OTHER_PAYER,
  READ_MS,
  wallet,
} from './desktop-money-case';
import { seen, SETTLE_MS, sleep } from './desktop-money-host';

const WATCHED = [
  MONEY_CASE.WATCH_RETURN,
  MONEY_CASE.WATCH_SLOW_LIST,
  MONEY_CASE.WATCH_SLOW_REFUND,
  MONEY_CASE.WATCH_HIDDEN_REFUND,
  MONEY_CASE.WATCH_CROSSED_LIST,
] as const;

export function WatchedWallet({ payer }: { payer: string }) {
  const name = location.hash.slice(1);
  useBalanceWatch(
    WATCHED.some((watched) => watched === name) ? payer : undefined,
  );
  useChannels(() => {}, name === MONEY_CASE.WATCH_BILLING);
  return null;
}

export const asksWith =
  (change: (busy: boolean) => void) => (busy: boolean) => {
    setQuestionPhase(busy ? QUESTION_PHASE.SENDING : QUESTION_PHASE.NONE);
    change(busy);
  };

function show(visible: boolean) {
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    value: !visible,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

async function countHidden(change = () => {}) {
  seen.reads = 0;
  seen.lists = 0;
  change();
  await sleep(SETTLE_MS);
  seen.watched = seen.reads;
  seen.listed = seen.lists;
}

async function hide() {
  show(false);
  await sleep(SETTLE_MS);
  await countHidden();
}

async function comeBack() {
  show(true);
  await sleep(SETTLE_MS);
}

export const watchCases = (
  setBusy: (busy: boolean) => void,
  setPayer: (payer: string) => void,
): Record<string, () => Promise<void>> => ({
  [MONEY_CASE.WATCH_RETURN]: async () => {
    seen.reads = 0;
    await sleep(SETTLE_MS);
    seen.quiet = seen.reads;
    await hide();
    wallet.atomic = '5000000';
    await comeBack();
    show(false);
  },
  [MONEY_CASE.WATCH_OUTAGE]: async () => {
    wallet.atomic = null;
    setBusy(true);
    await sleep(SETTLE_MS);
    setBusy(false);
    await sleep(SETTLE_MS);
    await hide();
    wallet.atomic = '5000000';
    await comeBack();
  },
  [MONEY_CASE.WATCH_DEPOSIT]: async () => {
    setBusy(true);
    await sleep(SETTLE_MS);
    show(false);
    await countHidden(() => {
      wallet.atomic = '1000000';
      wallet.channels = [moneyChannel(false)];
      setBusy(false);
    });
    await comeBack();
  },
  [MONEY_CASE.WATCH_OTHER_WALLET]: async () => {
    await hide();
    await countHidden(() => {
      wallet.payer = OTHER_PAYER;
      wallet.atomic = '5000000';
      setPayer(OTHER_PAYER);
    });
    await comeBack();
  },
  [MONEY_CASE.WATCH_LISTS]: async () => {
    wallet.channels = [moneyChannel(true)];
    setBusy(true);
    await sleep(SETTLE_MS);
    await hide();
    await comeBack();
    seen.quiet = seen.lists;
  },
  [MONEY_CASE.WATCH_BILLING]: async () => {
    await hide();
    await comeBack();
    seen.quiet = seen.lists;
  },
  [MONEY_CASE.WATCH_SLOW_LIST]: async () => {
    wallet.listMs = 3 * READ_MS;
    wallet.atomic = '5000000';
    await sleep(4 * SETTLE_MS);
  },
  [MONEY_CASE.WATCH_SLOW_REFUND]: async () => {
    wallet.listMs = 3 * READ_MS;
    wallet.atomic = '1000000';
    wallet.channels = [moneyChannel(false)];
    setBusy(true);
    await sleep(3 * SETTLE_MS);
    setBusy(false);
    await sleep(3 * SETTLE_MS);
    wallet.atomic = '1990000';
    await sleep(3 * SETTLE_MS);
    wallet.channels = [];
    await sleep(3 * SETTLE_MS);
  },
  [MONEY_CASE.WATCH_HIDDEN_REFUND]: async () => {
    wallet.atomic = '1000000';
    wallet.channels = [moneyChannel(false)];
    setBusy(true);
    await sleep(SETTLE_MS);
    setBusy(false);
    await sleep(SETTLE_MS);
    wallet.atomic = '1990000';
    show(false);
    await comeBack();
    show(false);
    wallet.channels = [];
    await sleep(MONEY_PAGE.OPENING_LIMIT_MS + SETTLE_MS);
    wallet.listMs = SETTLE_MS;
    await comeBack();
    await sleep(2 * SETTLE_MS);
  },
  [MONEY_CASE.WATCH_CROSSED_LIST]: async () => {
    wallet.listMs = SETTLE_MS;
    setBusy(true);
    await sleep(READ_MS / 2);
    wallet.channels = [moneyChannel(false)];
    show(false);
    await comeBack();
    await sleep(2 * SETTLE_MS);
  },
});
